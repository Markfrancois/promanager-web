import { simulateMatch } from './matchEngine.js';
import { generateFixturesForPool, poolTable } from './season.js';
import { get, all, run, transaction } from '../db-helpers.js';

const ROLES = ['GK','DEF','DEF','DEF','DEF','MID','MID','MID','MID','ATT','ATT'];

async function side(team) {
    if (!team.club_id) {
        const s = Number(team.bot_strength || 55);
        const players = ROLES.map((pos, i) => ({
            id: -(team.id * 100 + i), first_name: 'Nr.', last_name: String(i + 1), primary_position: pos,
            passing: s, dribbling: s, tackling: s, shooting: s, stamina: s, speed: s, acceleration: s,
            leadership: 50, perseverance: 65, energy: 100
        }));
        return { club: { name: team.bot_name, formation: '4-4-2', mentality: 'BALANCED', tempo: 'NORMAL' }, players };
    }
    const club = await get('SELECT c.*, u.user_tier FROM clubs c LEFT JOIN users u ON u.id=c.user_id WHERE c.id=?', [team.club_id]);
    const filter = team.kind === 'U23' ? 'AND age<=23' : "AND squad_type='SENIOR'";
    const players = await all(`SELECT * FROM players WHERE club_id=? AND injured_days=0 ${filter} ORDER BY lineup_order, overall_rating DESC LIMIT 11`, [team.club_id]);
    return { club, players: players.length ? players : (await side({ ...team, club_id: null, bot_name: club.name, bot_strength: 40 })).players };
}

async function settle(club, won, drawn, isHome, attendance) {
    const sponsor = await get('SELECT base_weekly_income i FROM sponsorships WHERE club_id=?', [club.id]);
    const wages = await get("SELECT COALESCE(SUM(wage),0) w FROM players WHERE club_id=? AND squad_type='SENIOR'", [club.id]);
    const gate = isHome ? Math.round(attendance * Number(club.ticket_price) * (0.8 + Number(club.stadium_condition) / 500)) : 0;
    const net = gate + Math.round(Number(sponsor?.i || 0) / 4) - Math.round(Number(wages.w) / 4) - Number(club.stadium_tier) * 4000;
    const streak = won ? Number(club.win_streak) + 1 : 0;
    await run(`UPDATE clubs SET credits=credits+?, vifa_points=MAX(100,vifa_points+?), win_streak=?,
        supporter_count=MAX(250,supporter_count+?), stadium_condition=MAX(20,stadium_condition-?) WHERE id=?`,
        [net, won ? 18 : drawn ? 4 : -12, streak, won ? 45 + streak * 10 : drawn ? 10 : -25, isHome ? 2 : 0, club.id]);
    await run("INSERT INTO transactions(club_id,category,amount,description) VALUES(?,'MATCH',?,?)",
        [club.id, net, `${isHome ? 'Hjemmekamp' : 'Udekamp'} – tilskuere: ${attendance}`]);
    return net;
}

// Én kort transaktion pr. kamp, så en fejl aldrig efterlader en halv kamp
function playFixture(id) {
    return transaction(async () => {
        const f = await get("SELECT * FROM fixtures WHERE id=? AND status='SCHEDULED'", [id]);
        if (!f) return false;
        const ht = await get('SELECT * FROM teams WHERE id=?', [f.home_team_id]);
        const at = await get('SELECT * FROM teams WHERE id=?', [f.away_team_id]);
        const h = await side(ht), a = await side(at);
        const sim = simulateMatch(h.club, h.players, a.club, a.players);
        const hs = sim.homeScore, as = sim.awayScore;
        const att = ht.club_id ? Math.min(Number(h.club.stadium_capacity), Math.round(Number(h.club.supporter_count) * 0.6)) : 800;
        const m = await run('INSERT INTO matches(home_club_id,away_club_id,home_score,away_score,attendance,event_log) VALUES(?,?,?,?,?,?)',
            [ht.club_id || 0, at.club_id || 0, hs, as, att, JSON.stringify(sim.events)]);
        let net = 0;
        if (f.competition === 'LEAGUE') {
            if (ht.club_id) net = await settle(h.club, hs > as, hs === as, true, att);
            if (at.club_id) await settle(a.club, as > hs, hs === as, false, att);
        }
        await run("UPDATE fixtures SET status='PLAYED', match_id=?, home_goals=?, away_goals=?, attendance=?, net_credits=? WHERE id=?",
            [Number(m.lastInsertRowid), hs, as, att, net, f.id]);
        return true;
    });
}

// Op- og nedrykning mellem division 1 og 2, derefter nyt kampprogram
function newSeason(league) {
    return transaction(async () => {
        const season = Number(league.current_season);
        const pools = await all('SELECT * FROM pools WHERE league_id=? ORDER BY division_level, pool_index', [league.id]);
        const top = pools.find(p => p.division_level === 1);
        const lower = pools.filter(p => p.division_level === 2);
        const tables = [];
        for (const p of lower) tables.push(await poolTable(null, p.id, season));
        const up = lower.length === 1
            ? tables[0].slice(0, 2)
            : tables.map(t => t[0]).sort((a, b) => b.points - a.points).slice(0, 3);
        const down = (await poolTable(null, top.id, season)).slice(-up.length);
        const move = async (teamId, pool) => {
            await run('UPDATE teams SET pool_id=? WHERE id=?', [pool.id, teamId]);
            await run('UPDATE clubs SET division_level=?, pool_index=? WHERE id=(SELECT club_id FROM teams WHERE id=?)',
                [pool.division_level, pool.pool_index, teamId]);
        };
        for (let i = 0; i < up.length; i++) {
            const from = lower.find((p, j) => tables[j].some(r => r.team_id === up[i].team_id));
            await move(up[i].team_id, top);
            await move(down[i].team_id, from);
        }
        await run('UPDATE leagues SET current_season=? WHERE id=?', [season + 1, league.id]);
    }).then(async () => {
        // uden for transaktionen: mange indsættelser kan overskride Tursos tidsgrænse
        const pools = await all('SELECT * FROM pools WHERE league_id=?', [league.id]);
        for (const p of pools) await generateFixturesForPool(null, p.id, league.id, Number(league.current_season) + 1, p.division_level === 90 ? 'U23' : 'LEAGUE');
    });
}

export async function playMatchday() {
    let playedCount = 0;
    for (const lg of await all('SELECT * FROM leagues')) {
        const due = await all(`SELECT f.id FROM fixtures f WHERE f.league_id=? AND f.season_no=? AND f.status='SCHEDULED'
            AND f.round=(SELECT MIN(round) FROM fixtures x WHERE x.pool_id=f.pool_id AND x.season_no=f.season_no AND x.status='SCHEDULED')`,
            [lg.id, lg.current_season]);
        for (const f of due) if (await playFixture(f.id)) playedCount++;
        const n = await get(`SELECT COUNT(*) total, COALESCE(SUM(status='SCHEDULED'),0) remaining FROM fixtures
            WHERE league_id=? AND season_no=? AND competition='LEAGUE'`, [lg.id, lg.current_season]);
        if (Number(n.total) && !Number(n.remaining)) await newSeason(lg);
    }
    return { playedCount };
}
