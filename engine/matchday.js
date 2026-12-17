/**
 * Dagens kampe kl. 23 britisk tid: næste runde i hver liga (senior og U23).
 * Stilling og sæsonskifte håndteres af season.js. Her simuleres kampene og økonomien.
 */
import { simulateMatch, FORMATIONS } from './matchEngine.js';
import { playNextRound } from './season.js';

const STATS = ['passing', 'dribbling', 'tackling', 'shooting', 'stamina', 'acceleration', 'speed'];

// Seniorhold: de 11 første i opstillingen, skadede erstattes af en reserve på samme position
function seniorLineup(db, clubId) {
    const all = db.prepare("SELECT * FROM players WHERE club_id = ? AND squad_type = 'SENIOR' ORDER BY lineup_order, overall_rating DESC").all(clubId);
    const bench = all.slice(11).filter(p => !p.injured_days);
    const starters = all.slice(0, 11).map(p => {
        if (!p.injured_days) return p;
        const i = bench.findIndex(b => b.primary_position === p.primary_position);
        return bench.splice(Math.max(0, i), 1)[0];
    }).filter(Boolean);
    return [...starters, ...bench];
}

// U23-hold: kun spillere på 23 år eller derunder (førstehold og ungdom). Mangler der spillere,
// stiller holdet "reservespillere", som er lidt svagere end holdets egne.
function u23Lineup(db, club) {
    const pool = db.prepare(`SELECT * FROM players WHERE club_id = ? AND age <= 23 AND injured_days = 0 ORDER BY overall_rating DESC`).all(club.id);
    const slots = FORMATIONS[club.formation] || FORMATIONS['4-4-2'];
    const avg = pool.length ? pool.reduce((s, p) => s + p.overall_rating, 0) / pool.length : 55;
    return slots.map((role, i) => {
        let k = pool.findIndex(p => p.primary_position === role);
        if (k < 0 && pool.length) k = 0;
        if (k >= 0) return pool.splice(k, 1)[0];
        const p = { id: -(i + 1), first_name: 'Reserve', last_name: 'Spiller', primary_position: role, energy: 100, mood: 85, leadership: 50, perseverance: 50, instruction: 'NONE' };
        STATS.forEach(s => { p[s] = Math.round(avg * 0.9); });
        return p;
    });
}

function playFixture(db, f) {
    const team = id => db.prepare('SELECT * FROM teams WHERE id = ?').get(id);
    const club = id => db.prepare("SELECT c.*, COALESCE(u.user_tier, 'free') user_tier FROM clubs c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?").get(id);
    const ht = team(f.home_team_id), at = team(f.away_team_id);
    const home = club(ht.club_id), away = club(at.club_id);
    const u23 = ht.kind === 'U23';
    const hp = u23 ? u23Lineup(db, home) : seniorLineup(db, home.id);
    const ap = u23 ? u23Lineup(db, away) : seniorLineup(db, away.id);
    const res = simulateMatch(home, hp, away, ap, false);
    const diff = res.homeScore - res.awayScore;
    // Kampforløbet gemmes kun, når en manager kan have lyst til at se det
    const log = home.user_id || away.user_id ? JSON.stringify(res.events) : null;

    let attendance = 0, gate = 0, net = 0;
    if (!u23) {
        const demand = Math.min(1, home.supporter_count / Math.max(400, home.stadium_capacity) * Math.max(0.35, 12 / Math.max(1, home.ticket_price)) * (home.stadium_condition <= 80 ? 0.65 : 1) * 1.45);
        attendance = Math.round(home.stadium_capacity * demand);
        gate = attendance * home.ticket_price;
        const streak = diff > 0 ? home.win_streak + 1 : 0;
        const sponsor = db.prepare('SELECT * FROM sponsorships WHERE club_id = ?').get(home.id);
        let income = sponsor?.base_weekly_income || 0;
        if (sponsor && diff > 0 && streak % sponsor.bonus_target_wins === 0) income += sponsor.bonus_amount;
        net = gate + income - hp.reduce((s, p) => s + p.wage, 0);
        db.prepare(`UPDATE clubs SET credits = credits + ?, win_streak = ?, supporter_count = MAX(100, supporter_count + ?),
            stadium_condition = MAX(40, stadium_condition - 4), last_sold_out = ? WHERE id = ?`)
            .run(net, streak, diff > 0 ? 45 : diff === 0 ? 10 : -20, attendance >= home.stadium_capacity ? 1 : 0, home.id);
        const tire = db.prepare('UPDATE players SET xp_stamina = xp_stamina + 12, energy = MAX(20, energy - 14) WHERE id = ?');
        [...hp.slice(0, 11), ...ap.slice(0, 11)].forEach(p => tire.run(p.id));
    }
    const m = db.prepare(`INSERT INTO matches (home_team_id, away_team_id, home_club_id, away_club_id, home_score, away_score, attendance, gate_receipts, event_log)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(ht.id, at.id, home.id, away.id, res.homeScore, res.awayScore, attendance, gate, log);
    return { homeScore: res.homeScore, awayScore: res.awayScore, matchId: Number(m.lastInsertRowid), netCredits: net };
}

export function playMatchday(db) {
    for (const lg of db.prepare('SELECT id, country_code, kind FROM leagues ORDER BY id').all()) {
        try {
            const out = playNextRound(db, lg.id, f => playFixture(db, f));
            if (out.rolled && lg.kind === 'SENIOR') db.prepare('UPDATE clubs SET youth_pulls_this_week = 0 WHERE country_code = ?').run(lg.country_code);
        } catch (err) {
            console.error(`Liga ${lg.id} (${lg.country_code} ${lg.kind}) blev ikke spillet:`, err.message);
        }
    }
}
