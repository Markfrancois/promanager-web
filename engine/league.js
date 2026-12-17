import { simulateMatch } from './matchEngine.js';
import { createStarterClubForUser } from '../database/init.js';

export const COUNTRIES = {
    Europa: ['Danmark', 'Sverige', 'Norge', 'England', 'Spanien', 'Tyskland', 'Italien', 'Frankrig'],
    Nordamerika: ['USA', 'Mexico'],
    Sydamerika: ['Brasilien', 'Argentina'],
    Afrika: ['Nigeria', 'Egypten']
};
const ALL = Object.values(COUNTRIES).flat();
const POOL = 8;
const TOWNS = ['Egeby', 'Lindum', 'Strandby', 'Højvang', 'Møllerup', 'Birkelev', 'Sønderå', 'Ravnholt'];
const SUFFIX = ['IF', 'BK', 'FC', 'Boldklub'];
const FIRST = ['Emil', 'Noah', 'Oscar', 'Victor', 'Malthe', 'Elias', 'Anton', 'Storm', 'August', 'Valdemar', 'Carl', 'Alfred'];
const LAST = ['Jensen', 'Holm', 'Lund', 'Bak', 'Friis', 'Kjær', 'Dahl', 'Mørk', 'Juhl', 'Brandt', 'Skov', 'Vinther'];
const pick = a => a[Math.floor(Math.random() * a.length)];

function botName(db, country) {
    for (let n = 1; ; n++) {
        const name = country === 'Danmark' && n < 200 ? `${pick(TOWNS)} ${pick(SUFFIX)}` : `${country} FC ${n}`;
        if (!db.prepare('SELECT 1 FROM clubs WHERE name = ?').get(name)) return name;
    }
}

// Division d has 2^(d-1) pools
function addDivision(db, country, division, season, fromRound) {
    for (let pool = 0; pool < 2 ** (division - 1); pool++) {
        for (let i = 0; i < POOL; i++) {
            const id = createStarterClubForUser(db, null, botName(db, country));
            db.prepare('UPDATE clubs SET country = ?, league_division = ?, pool = ?, league_points = 0 WHERE id = ?').run(country, division, pool, id);
            for (const p of db.prepare('SELECT id FROM players WHERE club_id = ?').all(id)) {
                db.prepare('UPDATE players SET first_name = ?, last_name = ? WHERE id = ?').run(pick(FIRST), pick(LAST), p.id);
            }
        }
        schedule(db, country, division, pool, season, fromRound);
    }
}

// Double round robin (circle method): 14 rounds
function schedule(db, country, division, pool, season, fromRound = 1) {
    const ids = db.prepare('SELECT id FROM clubs WHERE country = ? AND league_division = ? AND pool = ? ORDER BY RANDOM()').all(country, division, pool).map(c => c.id);
    const insert = db.prepare('INSERT INTO fixtures (country, season, round, home_club_id, away_club_id) VALUES (?, ?, ?, ?, ?)');
    for (let r = 0; r < POOL - 1; r++) {
        for (let i = 0; i < POOL / 2; i++) {
            let [h, a] = [ids[i], ids[POOL - 1 - i]];
            if (r % 2) [h, a] = [a, h];
            if (r + 1 >= fromRound) insert.run(country, season, r + 1, h, a);
            if (r + POOL >= fromRound) insert.run(country, season, r + POOL, a, h);
        }
        ids.splice(1, 0, ids.pop());
    }
}

function ensureCountry(db, country) {
    if (db.prepare('SELECT 1 FROM clubs WHERE country = ?').get(country)) return;
    addDivision(db, country, 1, 1, 1);
    addDivision(db, country, 2, 1, 1);
}

export function initLeagues(db) {
    const cols = db.prepare('PRAGMA table_info(clubs)').all().map(c => c.name);
    if (!cols.includes('country')) db.exec('ALTER TABLE clubs ADD COLUMN country TEXT; ALTER TABLE clubs ADD COLUMN pool INTEGER DEFAULT 0;');
    db.exec(`CREATE TABLE IF NOT EXISTS fixtures (id INTEGER PRIMARY KEY, country TEXT, season INTEGER, round INTEGER,
        home_club_id INTEGER, away_club_id INTEGER, match_id INTEGER, net_credits INTEGER DEFAULT 0)`);
    ensureCountry(db, 'Danmark');
}

// A new manager takes over a computer club in the lowest division
export function claimClub(db, userId, name, color, youth, country) {
    const land = ALL.includes(country) ? country : 'Danmark';
    ensureCountry(db, land);
    const lowest = () => db.prepare('SELECT MAX(league_division) d FROM clubs WHERE country = ?').get(land).d;
    const free = () => db.prepare('SELECT id FROM clubs WHERE country = ? AND league_division = ? AND user_id IS NULL ORDER BY pool, id LIMIT 1').get(land, lowest());
    let bot = free();
    if (!bot) {
        const now = db.prepare('SELECT season, MIN(round) r FROM fixtures WHERE country = ? AND match_id IS NULL GROUP BY season').get(land);
        addDivision(db, land, lowest() + 1, now.season, now.r);
        bot = free();
    }
    const cleanName = String(name).trim().slice(0, 40);
    db.prepare(`UPDATE clubs SET user_id = ?, name = ?, stadium_name = ?, badge_color = ?, youth_squad_name = ?, credits = 1500000 WHERE id = ?`)
        .run(userId, cleanName, `${cleanName} Stadion`, /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#2563eb', String(youth).slice(0, 32), bot.id);
    return bot.id;
}

export function standings(db, country, division, pool) {
    return db.prepare(`SELECT id, name, badge_color, vifa_points, league_points, goals_for, goals_against, user_id FROM clubs
        WHERE country = ? AND league_division = ? AND pool = ?
        ORDER BY league_points DESC, goals_for - goals_against DESC, goals_for DESC, id`).all(country, division, pool);
}

function pickLineup(db, clubId) {
    const all = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR' ORDER BY lineup_order, overall_rating DESC").all(clubId);
    const bench = all.slice(11).filter(p => !p.injured_days);
    const starters = all.slice(0, 11).map(p => {
        if (!p.injured_days) return p;
        const i = bench.findIndex(b => b.primary_position === p.primary_position);
        return bench.splice(Math.max(0, i), 1)[0];
    }).filter(Boolean);
    return [...starters, ...bench];
}

function playFixture(db, f) {
    const club = id => db.prepare("SELECT c.*, COALESCE(u.user_tier, 'free') user_tier FROM clubs c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?").get(id);
    const home = club(f.home_club_id), away = club(f.away_club_id);
    const hp = pickLineup(db, home.id), ap = pickLineup(db, away.id);
    const res = simulateMatch(home, hp, away, ap, false);
    const diff = res.homeScore - res.awayScore;
    const demand = Math.min(1, home.supporter_count / Math.max(400, home.stadium_capacity) * Math.max(0.35, 12 / Math.max(1, home.ticket_price)) * (home.stadium_condition <= 80 ? 0.65 : 1) * 1.45);
    const attendance = Math.round(home.stadium_capacity * demand);
    const gate = attendance * home.ticket_price;
    const streak = diff > 0 ? home.win_streak + 1 : 0;
    const sponsor = db.prepare('SELECT * FROM sponsorships WHERE club_id = ?').get(home.id);
    let income = sponsor?.base_weekly_income || 0;
    if (sponsor && diff > 0 && streak % sponsor.bonus_target_wins === 0) income += sponsor.bonus_amount;
    const net = gate + income - hp.reduce((s, p) => s + p.wage, 0);

    const table = db.prepare('UPDATE clubs SET league_points = league_points + ?, goals_for = goals_for + ?, goals_against = goals_against + ? WHERE id = ?');
    table.run(diff > 0 ? 3 : diff === 0 ? 1 : 0, res.homeScore, res.awayScore, home.id);
    table.run(diff < 0 ? 3 : diff === 0 ? 1 : 0, res.awayScore, res.homeScore, away.id);
    db.prepare(`UPDATE clubs SET credits = credits + ?, win_streak = ?, supporter_count = MAX(100, supporter_count + ?),
        stadium_condition = MAX(40, stadium_condition - 4), last_sold_out = ? WHERE id = ?`)
        .run(net, streak, diff > 0 ? 45 : diff === 0 ? 10 : -20, attendance >= home.stadium_capacity ? 1 : 0, home.id);
    const tire = db.prepare('UPDATE players SET xp_stamina = xp_stamina + 12, energy = MAX(20, energy - 14) WHERE id = ?');
    [...hp.slice(0, 11), ...ap.slice(0, 11)].forEach(p => tire.run(p.id));
    const m = db.prepare('INSERT INTO matches (home_club_id, away_club_id, home_score, away_score, attendance, gate_receipts, event_log) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(home.id, away.id, res.homeScore, res.awayScore, attendance, gate, JSON.stringify(res.events));
    db.prepare('UPDATE fixtures SET match_id = ?, net_credits = ? WHERE id = ?').run(Number(m.lastInsertRowid), net, f.id);
}

// Bottom two go down (one to each pool below), each pool winner below goes up
function endSeason(db, country, season) {
    const moves = [];
    const max = db.prepare('SELECT MAX(league_division) d FROM clubs WHERE country = ?').get(country).d;
    for (let d = 1; d < max; d++) {
        for (let p = 0; p < 2 ** (d - 1); p++) {
            const down = standings(db, country, d, p).slice(-2);
            [2 * p, 2 * p + 1].forEach((child, i) => {
                moves.push([d + 1, child, down[i].id], [d, p, standings(db, country, d + 1, child)[0].id]);
            });
        }
    }
    const move = db.prepare('UPDATE clubs SET league_division = ?, pool = ? WHERE id = ?');
    moves.forEach(m => move.run(...m));
    db.prepare('UPDATE clubs SET league_points = 0, goals_for = 0, goals_against = 0, youth_pulls_this_week = 0 WHERE country = ?').run(country);
    for (let d = 1; d <= max; d++) for (let p = 0; p < 2 ** (d - 1); p++) schedule(db, country, d, p, season + 1);
}

export function playRound(db) {
    for (const { country } of db.prepare('SELECT DISTINCT country FROM fixtures').all()) {
        const next = db.prepare('SELECT season, round FROM fixtures WHERE country = ? AND match_id IS NULL ORDER BY season, round LIMIT 1').get(country);
        if (!next) continue;
        db.exec('BEGIN');
        try {
            db.prepare('SELECT * FROM fixtures WHERE country = ? AND season = ? AND round = ? AND match_id IS NULL').all(country, next.season, next.round)
                .forEach(f => playFixture(db, f));
            if (!db.prepare('SELECT 1 FROM fixtures WHERE country = ? AND match_id IS NULL').get(country)) endSeason(db, country, next.season);
            db.exec('COMMIT');
        } catch (err) {
            db.exec('ROLLBACK');
            throw err;
        }
    }
}
