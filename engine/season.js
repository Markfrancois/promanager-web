/**
 * Ligapyramide og sæsonskifte (senior og U23).
 *
 *  - Division n har 2^(n-1) rækker med 16 hold hver.
 *  - Række p i division n har to børnerækker i division n+1 (2p og 2p+1).
 *  - Ved sæsonskifte rykker nr. 15 og 16 i en række ned, ét hold til hver børnerække,
 *    og vinderen af hver børnerække rykker op i forælderen. Rækkerne forbliver fyldt.
 *  - Computerklubber (bots) fylder pladserne. Nye managere overtager en bot i laveste division.
 *  - Der oprettes en ny division, når laveste division er ved at være fyldt med managere.
 */
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createStarterClubForUser } from '../database/init.js';
import { ALL_COUNTRIES, PLAYABLE } from '../database/countries.js';

export const POOL_SIZE = 16;
// Opret en ny division, når mindst halvdelen af pladserne i laveste division er managere
const GROW_AT = 0.5;

const FIRST = ['Emil', 'Noah', 'Oscar', 'Victor', 'Malthe', 'Elias', 'Anton', 'Storm', 'August', 'Valdemar', 'Carl', 'Alfred'];
const LAST = ['Jensen', 'Holm', 'Lund', 'Bak', 'Friis', 'Kjær', 'Dahl', 'Mørk', 'Juhl', 'Brandt', 'Skov', 'Vinther'];
const TOWNS = ['Egeby', 'Lindum', 'Strandby', 'Højvang', 'Møllerup', 'Birkelev', 'Sønderå', 'Ravnholt'];
const SUFFIX = ['IF', 'BK', 'FC', 'Boldklub'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const NAME_OF = Object.fromEntries(ALL_COUNTRIES.map(c => [c.code, c.name]));

// ---------- transaktioner (kan kaldes i hinanden) ----------
const depth = new WeakMap();
export function tx(db, fn) {
    if (depth.get(db)) return fn();
    db.exec('BEGIN');
    depth.set(db, 1);
    try {
        const out = fn();
        db.exec('COMMIT');
        return out;
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    } finally {
        depth.set(db, 0);
    }
}

// ---------- migration og seed ----------
export function migrateWorld(db) {
    const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    // Det gamle ligasystem (8-holds puljer) har andre tabeller. Tomme slettes, andre omdøbes.
    for (const [table, marker] of [['fixtures', 'competition'], ['matches', 'home_team_id']]) {
        const c = cols(table);
        if (!c.length || c.includes(marker)) continue;
        if (db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n === 0) db.exec(`DROP TABLE ${table}`);
        else if (cols(`legacy_${table}`).length) throw new Error(`legacy_${table} findes allerede`);
        else db.exec(`ALTER TABLE ${table} RENAME TO legacy_${table}`);
    }
    db.exec(fs.readFileSync(fileURLToPath(new URL('../database/world.sql', import.meta.url)), 'utf8'));
    if (!cols('clubs').includes('country_code')) db.exec('ALTER TABLE clubs ADD COLUMN country_code TEXT');
    if (!cols('players').includes('nationality')) db.exec('ALTER TABLE players ADD COLUMN nationality TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_clubs_country ON clubs(country_code)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_players_nat ON players(nationality)');

    const up = db.prepare(`INSERT INTO countries (code, name_da, continent, is_playable, top_league_name, cup_name, max_divisions)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(code) DO UPDATE SET name_da = excluded.name_da, continent = excluded.continent, is_playable = excluded.is_playable,
            top_league_name = excluded.top_league_name, cup_name = excluded.cup_name, max_divisions = excluded.max_divisions`);
    tx(db, () => ALL_COUNTRIES.forEach(c => {
        const p = PLAYABLE[c.code];
        up.run(c.code, c.name, c.continent, p ? 1 : 0, p?.[0] ?? null, p?.[1] ?? null, p?.[2] ?? null);
    }));
}

export function playableCountries(db) {
    return db.prepare('SELECT code, name_da, continent, top_league_name, cup_name FROM countries WHERE is_playable = 1 ORDER BY name_da').all();
}

// ---------- bots ----------
function botClubName(db, code) {
    let n = db.prepare('SELECT COUNT(*) c FROM clubs WHERE country_code = ?').get(code).c + 1;
    for (; ; n++) {
        const name = code === 'DEN' && n < 200 ? `${pick(TOWNS)} ${pick(SUFFIX)}` : `${NAME_OF[code]} FC ${n}`;
        if (!db.prepare('SELECT 1 FROM clubs WHERE name = ?').get(name)) return name;
    }
}

function createBotClub(db, code) {
    const id = createStarterClubForUser(db, null, botClubName(db, code));
    db.prepare('UPDATE clubs SET country_code = ? WHERE id = ?').run(code, id);
    const upd = db.prepare('UPDATE players SET first_name = ?, last_name = ?, nationality = ? WHERE id = ?');
    for (const p of db.prepare('SELECT id FROM players WHERE club_id = ?').all(id)) {
        upd.run(pick(FIRST), pick(LAST), Math.random() < 0.8 ? code : pick(ALL_COUNTRIES).code, p.id);
    }
    return id;
}

function newBotTeam(db, lg, poolId) {
    let clubId = null;
    if (lg.kind === 'U23') {
        // Genbrug en bot-klub uden U23-hold, ellers lav en ren U23-bot
        clubId = db.prepare(`SELECT c.id FROM clubs c WHERE c.country_code = ? AND c.user_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM teams t WHERE t.club_id = c.id AND t.kind = 'U23') ORDER BY RANDOM() LIMIT 1`).get(lg.country_code)?.id ?? null;
    }
    clubId ??= createBotClub(db, lg.country_code);
    const r = db.prepare('INSERT INTO teams (kind, club_id, league_id, pool_id) VALUES (?, ?, ?, ?)').run(lg.kind, clubId, lg.id, poolId);
    return Number(r.lastInsertRowid);
}

// ---------- ligaer, divisioner, rækker ----------
const getLeague = (db, id) => db.prepare(`SELECT l.*, c.top_league_name FROM leagues l JOIN countries c ON c.code = l.country_code WHERE l.id = ?`).get(id);
const lowestLevel = (db, leagueId) => db.prepare('SELECT MAX(level) m FROM divisions WHERE league_id = ?').get(leagueId).m || 0;

export function currentRound(db, lg) {
    return db.prepare("SELECT MIN(round) r FROM fixtures WHERE league_id = ? AND season_no = ? AND status = 'SCHEDULED'").get(lg.id, lg.current_season).r;
}

// Opretter division n (2^(n-1) rækker à 16 hold) og tilmelder dem den igangværende sæson
function addDivision(db, lg, fromRound = 1) {
    const level = lowestLevel(db, lg.id) + 1;
    if (level > lg.max_divisions) throw new Error('Landet er fuldt: højeste antal divisioner er nået.');
    db.prepare('INSERT INTO divisions (league_id, level, name) VALUES (?, ?, ?)')
        .run(lg.id, level, level === 1 ? lg.name : `Division ${level}`);
    const parents = level > 1 ? db.prepare('SELECT id FROM pools WHERE league_id = ? AND division_level = ? ORDER BY pool_index').all(lg.id, level - 1) : [];
    const insPool = db.prepare('INSERT INTO pools (league_id, division_level, pool_index, name, parent_pool_id) VALUES (?, ?, ?, ?, ?)');
    const insStand = db.prepare('INSERT INTO standings (season_no, team_id, league_id, pool_id) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 2 ** (level - 1); i++) {
        const name = level === 1 ? lg.name : `Division ${level} · Række ${i + 1}`;
        const poolId = Number(insPool.run(lg.id, level, i, name, parents[i >> 1]?.id ?? null).lastInsertRowid);
        for (let k = 0; k < POOL_SIZE; k++) {
            const teamId = newBotTeam(db, lg, poolId);
            insStand.run(lg.current_season, teamId, lg.id, poolId);
        }
        buildPoolFixtures(db, lg, poolId, lg.current_season, fromRound);
    }
    return level;
}

export function ensureLeague(db, code, kind) {
    const found = db.prepare('SELECT id FROM leagues WHERE country_code = ? AND kind = ?').get(code, kind);
    if (found) return getLeague(db, found.id);
    const country = db.prepare('SELECT * FROM countries WHERE code = ? AND is_playable = 1').get(code);
    if (!country) throw new Error(`${code} er ikke et spilbart land.`);
    return tx(db, () => {
        if (kind === 'U23') ensureLeague(db, code, 'SENIOR'); // U23-bots genbruger seniorklubber
        const max = kind === 'U23' ? country.max_divisions - 1 : country.max_divisions;
        const name = kind === 'U23' ? `${country.top_league_name} U23` : country.top_league_name;
        const id = Number(db.prepare('INSERT INTO leagues (country_code, kind, name, min_divisions, max_divisions) VALUES (?, ?, ?, 2, ?)')
            .run(code, kind, name, max).lastInsertRowid);
        db.prepare('INSERT INTO league_seasons (league_id, season_no) VALUES (?, 1)').run(id);
        const lg = getLeague(db, id);
        for (let d = 0; d < lg.min_divisions; d++) addDivision(db, lg);
        return lg;
    });
}

export function ensureCountry(db, code) {
    return { senior: ensureLeague(db, code, 'SENIOR'), u23: ensureLeague(db, code, 'U23') };
}

// ---------- kampprogram (dobbelt rundturnering, cirkelmetoden) ----------
// Hvem møder hvem følger cirkelmetoden. Hjemme/ude vælges grådigt, så ingen hold får
// lange striber af hjemmekampe eller udekampe i træk.
function roundRobinOnce(ids) {
    const n = ids.length, a = [...ids], rounds = [];
    const run = new Map(ids.map(id => [id, { home: null, len: 0 }]));
    const costOf = (id, home) => { const s = run.get(id); return s.home === home ? s.len + 1 : 1; };
    for (let r = 0; r < n - 1; r++) {
        const games = [];
        for (let i = 0; i < n / 2; i++) {
            let [h, v] = [a[i], a[n - 1 - i]];
            const keep = costOf(h, true) + costOf(v, false), flip = costOf(v, true) + costOf(h, false);
            if (flip < keep || (flip === keep && Math.random() < 0.5)) [h, v] = [v, h];
            for (const [id, home] of [[h, true], [v, false]]) {
                const s = run.get(id);
                s.len = s.home === home ? s.len + 1 : 1;
                s.home = home;
            }
            games.push([h, v]);
        }
        rounds.push(games);
        a.splice(1, 0, a.pop());
    }
    return rounds;
}

// Længste stribe af hjemme- eller udekampe i træk gennem hele sæsonen (anden halvdel spejler første)
function longestStreak(rounds) {
    const seq = new Map();
    [...rounds, ...rounds.map(g => g.map(([h, v]) => [v, h]))].forEach(games => games.forEach(([h, v]) => {
        (seq.get(h) ?? seq.set(h, []).get(h)).push(true);
        (seq.get(v) ?? seq.set(v, []).get(v)).push(false);
    }));
    let worst = 0;
    for (const s of seq.values()) for (let i = 0, len = 0; i < s.length; i++) worst = Math.max(worst, len = i && s[i] === s[i - 1] ? len + 1 : 1);
    return worst;
}

function roundRobin(ids) {
    let best = null, bestScore = Infinity;
    for (let i = 0; i < 40 && bestScore > 3; i++) {
        const rounds = roundRobinOnce(ids), score = longestStreak(rounds);
        if (score < bestScore) [best, bestScore] = [rounds, score];
    }
    return best;
}

export function buildPoolFixtures(db, lg, poolId, season, fromRound = 1) {
    const ids = db.prepare('SELECT id FROM teams WHERE pool_id = ? ORDER BY RANDOM()').all(poolId).map(t => t.id);
    if (ids.length !== POOL_SIZE) throw new Error(`Række ${poolId} har ${ids.length} hold i stedet for ${POOL_SIZE}.`);
    const ins = db.prepare(`INSERT INTO fixtures (competition, league_id, pool_id, season_no, round, home_team_id, away_team_id)
        VALUES ('LEAGUE', ?, ?, ?, ?, ?, ?)`);
    roundRobin(ids).forEach((games, r) => games.forEach(([h, a]) => {
        if (r + 1 >= fromRound) ins.run(lg.id, poolId, season, r + 1, h, a);
        if (r + POOL_SIZE >= fromRound) ins.run(lg.id, poolId, season, r + POOL_SIZE, a, h);
    }));
}

// ---------- managere tager pladser ----------
function freeBotTeam(db, lg) {
    return db.prepare(`SELECT t.id, t.club_id FROM teams t JOIN clubs c ON c.id = t.club_id JOIN pools p ON p.id = t.pool_id
        WHERE t.league_id = ? AND t.kind = ? AND c.user_id IS NULL AND p.division_level = ?
        ORDER BY p.pool_index, t.id LIMIT 1`).get(lg.id, lg.kind, lowestLevel(db, lg.id));
}

function slotInLowest(db, lg) {
    let slot = freeBotTeam(db, lg);
    if (!slot) {
        addDivision(db, getLeague(db, lg.id), currentRound(db, lg) ?? 1); // ny division midt i sæsonen
        slot = freeBotTeam(db, lg);
    }
    if (!slot) throw new Error('Ingen ledig plads.');
    return slot;
}

/** Ny manager overtager en computerklub i laveste division. */
export function claimSeniorSlot(db, userId, { countryCode, name, color, youth }) {
    const lg = ensureLeague(db, countryCode, 'SENIOR');
    const clean = String(name).trim().slice(0, 40);
    return tx(db, () => {
        if (db.prepare('SELECT 1 FROM clubs WHERE LOWER(name) = LOWER(?)').get(clean)) throw new Error('Klubnavnet er optaget.');
        const slot = slotInLowest(db, lg);
        db.prepare(`UPDATE clubs SET user_id = ?, name = ?, stadium_name = ?, badge_color = ?, youth_squad_name = ?, credits = 1500000 WHERE id = ?`)
            .run(userId, clean, `${clean} Stadion`, /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#2563eb', String(youth || `${clean} U19`).slice(0, 32), slot.club_id);
        return { clubId: slot.club_id, teamId: slot.id, leagueId: lg.id };
    });
}

/** Manageren tilmelder sin klub til U23-ligaen og overtager en bots plads i laveste U23-division. */
export function enrollU23(db, clubId) {
    const club = db.prepare('SELECT id, user_id, country_code FROM clubs WHERE id = ?').get(clubId);
    if (!club?.user_id) throw new Error('Kun managere kan tilmelde et U23-hold.');
    const existing = db.prepare("SELECT id FROM teams WHERE club_id = ? AND kind = 'U23'").get(clubId);
    if (existing) return { teamId: existing.id };
    const lg = ensureLeague(db, club.country_code, 'U23');
    return tx(db, () => {
        const slot = slotInLowest(db, lg);
        db.prepare('UPDATE teams SET club_id = ? WHERE id = ?').run(clubId, slot.id);
        return { teamId: slot.id };
    });
}

// ---------- resultater og stilling ----------
export function recordResult(db, fixtureId, homeScore, awayScore, { matchId = null, netCredits = 0 } = {}) {
    return tx(db, () => {
        const f = db.prepare('SELECT * FROM fixtures WHERE id = ?').get(fixtureId);
        if (!f || f.status !== 'SCHEDULED') throw new Error('Kampen kan ikke registreres.');
        db.prepare("UPDATE fixtures SET status = 'PLAYED', home_score = ?, away_score = ?, match_id = ?, net_credits = ? WHERE id = ?")
            .run(homeScore, awayScore, matchId, netCredits, fixtureId);
        if (f.competition !== 'LEAGUE') return;
        const upd = db.prepare(`UPDATE standings SET played = played + 1, won = won + ?, drawn = drawn + ?, lost = lost + ?,
            goals_for = goals_for + ?, goals_against = goals_against + ?, points = points + ? WHERE season_no = ? AND team_id = ?`);
        const d = homeScore - awayScore;
        upd.run(d > 0 ? 1 : 0, d === 0 ? 1 : 0, d < 0 ? 1 : 0, homeScore, awayScore, d > 0 ? 3 : d === 0 ? 1 : 0, f.season_no, f.home_team_id);
        upd.run(d < 0 ? 1 : 0, d === 0 ? 1 : 0, d > 0 ? 1 : 0, awayScore, homeScore, d < 0 ? 3 : d === 0 ? 1 : 0, f.season_no, f.away_team_id);
    });
}

// Rækkefølge: point pr. kamp (= point, når alle har spillet lige mange), målforskel, scorede mål, id
export function poolTable(db, poolId, season) {
    return db.prepare(`SELECT s.*, t.club_id FROM standings s JOIN teams t ON t.id = s.team_id WHERE s.pool_id = ? AND s.season_no = ?
        ORDER BY CAST(s.points AS REAL) / MAX(s.played, 1) DESC, s.goals_for - s.goals_against DESC, s.goals_for DESC, s.team_id`).all(poolId, season);
}

/**
 * Spiller næste runde i en liga. playFn(fixture) skal returnere { homeScore, awayScore, matchId?, netCredits? }.
 * Hvis det var sidste runde, køres sæsonskiftet med det samme.
 */
export function playNextRound(db, leagueId, playFn) {
    return tx(db, () => {
        const lg = getLeague(db, leagueId);
        const round = currentRound(db, lg);
        if (round == null) return { round: null, rolled: rollOverSeason(db, leagueId) };
        const games = db.prepare("SELECT * FROM fixtures WHERE league_id = ? AND season_no = ? AND round = ? AND status = 'SCHEDULED'").all(leagueId, lg.current_season, round);
        for (const f of games) {
            const r = playFn(f);
            recordResult(db, f.id, r.homeScore, r.awayScore, r);
        }
        return { round, played: games.length, rolled: currentRound(db, lg) == null ? rollOverSeason(db, leagueId) : null };
    });
}

// ---------- SÆSONSKIFTE ----------
export function rollOverSeason(db, leagueId) {
    return tx(db, () => {
        const lg = getLeague(db, leagueId);
        const season = lg.current_season;
        if (currentRound(db, lg) != null) throw new Error('Sæsonen er ikke færdigspillet.');

        const pools = db.prepare('SELECT * FROM pools WHERE league_id = ? ORDER BY division_level, pool_index').all(leagueId);

        // 1. Frys sluttabellerne
        const setRank = db.prepare('UPDATE standings SET final_rank = ? WHERE season_no = ? AND team_id = ?');
        const table = new Map();
        for (const p of pools) {
            const rows = poolTable(db, p.id, season);
            rows.forEach((r, i) => setRank.run(i + 1, season, r.team_id));
            table.set(p.id, rows.map(r => r.team_id));
        }

        // 2. Beregn alle ryk ud fra de frosne tabeller. Hver forælder bytter med hvert barn:
        //    nr. 15 -> første børnerække, nr. 16 -> anden børnerække; børnenes vindere rykker op.
        const moves = [];
        for (const p of pools) {
            const kids = pools.filter(c => c.parent_pool_id === p.id);
            if (!kids.length) continue;
            if (kids.length !== 2) throw new Error(`Række ${p.id} har ${kids.length} børnerækker.`);
            const down = table.get(p.id).slice(-2);
            kids.forEach((child, i) => {
                moves.push({ team: down[i], from: p.id, to: child.id, reason: 'RELEGATED' });
                moves.push({ team: table.get(child.id)[0], from: child.id, to: p.id, reason: 'PROMOTED' });
            });
        }

        // 3. Udfør og log
        const move = db.prepare('UPDATE teams SET pool_id = ? WHERE id = ?');
        const log = db.prepare('INSERT INTO season_moves (league_id, season_no, team_id, from_pool_id, to_pool_id, reason) VALUES (?, ?, ?, ?, ?, ?)');
        for (const m of moves) {
            move.run(m.to, m.team);
            log.run(leagueId, season, m.team, m.from, m.to, m.reason);
        }

        // 4. Sikkerhedstjek: alle rækker skal stadig have præcis 16 hold
        const sizes = db.prepare('SELECT pool_id, COUNT(*) n FROM teams WHERE league_id = ? GROUP BY pool_id').all(leagueId);
        if (sizes.length !== pools.length || sizes.some(s => s.n !== POOL_SIZE)) throw new Error('Sæsonskifte afbrudt: en række har ikke 16 hold.');

        // 5. Luk sæsonen, ny sæson
        db.prepare("UPDATE league_seasons SET status = 'FINISHED', finished_at = CURRENT_TIMESTAMP WHERE league_id = ? AND season_no = ?").run(leagueId, season);
        const next = season + 1;
        db.prepare('UPDATE leagues SET current_season = ? WHERE id = ?').run(next, leagueId);
        db.prepare('INSERT INTO league_seasons (league_id, season_no) VALUES (?, ?)').run(leagueId, next);
        const fresh = getLeague(db, leagueId);

        // 6. Dynamisk skalering: ny division, hvis laveste division er ved at være fyldt med managere
        let addedDivision = null;
        const low = lowestLevel(db, leagueId);
        const humans = db.prepare(`SELECT COUNT(*) n FROM teams t JOIN clubs c ON c.id = t.club_id JOIN pools p ON p.id = t.pool_id
            WHERE t.league_id = ? AND p.division_level = ? AND c.user_id IS NOT NULL`).get(leagueId, low).n;
        if (low < fresh.max_divisions && humans / (POOL_SIZE * 2 ** (low - 1)) >= GROW_AT) addedDivision = addDivision(db, fresh);

        // 7. Stillinger og kampprogram for den nye sæson (nye hold fra punkt 6 har allerede fået begge dele)
        db.prepare(`INSERT INTO standings (season_no, team_id, league_id, pool_id)
            SELECT ?, t.id, t.league_id, t.pool_id FROM teams t WHERE t.league_id = ?
            AND NOT EXISTS (SELECT 1 FROM standings s WHERE s.season_no = ? AND s.team_id = t.id)`).run(next, leagueId, next);
        for (const p of pools) buildPoolFixtures(db, fresh, p.id, next);

        return {
            league: lg.name, finishedSeason: season, newSeason: next,
            champion: table.get(pools[0].id)[0], moves: moves.length, addedDivision
        };
    });
}
