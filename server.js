import express from 'express';
import helmet from 'helmet';
import path from 'path';
import { fileURLToPath } from 'url';
import {
    initializeDatabase,
    computeOverall,
    computeDistinction,
    getScoutGrade,
    hashPassword,
    verifyPassword,
    createToken,
    buildFallbackEmail
} from './database/init.js';
import { migrateWorld, playableCountries, claimSeniorSlot, enrollU23, tx, poolTable } from './engine/season.js';
import { playMatchday } from './engine/matchday.js';
import { addExtraRoutes } from './engine/extras.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

const db = initializeDatabase();
migrateWorld(db);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DEV_TOOLS = process.env.ALLOW_DEV_TOOLS === '1';
const BAD_CHARS = /[<>&"'`]/;

app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    const token = getSessionToken(req);
    const user = token && db.prepare('SELECT id FROM users WHERE auth_token = ?').get(token);
    if (!user) return res.status(401).json({ error: 'Log ind først.' });
    next();
});

const STADIUM_TIERS = [
    { tier: 1, capacity: 1000, cost: 0 },
    { tier: 2, capacity: 5000, cost: 350000 },
    { tier: 3, capacity: 15000, cost: 900000 },
    { tier: 4, capacity: 35000, cost: 2200000 },
    { tier: 5, capacity: 70000, cost: 5000000 },
    { tier: 6, capacity: 120000, cost: 12000000 }
];

function parseCookies(req) {
    const header = req.headers.cookie || '';
    const out = {};
    header.split(';').forEach(part => {
        const idx = part.indexOf('=');
        if (idx > -1) {
            const key = part.slice(0, idx).trim();
            const val = decodeURIComponent(part.slice(idx + 1).trim());
            out[key] = val;
        }
    });
    return out;
}

function getSessionToken(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }
    if (req.headers['x-auth-token']) {
        return String(req.headers['x-auth-token']).trim();
    }
    const cookies = parseCookies(req);
    return cookies.pm_token || null;
}

function setSessionCookie(res, token) {
    res.setHeader('Set-Cookie', `pm_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
}

function clearSessionCookie(res) {
    res.setHeader('Set-Cookie', 'pm_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

function resolveSession(req) {
    const token = getSessionToken(req);
    let user = null;
    if (token) {
        user = db.prepare('SELECT id, username, user_tier, tickets, auth_token FROM users WHERE auth_token = ?').get(token);
    }

    const requestedClubId = Number(req.headers['x-club-id'] || req.query.clubId || req.body?.clubId || 0);
    let club = null;

    if (user) {
        const userClubs = db.prepare('SELECT * FROM clubs WHERE user_id = ? ORDER BY id ASC').all(user.id);
        if (requestedClubId > 0) {
            club = userClubs.find(c => c.id === requestedClubId) || null;
        }
        if (!club && userClubs.length > 0) {
            club = userClubs[0];
        }
    }

    const availableClubs = user
        ? db.prepare('SELECT id, name, badge_color, vifa_points, league_points FROM clubs WHERE user_id = ? ORDER BY id ASC').all(user.id)
        : [];

    return {
        isAuthenticated: Boolean(token && db.prepare('SELECT id FROM users WHERE auth_token = ?').get(token)),
        user,
        club,
        clubId: club ? club.id : null,
        availableClubs
    };
}

function getClubAndUserForSession(session) {
    if (!session.club || !session.user) return null;
    return {
        ...session.club,
        username: session.user.username,
        user_tier: session.user.user_tier,
        tickets: session.user.tickets
    };
}

function getUkTimeInfo() {
    const now = new Date();
    const ukStr = now.toLocaleString('en-GB', { timeZone: 'Europe/London', hour12: false });
    const [datePart, timePart] = ukStr.split(', ');
    const [hour, minute, second] = timePart.split(':').map(Number);

    const isMarketClosed = hour >= 23 || hour < 7;

    const nowSecondsToday = hour * 3600 + minute * 60 + second;
    const targetSeconds = 23 * 3600;
    const secondsUntilReset = nowSecondsToday < targetSeconds
        ? targetSeconds - nowSecondsToday
        : (24 * 3600 - nowSecondsToday) + targetSeconds;

    return { datePart, hour, minute, second, isMarketClosed, secondsUntilReset };
}

function settleAuctions() {
    const expired = db.prepare("SELECT * FROM transfers WHERE status = 'ACTIVE' AND auction_started = 1 AND expires_at <= datetime('now')").all();
    if (!expired.length) return;
    db.exec('BEGIN');
    try {
        expired.forEach(t => {
            if (t.highest_bidder_club_id) {
                db.prepare("UPDATE players SET club_id = ?, squad_type = 'SENIOR', lineup_order = 99 WHERE id = ?")
                    .run(t.highest_bidder_club_id, t.player_id);
                db.prepare('UPDATE clubs SET credits = credits - ?, locked_credits = MAX(0, locked_credits - ?) WHERE id = ?')
                    .run(t.current_bid, t.current_bid, t.highest_bidder_club_id);
                db.prepare('UPDATE clubs SET credits = credits + ? WHERE id = ?').run(t.current_bid, t.seller_club_id);
            }
            db.prepare("UPDATE transfers SET status = 'COMPLETED' WHERE id = ?").run(t.id);
        });
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
}

function runDailyReset(force = false) {
    const uk = getUkTimeInfo();
    const firstClub = db.prepare('SELECT * FROM clubs ORDER BY id ASC LIMIT 1').get();
    if (!firstClub) return { ran: false };

    const gameDay = new Date(Date.now() + 3600000).toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
    if (!force && firstClub.last_reset_date === gameDay) {
        return { ran: false };
    }

    if (!force && !firstClub.last_reset_date) {
        db.prepare('UPDATE clubs SET last_reset_date = ?').run(gameDay);
        return { ran: false };
    }

    db.exec('BEGIN');
    try {
        db.prepare('UPDATE players SET trained_today = 0, last_trained_at = NULL').run();

        const autoPlayers = db.prepare('SELECT * FROM players WHERE auto_train = 1').all();
        autoPlayers.forEach(p => {
            db.prepare(`
                UPDATE players 
                SET xp_passing = xp_passing + 18, xp_dribbling = xp_dribbling + 18, xp_tackling = xp_tackling + 18,
                    trained_today = 1, last_trained_at = ?
                WHERE id = ?
            `).run(new Date().toISOString(), p.id);
        });

        db.prepare('UPDATE players SET injured_days = MAX(0, injured_days - 1), contract_days = MAX(1, contract_days - 1), energy = MIN(100, energy + 30)').run();

        const allPlayers = db.prepare('SELECT * FROM players').all();
        const updStmt = db.prepare('UPDATE players SET distinction = ?, market_value = ? WHERE id = ?');
        allPlayers.forEach(p => {
            const dist = computeDistinction(p.age, p.overall_rating, p.potential);
            const val = p.overall_rating * 15000 + Math.max(0, p.potential - p.overall_rating) * 20000;
            updStmt.run(dist, val, p.id);
        });

        db.prepare('UPDATE clubs SET last_reset_date = ?').run(gameDay);
        db.exec('COMMIT');
        playMatchday(db);
        return { ran: true, date: gameDay };
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }
}

setInterval(() => {
    try {
        settleAuctions();
        runDailyReset(false);
    } catch (e) {
        console.error('Daily reset check error:', e.message);
    }
}, 30000);

/**
 * 0. AUTH & CLUB CREATION
 */
app.get('/api/auth/countries', (req, res) => res.json(playableCountries(db)));

// Hvor klubbens seniorhold spiller: land, division, række
function placementOf(clubId) {
    return db.prepare(`SELECT t.id team_id, t.league_id, p.id pool_id, p.division_level, p.pool_index, p.name pool_name,
            c.code country_code, c.name_da country, l.current_season
        FROM teams t JOIN pools p ON p.id = t.pool_id JOIN leagues l ON l.id = t.league_id JOIN countries c ON c.code = l.country_code
        WHERE t.club_id = ? AND t.kind = 'SENIOR'`).get(clubId);
}

app.post('/api/auth/register', (req, res) => {
    try {
        const username = String(req.body?.username || '').trim();
        const email = String(req.body?.email || '').trim() || buildFallbackEmail(username);
        const password = String(req.body?.password || '');
        const clubName = String(req.body?.clubName || '').trim();
        const badgeColor = String(req.body?.badgeColor || '#16a34a').trim();
        const youthSquadName = String(req.body?.youthSquadName || '').trim();

        if (username.length < 3 || username.length > 24) {
            return res.status(400).json({ error: 'Brugernavn skal være mellem 3 og 24 tegn.' });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: 'Adgangskoden skal være på mindst 6 tegn.' });
        }
        if (clubName.length < 2 || clubName.length > 40) {
            return res.status(400).json({ error: 'Klubnavn skal være mellem 2 og 40 tegn.' });
        }

        if ([username, clubName, youthSquadName].some(v => BAD_CHARS.test(v))) {
            return res.status(400).json({ error: 'Navne må ikke indeholde < > & eller anførselstegn.' });
        }

        const exists = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)').get(username, email);
        if (exists) {
            return res.status(409).json({ error: 'Brugernavnet eller emailen er allerede optaget.' });
        }

        const token = createToken();
        const passHash = hashPassword(password);

        const { userId, clubId } = tx(db, () => {
            const userRes = db.prepare(`
                INSERT INTO users (username, email, password_hash, user_tier, tickets, auth_token)
                VALUES (?, ?, ?, 'pro', 25, ?)
            `).run(username, email, passHash, token);
            const userId = Number(userRes.lastInsertRowid);
            const { clubId } = claimSeniorSlot(db, userId, {
                countryCode: req.body?.country || 'DEN', name: clubName, color: badgeColor, youth: youthSquadName || `${clubName} U19`
            });
            return { userId, clubId };
        });

        setSessionCookie(res, token);
        res.json({ success: true, token, userId, clubId, username, clubName });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/auth/login', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    const user = db.prepare('SELECT id, username, password_hash, user_tier, tickets, auth_token FROM users WHERE LOWER(username) = LOWER(?)').get(username);
    if (!user || !verifyPassword(password, user.password_hash)) {
        return res.status(401).json({ error: 'Forkert brugernavn eller adgangskode.' });
    }

    const token = user.auth_token || createToken();
    db.prepare('UPDATE users SET auth_token = ? WHERE id = ?').run(token, user.id);

    const firstClub = db.prepare('SELECT id FROM clubs WHERE user_id = ? ORDER BY id ASC LIMIT 1').get(user.id);
    setSessionCookie(res, token);
    res.json({
        success: true,
        token,
        userId: user.id,
        username: user.username,
        clubId: firstClub ? firstClub.id : null
    });
});

app.post('/api/auth/logout', (req, res) => {
    const token = getSessionToken(req);
    if (token) {
        db.prepare('UPDATE users SET auth_token = NULL WHERE auth_token = ?').run(token);
    }
    clearSessionCookie(res);
    res.json({ success: true });
});

app.post('/api/clubs', (req, res) => {
    try {
        const session = resolveSession(req);
        if (!session.user) {
            return res.status(401).json({ error: 'Log ind eller opret en bruger først.' });
        }

        const clubName = String(req.body?.clubName || '').trim();
        const badgeColor = String(req.body?.badgeColor || '#2563eb').trim();
        const youthSquadName = String(req.body?.youthSquadName || '').trim();

        if (clubName.length < 2 || clubName.length > 40) {
            return res.status(400).json({ error: 'Klubnavn skal være mellem 2 og 40 tegn.' });
        }

        if ([clubName, youthSquadName].some(v => BAD_CHARS.test(v))) {
            return res.status(400).json({ error: 'Navne må ikke indeholde < > & eller anførselstegn.' });
        }

        const { clubId } = claimSeniorSlot(db, session.user.id, {
            countryCode: req.body?.country || 'DEN', name: clubName, color: badgeColor, youth: youthSquadName || `${clubName} U19`
        });
        res.json({ success: true, clubId, clubName });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/clubs/switch', (req, res) => {
    const session = resolveSession(req);
    const targetId = Number(req.body?.clubId);
    const found = session.availableClubs.find(c => c.id === targetId);
    if (!found) {
        return res.status(404).json({ error: 'Klub ikke fundet på din bruger.' });
    }
    res.json({ success: true, clubId: found.id });
});

/**
 * 1. GET FULL GAME STATE
 */
app.get('/api/club', (req, res) => {
    try {
        const session = resolveSession(req);
        const club = getClubAndUserForSession(session);
        const clubId = club.id;
        const ukTime = getUkTimeInfo();
        const sponsor = db.prepare('SELECT * FROM sponsorships WHERE club_id = ?').get(clubId);
        const staff = db.prepare('SELECT * FROM staff WHERE club_id = ?').all(clubId);
        const seniorSquad = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR' ORDER BY lineup_order ASC, overall_rating DESC").all(clubId);
        const youthSquad = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'YOUTH' ORDER BY overall_rating DESC").all(clubId);
        const scoutReports = db.prepare(`
            SELECT sr.*, p.first_name, p.last_name, p.age, p.primary_position 
            FROM scout_reports sr
            LEFT JOIN players p ON sr.player_id = p.id
            WHERE sr.club_id = ?
            ORDER BY sr.id DESC LIMIT 12
        `).all(clubId);
        const place = placementOf(clubId);
        const clubRow = db.prepare('SELECT id, name, badge_color, vifa_points, user_id FROM clubs WHERE id = ?');
        const league = poolTable(db, place.pool_id, place.current_season).map(r => ({
            ...clubRow.get(r.club_id), goals_for: r.goals_for, goals_against: r.goals_against, league_points: r.points, played: r.played
        }));
        const own = league.find(c => c.id === clubId);
        Object.assign(club, {
            country: place.country, country_code: place.country_code,
            league_division: place.division_level, pool: place.pool_index, league_points: own?.league_points ?? 0
        });

        const actionFeed = [];
        const criticalContracts = seniorSquad.filter(p => p.contract_days <= 2);
        if (criticalContracts.length > 0) {
            actionFeed.push({
                level: 'critical',
                text: `${criticalContracts.length} player${criticalContracts.length > 1 ? 's have' : ' has'} contracts expiring in ≤ 48 hours.`
            });
        }
        const injuredCount = seniorSquad.filter(p => p.injured_days > 0).length;
        if (injuredCount > 0) {
            actionFeed.push({
                level: 'critical',
                text: `${injuredCount} injured player${injuredCount > 1 ? 's' : ''} awaiting Physio Lab recovery.`
            });
        }
        if (club.stadium_condition <= 80) {
            actionFeed.push({
                level: 'warning',
                text: `Stadium condition at ${club.stadium_condition}% (Fan loss and attendance penalty active).`
            });
        }
        const untrainedSenior = seniorSquad.filter(p => !p.trained_today).length;
        actionFeed.push({
            level: 'info',
            text: `${untrainedSenior} senior players ready for today's session before the 23:00 UK reset.`
        });

        const next = db.prepare("SELECT * FROM fixtures WHERE competition = 'LEAGUE' AND status = 'SCHEDULED' AND (home_team_id = ? OR away_team_id = ?) ORDER BY season_no, round LIMIT 1").get(place.team_id, place.team_id);
        const oppTeam = next && db.prepare('SELECT club_id FROM teams WHERE id = ?').get(next.home_team_id === place.team_id ? next.away_team_id : next.home_team_id);
        const opponent = oppTeam && league.find(c => c.id === oppTeam.club_id);
        const oppRank = league.findIndex(c => c.id === opponent?.id) + 1;
        const myAvg = seniorSquad.slice(0, 11).reduce((s, p) => s + p.overall_rating, 0) / Math.max(1, Math.min(11, seniorSquad.length));
        const oppPlayers = db.prepare("SELECT overall_rating FROM players WHERE club_id = ? AND squad_type = 'SENIOR' LIMIT 11").all(opponent?.id || clubId);
        const oppAvg = oppPlayers.reduce((s, p) => s + p.overall_rating, 0) / Math.max(1, oppPlayers.length);
        const diffDelta = oppAvg - myAvg;
        const difficulty = diffDelta >= 4 ? 'Hard' : (diffDelta <= -4 ? 'Favorable' : 'Balanced');

        res.json({
            auth: {
                isAuthenticated: session.isAuthenticated,
                username: session.user?.username || 'guest',
                availableClubs: session.availableClubs
            },
            club,
            ukTime,
            actionFeed,
            nextMatch: opponent ? {
                opponentName: opponent.name,
                opponentRank: oppRank,
                opponentVifa: opponent.vifa_points,
                difficulty
            } : null,
            sponsor,
            staff,
            seniorSquad,
            youthSquad,
            scoutReports,
            league,
            leagueName: place.pool_name,
            stadiumTiers: STADIUM_TIERS,
            countries: playableCountries(db)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * 2. TIER SWITCHING, PRO CUSTOMIZATION & MANUAL 23:00 UK RESET TESTER
 */
app.post('/api/user/tier', (req, res) => {
    if (!DEV_TOOLS) return res.status(403).json({ error: 'Skift af abonnement er slået fra.' });
    const { tier } = req.body;
    if (!['free', 'premium', 'pro'].includes(tier)) return res.status(400).json({ error: 'Invalid tier.' });
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    db.prepare('UPDATE users SET user_tier = ? WHERE id = ?').run(tier, club.user_id);
    res.json({ success: true, tier });
});

app.post('/api/club/customize', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier !== 'pro') {
        return res.status(403).json({ error: 'Custom colors and youth squad naming require PRO tier.' });
    }
    const { badgeColor, youthSquadName } = req.body;
    if ((badgeColor && !/^#[0-9a-fA-F]{6}$/.test(badgeColor)) || BAD_CHARS.test(String(youthSquadName || ''))) {
        return res.status(400).json({ error: 'Ugyldig farve eller ugyldigt navn.' });
    }
    db.prepare('UPDATE clubs SET badge_color = ?, youth_squad_name = ? WHERE id = ?')
        .run(badgeColor || club.badge_color, (youthSquadName || club.youth_squad_name).slice(0, 32), club.id);
    res.json({ success: true });
});

app.post('/api/system/reset-uk', (req, res) => {
    if (!DEV_TOOLS) return res.status(403).json({ error: 'Testværktøjet er slået fra.' });
    const outcome = runDailyReset(true);
    res.json({ success: true, ...outcome });
});

/**
 * 3. TACTICS, STARTING XI LINEUP SWAP & PRO INSTRUCTIONS
 */
app.post('/api/club/tactics', (req, res) => {
    const { formation, mentality, tempo, captainId } = req.body;
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);

    const nextFormation = ['4-4-2', '4-3-3', '3-5-2'].includes(formation) ? formation : club.formation;
    const nextMentality = ['DEFENSIVE', 'BALANCED', 'ATTACKING'].includes(mentality) ? mentality : club.mentality;
    const nextTempo = ['SLOW', 'NORMAL', 'FAST'].includes(tempo) ? tempo : (club.tempo || 'NORMAL');
    const nextCaptain = captainId ? Number(captainId) : club.captain_id;

    db.prepare('UPDATE clubs SET formation = ?, mentality = ?, tempo = ?, captain_id = ? WHERE id = ?')
        .run(nextFormation, nextMentality, nextTempo, nextCaptain, club.id);

    res.json({ success: true });
});

app.post('/api/club/lineup/swap', (req, res) => {
    const { playerAId, playerBId } = req.body;
    const session = resolveSession(req);
    const clubId = session.club.id;
    const pA = db.prepare('SELECT id, lineup_order FROM players WHERE id = ? AND club_id = ?').get(Number(playerAId), clubId);
    const pB = db.prepare('SELECT id, lineup_order FROM players WHERE id = ? AND club_id = ?').get(Number(playerBId), clubId);
    if (!pA || !pB) return res.status(404).json({ error: 'Players not found.' });

    db.prepare('UPDATE players SET lineup_order = ? WHERE id = ?').run(pB.lineup_order, pA.id);
    db.prepare('UPDATE players SET lineup_order = ? WHERE id = ?').run(pA.lineup_order, pB.id);
    res.json({ success: true });
});

app.post('/api/players/:id/instruction', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier !== 'pro') return res.status(403).json({ error: 'Individual instructions require PRO tier.' });
    const { instruction } = req.body;
    if (!['NONE', 'STAY_FORWARD', 'HOLD_POSITION'].includes(instruction)) return res.status(400).json({ error: 'Invalid instruction.' });
    db.prepare('UPDATE players SET instruction = ? WHERE id = ? AND club_id = ?').run(instruction, Number(req.params.id), club.id);
    res.json({ success: true });
});

/**
 * 4. XP BUCKET TRAINING + 15% RULE + AUTO-TRAIN (2 Tickets)
 */
function executeTrainingForPlayer(player, club, focus, intensity) {
    if (player.trained_today || player.injured_days > 0) return null;

    const trainer = db.prepare("SELECT * FROM staff WHERE club_id = ? AND role = 'TRAINER' LIMIT 1").get(club.id);
    const trainerStat = trainer
        ? (player.squad_type === 'YOUTH' ? trainer.youth_rating : (player.primary_position === 'GK' ? trainer.keeper_rating : trainer.outfield_rating))
        : 10;

    const baseXP = 150;
    const facilityMult = 1 + ((club.training_level - 1) * 0.12);
    const trainerMult = 0.75 + (trainerStat / 20) * 0.50;
    const intensityMap = { LIGHT: 0.80, NORMAL: 1.00, INTENSE: 1.20 };
    const chosenIntensity = intensityMap[intensity] ? intensity : 'NORMAL';
    const intensityMult = intensityMap[chosenIntensity];

    const energyCost = chosenIntensity === 'INTENSE' ? 15 : (chosenIntensity === 'LIGHT' ? 6 : 10);
    const moodDelta = chosenIntensity === 'INTENSE' ? -3 : (chosenIntensity === 'LIGHT' ? 2 : 0);
    const conditionMult = (0.6 + (player.energy / 250)) * (0.7 + (player.mood / 333));

    const coreStats = ['passing', 'dribbling', 'tackling', 'shooting', 'stamina', 'acceleration', 'speed'];
    const averagePct = coreStats.reduce((sum, k) => sum + Number(player[k]), 0) / coreStats.length;

    const focusBuckets = {
        BALANCED: ['passing', 'dribbling', 'tackling', 'shooting', 'stamina', 'acceleration', 'speed'],
        ATTACKING: ['shooting', 'dribbling', 'acceleration'],
        DEFENDING: ['tackling', 'stamina', 'speed'],
        PLAYMAKING: ['passing', 'dribbling', 'stamina'],
        PHYSICAL: ['stamina', 'acceleration', 'speed']
    };
    const chosenFocus = focusBuckets[focus] ? focus : 'BALANCED';
    const activeAttrs = focusBuckets[chosenFocus];
    const rawXpPerBucket = (baseXP * facilityMult * trainerMult * intensityMult * conditionMult) / activeAttrs.length;

    const updates = {};
    const leveledUp = [];
    let maxPenaltyApplied = 0;

    activeAttrs.forEach(attr => {
        const statPct = Number(player[attr]);
        const diff = statPct - averagePct;
        const penaltyPct = diff > 15 ? Math.min(80, (diff - 15) / 3) : 0;
        if (penaltyPct > maxPenaltyApplied) maxPenaltyApplied = Math.round(penaltyPct);

        const effectiveXP = rawXpPerBucket * (1 - penaltyPct / 100);
        let bucketVal = Number(player[`xp_${attr}`] || 0) + effectiveXP;
        let newStat = statPct;

        if (bucketVal >= 100 && newStat < player.potential) {
            bucketVal -= 100;
            newStat = Math.min(100, newStat + 1);
            leveledUp.push(attr.toUpperCase());
        }
        updates[attr] = newStat;
        updates[`xp_${attr}`] = Number(bucketVal.toFixed(1));
    });

    const merged = { ...player, ...updates };
    const newOverall = computeOverall(merged);
    const newDistinction = computeDistinction(player.age, newOverall, player.potential);
    const newEnergy = Math.max(12, player.energy - energyCost);
    const newMood = Math.max(20, Math.min(100, player.mood + moodDelta));

    const riskChance = chosenIntensity === 'INTENSE' ? Math.max(0.01, 0.05 - club.pitch_level * 0.006) : 0;
    const knockedDays = Math.random() < riskChance ? 2 : 0;

    const setClauses = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    db.prepare(`
        UPDATE players 
        SET ${setClauses}, overall_rating = ?, distinction = ?, energy = ?, mood = ?, injured_days = MAX(injured_days, ?),
            training_focus = ?, training_intensity = ?, trained_today = 1, last_trained_at = ?
        WHERE id = ?
    `).run(...Object.values(updates), newOverall, newDistinction, newEnergy, newMood, knockedDays, chosenFocus, chosenIntensity, new Date().toISOString(), player.id);

    return { leveledUp, maxPenaltyApplied, knockedDays };
}

app.post('/api/players/:id/train', (req, res) => {
    const playerId = Number(req.params.id);
    const { focus, intensity, enableAutoTrain } = req.body;
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    const player = db.prepare('SELECT * FROM players WHERE id = ? AND club_id = ?').get(playerId, club.id);
    if (!player) return res.status(404).json({ error: 'Player not found.' });

    if (enableAutoTrain !== undefined) {
        if (enableAutoTrain && !player.auto_train) {
            if (club.tickets < 2) return res.status(400).json({ error: 'Enabling Auto-Train costs 2 Tickets.' });
            db.prepare('UPDATE users SET tickets = tickets - 2 WHERE id = ?').run(club.user_id);
        }
        db.prepare('UPDATE players SET auto_train = ? WHERE id = ?').run(enableAutoTrain ? 1 : 0, playerId);
        return res.json({ success: true, autoTrain: Boolean(enableAutoTrain) });
    }

    if (player.trained_today) {
        return res.status(429).json({ error: `${player.first_name} already trained today. Resets at 23:00 UK.` });
    }
    const result = executeTrainingForPlayer(player, club, focus, intensity);
    res.json({ success: true, ...result });
});

app.post('/api/training/group', (req, res) => {
    const { group, focus, intensity } = req.body;
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);

    let players = [];
    if (group === 'YOUTH') {
        players = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'YOUTH' AND trained_today = 0 AND injured_days = 0").all(club.id);
    } else if (['GK', 'DEF', 'MID', 'ATT'].includes(group)) {
        players = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR' AND primary_position = ? AND trained_today = 0 AND injured_days = 0").all(club.id, group);
    } else {
        players = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR' AND trained_today = 0 AND injured_days = 0").all(club.id);
    }

    if (!players.length) {
        return res.status(400).json({ error: 'No eligible untrained players in that group.' });
    }

    let trainedCount = 0;
    let levelUps = 0;
    players.forEach(p => {
        const r = executeTrainingForPlayer(p, club, focus, intensity);
        if (r) {
            trainedCount++;
            levelUps += r.leveledUp.length;
        }
    });

    res.json({ success: true, trainedCount, levelUps });
});

/**
 * 5. PHYSIO LAB & INFRASTRUCTURE
 */
app.post('/api/players/:id/heal', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier === 'free') {
        return res.status(403).json({ error: 'Physio Lab recovery acceleration requires PREMIUM or PRO tier.' });
    }
    const player = db.prepare('SELECT * FROM players WHERE id = ? AND club_id = ?').get(Number(req.params.id), club.id);
    if (!player || player.injured_days <= 0) return res.status(400).json({ error: 'Player is not injured.' });

    const cost = Math.max(15000, player.injured_days * (35000 - club.physio_level * 3000));
    if (club.credits < cost) return res.status(400).json({ error: `Need ${cost.toLocaleString()} Credits for Physio treatment.` });

    db.prepare('UPDATE clubs SET credits = credits - ? WHERE id = ?').run(cost, club.id);
    db.prepare('UPDATE players SET injured_days = 0, energy = MIN(100, energy + 15) WHERE id = ?').run(player.id);
    res.json({ success: true, cost });
});

app.post('/api/infrastructure/upgrade', (req, res) => {
    const { type } = req.body;
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);

    if (type === 'STADIUM') {
        if (club.user_tier === 'free' && club.stadium_capacity >= 1000) {
            return res.status(403).json({ error: 'Expanding beyond 1,000 capacity requires PREMIUM or PRO tier.' });
        }
        const nextTier = STADIUM_TIERS.find(t => t.tier === club.stadium_tier + 1);
        if (!nextTier) return res.status(400).json({ error: 'Stadium is already at max Tier 6.' });
        if (club.credits < nextTier.cost) return res.status(400).json({ error: `Need ${nextTier.cost.toLocaleString()} Credits.` });
        db.prepare('UPDATE clubs SET credits = credits - ?, stadium_tier = ?, stadium_capacity = ? WHERE id = ?')
            .run(nextTier.cost, nextTier.tier, nextTier.capacity, club.id);
        return res.json({ success: true });
    }
    if (type === 'REPAIR_STADIUM') {
        if (club.credits < 40000) return res.status(400).json({ error: 'Need 40,000 Credits to repair stadium.' });
        db.prepare('UPDATE clubs SET credits = credits - 40000, stadium_condition = 100 WHERE id = ?').run(club.id);
        return res.json({ success: true });
    }
    if (type === 'TRAINING') {
        if (club.user_tier === 'free' && club.training_level >= 2) return res.status(403).json({ error: 'Requires PREMIUM or PRO tier.' });
        if (club.training_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
        const cost = club.training_level * 250000;
        if (club.credits < cost) return res.status(400).json({ error: `Need ${cost.toLocaleString()} Credits.` });
        db.prepare('UPDATE clubs SET credits = credits - ?, training_level = training_level + 1 WHERE id = ?').run(cost, club.id);
        return res.json({ success: true });
    }
    if (type === 'PITCH') {
        if (club.pitch_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
        const cost = club.pitch_level * 180000;
        if (club.credits < cost) return res.status(400).json({ error: `Need ${cost.toLocaleString()} Credits.` });
        db.prepare('UPDATE clubs SET credits = credits - ?, pitch_level = pitch_level + 1 WHERE id = ?').run(cost, club.id);
        return res.json({ success: true });
    }
    if (type === 'PHYSIO') {
        if (club.user_tier === 'free') return res.status(403).json({ error: 'Requires PREMIUM or PRO tier.' });
        if (club.physio_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
        const cost = club.physio_level * 200000;
        if (club.credits < cost) return res.status(400).json({ error: `Need ${cost.toLocaleString()} Credits.` });
        db.prepare('UPDATE clubs SET credits = credits - ?, physio_level = physio_level + 1 WHERE id = ?').run(cost, club.id);
        return res.json({ success: true });
    }
    res.status(400).json({ error: 'Invalid upgrade.' });
});

app.post('/api/stadium/ticket-price', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    const price = Math.max(1, Math.min(100, Number(req.body.ticketPrice) || 5));
    db.prepare('UPDATE clubs SET ticket_price = ? WHERE id = ?').run(price, club.id);
    res.json({ success: true, ticketPrice: price });
});

/**
 * 6. YOUTH BATCH (5/WEEK) & TARGETED SCOUTING
 */
app.post('/api/academy/generate', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier === 'free') return res.status(403).json({ error: 'Youth generation requires PREMIUM or PRO tier.' });

    const countRequested = Math.min(5, Math.max(1, Number(req.body.count) || 1));
    const remainingWeekly = 5 - club.youth_pulls_this_week;
    if (remainingWeekly <= 0) return res.status(429).json({ error: 'Weekly quota of 5 youth prospects reached.' });

    const rosterCount = db.prepare('SELECT COUNT(*) as c FROM players WHERE club_id = ?').get(club.id).c;
    const toCreate = Math.min(countRequested, remainingWeekly, Math.max(0, 42 - rosterCount));
    if (toCreate <= 0) return res.status(400).json({ error: 'Maximum club roster size (42) reached.' });

    const scout = db.prepare("SELECT * FROM staff WHERE club_id = ? AND role = 'SCOUT' LIMIT 1").get(club.id);
    const bonus = scout ? Math.round(scout.motivation / 3) : 2;
    const firstNames = ['Theo', 'Liam', 'Lucas', 'Mads', 'Hugo', 'Emil', 'Leo', 'Felix', 'Noah', 'Soren'];
    const lastNames = ['Vestergaard', 'Lind', 'Silva', 'Moretti', 'Berg', 'Keller', 'Costa', 'Dahl', 'Holm', 'Jensen'];
    const positions = ['GK', 'DEF', 'MID', 'ATT'];
    const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

    const created = [];
    for (let i = 0; i < toCreate; i++) {
        const pos = positions[rand(0, 3)];
        const age = rand(15, 18);
        const base = rand(45, 58) + bonus;
        const potential = Math.min(99, rand(74, 94) + bonus);
        const stats = {
            passing: base + rand(-3, 6), dribbling: base + rand(-3, 6), tackling: base + rand(-3, 6),
            shooting: base + rand(-3, 6), stamina: rand(65, 86), acceleration: rand(-2, 6),
            speed: rand(-2, 6), leadership: rand(40, 72), perseverance: rand(55, 88)
        };
        const overall = computeOverall({ primary_position: pos, ...stats });
        const distinction = computeDistinction(age, overall, potential);
        const fName = firstNames[rand(0, firstNames.length - 1)];
        const lName = lastNames[rand(0, lastNames.length - 1)];

        db.prepare(`
            INSERT INTO players (
                club_id, squad_type, first_name, last_name, age, primary_position,
                passing, dribbling, tackling, shooting, stamina, acceleration, speed, leadership, perseverance,
                overall_rating, potential, scouted_potential, contract_days, market_value, wage, distinction
            ) VALUES (?, 'YOUTH', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 21, 300000, 1200, ?)
        `).run(
            club.id, fName, lName, age, pos,
            stats.passing, stats.dribbling, stats.tackling, stats.shooting, stats.stamina, stats.acceleration, stats.speed, stats.leadership, stats.perseverance,
            overall, potential, getScoutGrade(potential), distinction
        );
        created.push(`${fName} ${lName} (${pos})`);
    }

    db.prepare('UPDATE clubs SET youth_pulls_this_week = youth_pulls_this_week + ? WHERE id = ?').run(toCreate, club.id);
    res.json({ success: true, created });
});

app.post('/api/players/:id/promote', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    db.prepare("UPDATE players SET squad_type = 'SENIOR', lineup_order = 99 WHERE id = ? AND club_id = ?").run(Number(req.params.id), club.id);
    res.json({ success: true });
});

app.post('/api/scout/evaluate/:playerId', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier === 'free') return res.status(403).json({ error: 'Scouting requires PREMIUM or PRO tier.' });
    const player = db.prepare('SELECT * FROM players WHERE id = ?').get(Number(req.params.playerId));
    if (!player) return res.status(404).json({ error: 'Player not found.' });

    const grade = getScoutGrade(player.potential);
    const summary = `${player.first_name} ${player.last_name} (${player.primary_position}, ${player.age}y) assessed as ${grade} potential.`;
    db.prepare("INSERT INTO scout_reports (club_id, player_id, criteria, grade, summary, ready_at) VALUES (?, ?, 'Player Evaluation', ?, ?, datetime('now', '+3 minutes'))")
        .run(club.id, player.id, grade, summary);
    res.json({ success: true, grade, summary });
});

app.post('/api/scout/search', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    if (club.user_tier === 'free') return res.status(403).json({ error: 'Scouting assignments require PREMIUM or PRO tier.' });

    const { position = 'ATT', ageRange = '16-19', minPotential = 'Promising' } = req.body;
    const match = db.prepare(`
        SELECT * FROM players WHERE club_id != ? AND primary_position = ? ORDER BY potential DESC LIMIT 1
    `).get(club.id, position);

    const grade = match ? getScoutGrade(match.potential) : minPotential;
    const criteria = `${position}, Age ${ageRange}, ${minPotential}+`;
    const summary = match
        ? `Target located: ${match.first_name} ${match.last_name} (${match.age}y, OVR ${match.overall_rating}) rated ${grade} potential.`
        : `Regional sweep complete for ${criteria}.`;

    db.prepare("INSERT INTO scout_reports (club_id, player_id, criteria, grade, summary, ready_at) VALUES (?, ?, ?, ?, ?, datetime('now', '+3 minutes'))")
        .run(club.id, match ? match.id : null, criteria, grade, summary);
    res.json({ success: true, summary });
});

/**
 * 7. CONTRACTS
 */
app.post('/api/players/:id/renew', (req, res) => {
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    const player = db.prepare('SELECT * FROM players WHERE id = ? AND club_id = ?').get(Number(req.params.id), club.id);
    if (!player) return res.status(404).json({ error: 'Player not found.' });

    if (club.user_tier !== 'pro') {
        if (club.tickets < 1) return res.status(400).json({ error: 'Non-PRO clubs require 1 Ticket for Contract Assurance.' });
        db.prepare('UPDATE users SET tickets = tickets - 1 WHERE id = ?').run(club.user_id);
    }

    const newWage = Math.round(player.wage * 1.12);
    db.prepare('UPDATE players SET contract_days = 21, wage = ?, mood = MIN(100, mood + 8) WHERE id = ?').run(newWage, player.id);
    res.json({ success: true, newWage });
});

/**
 * 8. LATEST LEAGUE MATCH (matches are played automatically)
 */
app.get('/api/matches/latest', (req, res) => {
    const id = resolveSession(req).club.id;
    const place = placementOf(id);
    const m = db.prepare(`SELECT m.*, f.net_credits, h.name home, a.name away
        FROM fixtures f JOIN matches m ON m.id = f.match_id JOIN clubs h ON h.id = m.home_club_id JOIN clubs a ON a.id = m.away_club_id
        WHERE f.competition = 'LEAGUE' AND (f.home_team_id = ? OR f.away_team_id = ?) ORDER BY m.id DESC LIMIT 1`).get(place.team_id, place.team_id);
    if (!m) return res.status(404).json({ error: 'Din første ligakamp er ikke spillet endnu. Kampene spilles kl. 23 britisk tid.' });
    res.json({
        homeClub: m.home, awayClub: m.away, homeScore: m.home_score, awayScore: m.away_score,
        events: JSON.parse(m.event_log || '[]'), isHome: m.home_club_id === id,
        financials: { attendance: m.attendance, netCredits: m.home_club_id === id ? m.net_credits : 0 }
    });
});

app.post('/api/u23/enroll', (req, res) => {
    try {
        res.json({ success: true, ...enrollU23(db, resolveSession(req).club.id) });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

/**
 * 9. TRANSFER MARKET
 */
app.get('/api/transfers', (req, res) => {
    settleAuctions();
    const session = resolveSession(req);
    const clubId = session.club.id;
    const listings = db.prepare(`
        SELECT t.*, p.first_name, p.last_name, p.age, p.primary_position, p.overall_rating, p.passing, p.shooting, p.tackling, p.speed, p.scouted_potential, p.distinction, c.name as seller_name
        FROM transfers t
        JOIN players p ON t.player_id = p.id
        JOIN clubs c ON t.seller_club_id = c.id
        WHERE t.status = 'ACTIVE'
    `).all();

    const uk = getUkTimeInfo();
    res.json({ listings, isMarketClosed: uk.isMarketClosed, activeClubId: clubId });
});

app.post('/api/transfers/list', (req, res) => {
    const uk = getUkTimeInfo();
    if (uk.isMarketClosed) {
        return res.status(403).json({ error: 'Transfer Market is locked between 23:00 and 07:00 UK time.' });
    }
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);
    const { playerId, listPrice } = req.body;
    const player = db.prepare('SELECT * FROM players WHERE id = ? AND club_id = ?').get(Number(playerId), club.id);
    if (!player) return res.status(404).json({ error: 'Player not found in your squad.' });

    const existing = db.prepare("SELECT id FROM transfers WHERE player_id = ? AND status = 'ACTIVE'").get(player.id);
    if (existing) return res.status(400).json({ error: 'Player is already transfer listed.' });

    const cleanPrice = Math.max(50000, Number(listPrice) || player.market_value);
    db.prepare(`
        INSERT INTO transfers (player_id, seller_club_id, list_price, current_bid, auction_started, status)
        VALUES (?, ?, ?, ?, 0, 'ACTIVE')
    `).run(player.id, club.id, cleanPrice, cleanPrice);

    res.json({ success: true, listPrice: cleanPrice });
});

app.post('/api/transfers/:id/bid', (req, res) => {
    const uk = getUkTimeInfo();
    if (uk.isMarketClosed) {
        return res.status(403).json({ error: 'Transfer Market is locked between 23:00 and 07:00 UK time.' });
    }

    settleAuctions();
    const transferId = Number(req.params.id);
    const { bidAmount } = req.body;
    const session = resolveSession(req);
    const club = getClubAndUserForSession(session);

    const transfer = db.prepare("SELECT * FROM transfers WHERE id = ? AND status = 'ACTIVE'").get(transferId);
    if (!transfer) return res.status(404).json({ error: 'Auction not found.' });
    if (transfer.seller_club_id === club.id) return res.status(400).json({ error: 'You cannot bid on your own player.' });

    const requiredMin = transfer.auction_started ? transfer.current_bid + 25000 : transfer.list_price;
    const cleanBid = Math.max(requiredMin, Number(bidAmount) || requiredMin);

    const ownLock = transfer.highest_bidder_club_id === club.id ? transfer.current_bid : 0;
    if (club.credits - club.locked_credits + ownLock < cleanBid) {
        return res.status(400).json({ error: 'Insufficient available Credits (accounting for Locked Credits).' });
    }

    let expirySql = "datetime('now', '+15 minutes')";
    let antiSnipe = false;
    if (transfer.auction_started && transfer.expires_at) {
        const msLeft = Date.parse(transfer.expires_at + 'Z') - Date.now();
        if (msLeft < 5 * 60 * 1000) {
            expirySql = "datetime(expires_at, '+1 minute')";
            antiSnipe = true;
        } else {
            expirySql = 'expires_at';
        }
    }

    db.prepare(`
        UPDATE transfers 
        SET current_bid = ?, highest_bidder_club_id = ?, auction_started = 1, expires_at = ${expirySql}
        WHERE id = ?
    `).run(cleanBid, club.id, transferId);

    if (transfer.highest_bidder_club_id) {
        db.prepare('UPDATE clubs SET locked_credits = MAX(0, locked_credits - ?) WHERE id = ?')
            .run(transfer.current_bid, transfer.highest_bidder_club_id);
    }
    db.prepare('UPDATE clubs SET locked_credits = locked_credits + ? WHERE id = ?').run(cleanBid, club.id);

    res.json({ success: true, newBid: cleanBid, antiSnipe });
});

addExtraRoutes(app, db, resolveSession);

app.listen(PORT, '0.0.0.0', () => {
    console.log(`⚽ ProManager Web running on port ${PORT}`);
});
