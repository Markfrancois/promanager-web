import { computeOverall, getScoutGrade } from '../database/init.js';
import { poolTable } from './season.js';

const ATTRS = ['passing', 'dribbling', 'tackling', 'shooting', 'stamina', 'acceleration', 'speed'];
const rand = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const pick = a => a[rand(0, a.length - 1)];

function refillFreeAgents(db) {
    let n = db.prepare('SELECT COUNT(*) c FROM players WHERE club_id IS NULL').get().c;
    if (n >= 10) return;
    for (; n < 30; n++) {
        const p = { primary_position: pick(['GK', 'DEF', 'DEF', 'MID', 'MID', 'ATT']) };
        ATTRS.forEach(k => { p[k] = rand(48, 68); });
        const ovr = computeOverall(p), pot = Math.min(90, ovr + rand(0, 14));
        db.prepare(`INSERT INTO players (club_id, first_name, last_name, age, primary_position, ${ATTRS.join(', ')},
            leadership, perseverance, overall_rating, potential, scouted_potential, market_value, wage)
            VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            pick(['Jonas', 'Emil', 'Luka', 'Mateo', 'Sami', 'Nils', 'Omar', 'Pelle']),
            pick(['Berg', 'Costa', 'Lind', 'Novak', 'Friis', 'Silva', 'Aagaard', 'Keller']),
            rand(17, 34), p.primary_position, ...ATTRS.map(k => p[k]),
            rand(40, 70), rand(50, 85), ovr, pot, getScoutGrade(pot), ovr * 15000, ovr * 60);
    }
}

export function addExtraRoutes(app, db, resolveSession) {
    app.get('/api/overview', (req, res) => {
        const club = resolveSession(req).club;
        const squad = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR'").all(club.id);
        const count = fn => squad.filter(fn).length;
        const tired = count(p => p.energy < 60), injured = count(p => p.injured_days > 0), expiring = count(p => p.contract_days < 7);
        const sponsor = db.prepare('SELECT 1 FROM sponsorships WHERE club_id = ?').get(club.id);
        const team = db.prepare("SELECT id FROM teams WHERE club_id = ? AND kind = 'SENIOR'").get(club.id);
        const rows = status => db.prepare(`SELECT f.season_no season, f.round, f.home_team_id = ? AS isHome, h.name home, a.name away, f.home_score, f.away_score
            FROM fixtures f JOIN teams ht ON ht.id = f.home_team_id JOIN teams tb ON tb.id = f.away_team_id
            JOIN clubs h ON h.id = ht.club_id JOIN clubs a ON a.id = tb.club_id
            WHERE f.competition = 'LEAGUE' AND f.status = ? AND (f.home_team_id = ? OR f.away_team_id = ?)
            ORDER BY f.season_no ${status === 'PLAYED' ? 'DESC, f.round DESC LIMIT 30' : ', f.round LIMIT 30'}`).all(team.id, status, team.id, team.id);
        const u23 = db.prepare(`SELECT p.id pool_id, p.division_level, p.pool_index, l.current_season FROM teams t
            JOIN pools p ON p.id = t.pool_id JOIN leagues l ON l.id = t.league_id WHERE t.club_id = ? AND t.kind = 'U23'`).get(club.id);
        const clubName = db.prepare('SELECT name FROM clubs WHERE id = ?');
        res.json({
            checks: [
                [count(p => p.trained_today) > 0, 'Du har trænet i dag', 'Du har ikke trænet i dag', 'training'],
                [!tired, 'Du har ingen trætte spillere', `Trætte spillere: ${tired}`, 'squad'],
                [!injured, 'Du har ingen skadede spillere', `Skadede spillere: ${injured}`, 'squad'],
                [!expiring, 'Ingen kontrakter udløber snart', `Kontrakter der udløber snart: ${expiring}`, 'squad'],
                [Boolean(sponsor), 'Du har en sponsoraftale', 'Du mangler en sponsor', 'finances'],
                [Boolean(u23), 'Dit U23-hold er tilmeldt', 'Du har ikke tilmeldt et U23-hold', 'u23'],
                [club.youth_pulls_this_week >= 5, 'Alle ungdomsspillere er hentet', `Du har hentet ${club.youth_pulls_this_week}/5 ungdomsspillere i denne sæson`, 'squad']
            ].map(([ok, yes, no, view]) => ({ ok, text: ok ? yes : no, view })),
            upcoming: rows('SCHEDULED'),
            results: rows('PLAYED'),
            u23: !u23 ? null : {
                division: u23.division_level, pool: u23.pool_index + 1,
                table: poolTable(db, u23.pool_id, u23.current_season).map(r => ({
                    name: clubName.get(r.club_id).name, played: r.played, gd: r.goals_for - r.goals_against, points: r.points, mine: r.club_id === club.id
                }))
            }
        });
    });

    app.get('/api/market/search', (req, res) => {
        const clubId = resolveSession(req).club.id;
        const q = req.query;
        const free = q.type === 'free';
        if (free) refillFreeAgents(db);
        const rows = free
            ? db.prepare('SELECT *, wage * 4 AS price FROM players WHERE club_id IS NULL').all()
            : db.prepare(`SELECT p.*, t.id AS transfer_id, t.current_bid AS price, t.list_price, t.auction_started, t.expires_at,
                t.highest_bidder_club_id FROM transfers t JOIN players p ON p.id = t.player_id WHERE t.status = 'ACTIVE'`).all();
        const attr = ATTRS.includes(q.attr) ? q.attr : null;
        const sort = ['overall_rating', 'price', 'age'].includes(q.sort) ? q.sort : 'overall_rating';
        const players = rows.filter(p =>
            p.age >= (Number(q.minAge) || 0) && p.age <= (Number(q.maxAge) || 99) &&
            (!Number(q.maxPrice) || p.price <= Number(q.maxPrice)) &&
            (!q.position || p.primary_position === q.position) &&
            (!attr || p[attr] >= (Number(q.minAttr) || 0)) &&
            (q.type !== 'mine' || p.highest_bidder_club_id === clubId))
            .sort((a, b) => sort === 'overall_rating' ? b[sort] - a[sort] : a[sort] - b[sort]);
        res.json({ players: players.slice(0, 50) });
    });

    app.post('/api/market/sign/:id', (req, res) => {
        const club = resolveSession(req).club;
        const player = db.prepare('SELECT * FROM players WHERE id = ? AND club_id IS NULL').get(Number(req.params.id));
        if (!player) return res.status(404).json({ error: 'Spilleren er ikke længere ledig.' });
        const fee = player.wage * 4;
        if (club.credits - club.locked_credits < fee) return res.status(400).json({ error: 'Du har ikke råd.' });
        if (db.prepare('SELECT COUNT(*) c FROM players WHERE club_id = ?').get(club.id).c >= 42) {
            return res.status(400).json({ error: 'Truppen er fuld (42 spillere).' });
        }
        db.prepare("UPDATE players SET club_id = ?, squad_type = 'SENIOR', lineup_order = 99, contract_days = 21 WHERE id = ?").run(club.id, player.id);
        db.prepare('UPDATE clubs SET credits = credits - ? WHERE id = ?').run(fee, club.id);
        res.json({ success: true });
    });
}
