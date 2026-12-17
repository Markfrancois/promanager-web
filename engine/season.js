import { get, all, run, exec, transaction, db as tursoDb } from '../db-helpers.js';

export async function tx(db, fn) {
    return transaction(() => fn(db || tursoDb));
}

async function hasColumn(tableName, columnName) {
    const cols = await all(`PRAGMA table_info(${tableName})`);
    return cols.some(c => c.name === columnName);
}

export async function migrateWorld(db) {
    const client = db || tursoDb;
    const existing = await get("SELECT name FROM sqlite_master WHERE type='table' AND name='countries'");
    if (existing) {
        const c = await get('SELECT COUNT(*) n FROM countries');
        if (Number(c?.n || 0) >= 8) {
            await ensureLeagueStructure(client);
            return;
        }
    }
    await tursoDb.executeMultiple(`
        CREATE TABLE IF NOT EXISTS countries (
            code TEXT PRIMARY KEY,
            name_da TEXT NOT NULL,
            name_en TEXT,
            is_playable INTEGER DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS leagues (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            country_code TEXT NOT NULL REFERENCES countries(code),
            kind TEXT NOT NULL DEFAULT 'SENIOR',
            name TEXT NOT NULL,
            pool_size INTEGER NOT NULL DEFAULT 16,
            min_divisions INTEGER NOT NULL DEFAULT 2,
            max_divisions INTEGER NOT NULL DEFAULT 11,
            current_season INTEGER NOT NULL DEFAULT 1,
            UNIQUE(country_code, kind)
        );
        CREATE TABLE IF NOT EXISTS pools (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            league_id INTEGER NOT NULL REFERENCES leagues(id),
            division_level INTEGER NOT NULL,
            pool_index INTEGER NOT NULL,
            name TEXT NOT NULL,
            UNIQUE(league_id, division_level, pool_index)
        );
        CREATE TABLE IF NOT EXISTS teams (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            pool_id INTEGER NOT NULL REFERENCES pools(id),
            league_id INTEGER NOT NULL REFERENCES leagues(id),
            kind TEXT NOT NULL CHECK(kind IN ('SENIOR','U23')),
            club_id INTEGER,
            bot_name TEXT,
            bot_strength INTEGER DEFAULT 55,
            UNIQUE(pool_id, kind, club_id)
        );
        CREATE TABLE IF NOT EXISTS fixtures (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            league_id INTEGER NOT NULL REFERENCES leagues(id),
            pool_id INTEGER NOT NULL REFERENCES pools(id),
            season_no INTEGER NOT NULL,
            round INTEGER NOT NULL,
            competition TEXT NOT NULL CHECK(competition IN ('LEAGUE','U23')),
            home_team_id INTEGER NOT NULL REFERENCES teams(id),
            away_team_id INTEGER NOT NULL REFERENCES teams(id),
            match_id INTEGER,
            home_goals INTEGER,
            away_goals INTEGER,
            attendance INTEGER DEFAULT 0,
            net_credits INTEGER DEFAULT 0,
            status TEXT DEFAULT 'SCHEDULED' CHECK(status IN ('SCHEDULED','PLAYED'))
        );
    `);
    const cols = await all('PRAGMA table_info(clubs)');
    if (cols.length && !cols.some(c => c.name === 'league_id')) {
        await exec('ALTER TABLE clubs ADD COLUMN league_id INTEGER');
        await exec('ALTER TABLE clubs ADD COLUMN division_level INTEGER DEFAULT 1');
        await exec('ALTER TABLE clubs ADD COLUMN pool_index INTEGER DEFAULT 1');
    }
    const fcols = await all('PRAGMA table_info(fixtures)');
    if (!fcols.some(c => c.name === 'attendance')) {
        await exec('ALTER TABLE fixtures ADD COLUMN attendance INTEGER DEFAULT 0');
        await exec('ALTER TABLE fixtures ADD COLUMN net_credits INTEGER DEFAULT 0');
    }
    const seed = [
        ['DEN', 'Danmark', 'Denmark', 1], ['ENG', 'England', 'England', 1], ['GER', 'Tyskland', 'Germany', 1],
        ['ESP', 'Spanien', 'Spain', 1], ['ITA', 'Italien', 'Italy', 1], ['FRA', 'Frankrig', 'France', 1],
        ['NED', 'Holland', 'Netherlands', 1], ['POR', 'Portugal', 'Portugal', 1],
        ['SWE', 'Sverige', 'Sweden', 0], ['NOR', 'Norge', 'Norway', 0], ['BEL', 'Belgien', 'Belgium', 0],
        ['SCO', 'Skotland', 'Scotland', 0], ['SUI', 'Schweiz', 'Switzerland', 0], ['AUT', 'Østrig', 'Austria', 0],
        ['POL', 'Polen', 'Poland', 0], ['CZE', 'Tjekkiet', 'Czechia', 0], ['TUR', 'Tyrkiet', 'Turkey', 0],
        ['GRE', 'Grækenland', 'Greece', 0], ['CRO', 'Kroatien', 'Croatia', 0], ['UKR', 'Ukraine', 'Ukraine', 0],
        ['BRA', 'Brasilien', 'Brazil', 0], ['ARG', 'Argentina', 'Argentina', 0], ['USA', 'USA', 'USA', 0],
        ['MEX', 'Mexico', 'Mexico', 0], ['JPN', 'Japan', 'Japan', 0], ['KOR', 'Sydkorea', 'South Korea', 0],
        ['AUS', 'Australien', 'Australia', 0], ['MAR', 'Marokko', 'Morocco', 0], ['SEN', 'Senegal', 'Senegal', 0],
        ['COL', 'Colombia', 'Colombia', 0]
    ];
    const hasEnCol = await hasColumn('countries', 'name_en');
    for (const [code, da, en, play] of seed) {
        if (hasEnCol) {
            await run('INSERT OR IGNORE INTO countries(code,name_da,name_en,is_playable) VALUES(?,?,?,?)', [code, da, en, play]);
        } else {
            await run('INSERT OR IGNORE INTO countries(code,name_da,is_playable) VALUES(?,?,?)', [code, da, play]);
        }
    }
    await ensureLeagueStructure(client);
    await migrateExistingClubs(client);
}

async function ensureLeagueStructure(db) {
    const client = db || tursoDb;
    const playable = await all('SELECT * FROM countries WHERE is_playable = 1 ORDER BY name_da');
    for (const c of playable) {
        let league = await get("SELECT * FROM leagues WHERE country_code = ? AND kind = 'SENIOR'", [c.code]);
        if (!league) {
            await run("INSERT INTO leagues(country_code, kind, name, pool_size, min_divisions, max_divisions, current_season) VALUES(?, 'SENIOR', ?, 16, 2, 11, 1)", [c.code, `${c.name_da} Liga`]);
            league = await get("SELECT * FROM leagues WHERE country_code = ? AND kind = 'SENIOR'", [c.code]);
        }
        await ensurePool(client, league.id, c.name_da, 1, 1);
        await ensurePool(client, league.id, c.name_da, 2, 1);
    }
}

async function ensurePool(db, leagueId, countryName, divLevel, poolIndex) {
    const client = db || tursoDb;
    const roman = divLevel === 1 ? 'I' : 'II';
    const name = `${countryName} Division ${roman} - Pulje ${poolIndex}`;
    await run('INSERT OR IGNORE INTO pools(league_id,division_level,pool_index,name) VALUES(?,?,?,?)', [leagueId, divLevel, poolIndex, name]);
    const pool = await get('SELECT * FROM pools WHERE league_id=? AND division_level=? AND pool_index=?', [leagueId, divLevel, poolIndex]);
    const league = await get('SELECT * FROM leagues WHERE id=?', [leagueId]);
    const seasonNo = Number(league?.current_season || 1);
    const existing = await all("SELECT * FROM teams WHERE pool_id=? AND kind='SENIOR'", [pool.id]);
    const baseStr = divLevel === 1 ? 66 - (poolIndex - 1) * 3 : 56 - (poolIndex - 1) * 3;
    const botNames = ['FC Nord', 'BK Centrum', 'IF Vest', 'SK Øst', 'AC Syd', 'FK Kronborg', 'IF Sønder', 'BK Valby', 'FC Havn', 'SKfjord'];
    for (let i = existing.length; i < 10; i++) {
        await run("INSERT INTO teams(pool_id,league_id,kind,bot_name,bot_strength) VALUES(?,?,'SENIOR',?,?)", [
            pool.id,
            leagueId,
            `${botNames[i % botNames.length]} ${roman}.${poolIndex}${String.fromCharCode(65 + i)}`,
            baseStr + (i % 5) - 2
        ]);
    }
    const fixCountRow = await get("SELECT COUNT(*) n FROM fixtures WHERE pool_id=? AND competition='LEAGUE' AND season_no=?", [pool.id, seasonNo]);
    if (Number(fixCountRow?.n || 0) === 0) {
        await generateFixturesForPool(client, pool.id, leagueId, seasonNo, 'LEAGUE');
    }
    return pool;
}

export async function generateFixturesForPool(db, poolId, leagueId, seasonNo, competition) {
    const client = db || tursoDb;
    const teamKind = competition === 'U23' ? 'U23' : 'SENIOR';
    const teams = await all('SELECT id FROM teams WHERE pool_id=? AND kind=? ORDER BY id', [poolId, teamKind]);
    if (teams.length < 2) return;
    const ids = teams.map(t => t.id);
    if (ids.length % 2 === 1) ids.push(null);
    const n = ids.length;
    const roundsPerHalf = n - 1;
    const half = [...ids];
    const anchor = half.shift();
    const pairsByRound = [];
    for (let r = 0; r < roundsPerHalf; r++) {
        const rot = [anchor, ...half];
        const roundPairs = [];
        for (let i = 0; i < n / 2; i++) {
            const a = rot[i];
            const b = rot[n - 1 - i];
            if (a && b) {
                roundPairs.push(r % 2 === 0 ? [a, b] : [b, a]);
            }
        }
        pairsByRound.push(roundPairs);
        half.unshift(half.pop());
    }
    let roundNo = 1;
    for (const rp of pairsByRound) {
        for (const [h, a] of rp) {
            await run('INSERT INTO fixtures(league_id,pool_id,season_no,round,competition,home_team_id,away_team_id) VALUES(?,?,?,?,?,?,?)', [
                leagueId, poolId, seasonNo, roundNo, competition, h, a
            ]);
        }
        roundNo++;
    }
    for (const rp of pairsByRound) {
        for (const [h, a] of rp) {
            await run('INSERT INTO fixtures(league_id,pool_id,season_no,round,competition,home_team_id,away_team_id) VALUES(?,?,?,?,?,?,?)', [
                leagueId, poolId, seasonNo, roundNo, competition, a, h
            ]);
        }
        roundNo++;
    }
}

async function migrateExistingClubs(db) {
    const client = db || tursoDb;
    const clubs = await all('SELECT id, name FROM clubs ORDER BY id');
    const denLeague = await get("SELECT * FROM leagues WHERE country_code='DEN' AND kind='SENIOR'");
    if (!denLeague) return;
    const div2Pool = await get('SELECT * FROM pools WHERE league_id=? AND division_level=2 AND pool_index=1', [denLeague.id]);
    if (!div2Pool) return;
    for (const club of clubs) {
        const already = await get("SELECT id FROM teams WHERE club_id=? AND kind='SENIOR'", [club.id]);
        if (already) continue;
        let bot = await get("SELECT id FROM teams WHERE pool_id=? AND kind='SENIOR' AND club_id IS NULL ORDER BY id LIMIT 1", [div2Pool.id]);
        if (!bot) {
            const divCountRow = await get('SELECT COUNT(*) n FROM pools WHERE league_id=? AND division_level=2', [denLeague.id]);
            const nextPool = await ensurePool(client, denLeague.id, 'Danmark', 2, Number(divCountRow?.n || 0) + 1);
            bot = await get("SELECT id FROM teams WHERE pool_id=? AND kind='SENIOR' AND club_id IS NULL ORDER BY id LIMIT 1", [nextPool.id]);
        }
        await run('UPDATE teams SET club_id=?, bot_name=NULL WHERE id=?', [club.id, bot.id]);
        await run('UPDATE clubs SET league_id=?, division_level=2, pool_index=? WHERE id=?', [denLeague.id, div2Pool.pool_index, club.id]);
    }
}

export async function playableCountries(db) {
    const hasEnCol = await hasColumn('countries', 'name_en');
    const selectCols = hasEnCol
        ? 'code, name_da, COALESCE(name_en, name_da) AS name_en'
        : 'code, name_da, name_da AS name_en';
    const rows = await all(`SELECT ${selectCols} FROM countries WHERE is_playable=1 ORDER BY name_da`);
    const out = [];
    for (const c of rows) {
        const league = await get("SELECT id FROM leagues WHERE country_code=? AND kind='SENIOR'", [c.code]);
        const open = league ? await get(`
            SELECT COUNT(*) n FROM teams t JOIN pools p ON p.id=t.pool_id
            WHERE t.league_id=? AND t.kind='SENIOR' AND t.club_id IS NULL AND p.division_level=2
        `, [league.id]) : null;
        out.push({ ...c, open_spots: Number(open?.n || 0) });
    }
    return out;
}

export async function claimSeniorSlot(db, userId, { countryCode = 'DEN', name, color = '#2563eb', youth }) {
    const client = db || tursoDb;
    return tx(client, async () => {
        const country = await get('SELECT * FROM countries WHERE code=? AND is_playable=1', [countryCode])
            || await get("SELECT * FROM countries WHERE code='DEN'");
        const league = await get("SELECT * FROM leagues WHERE country_code=? AND kind='SENIOR'", [country.code]);
        let slot = await get(`
            SELECT t.id team_id, p.id pool_id, p.division_level, p.pool_index
            FROM teams t JOIN pools p ON p.id=t.pool_id
            WHERE t.league_id=? AND t.kind='SENIOR' AND t.club_id IS NULL AND p.division_level=2
            ORDER BY p.pool_index, t.id LIMIT 1
        `, [league.id]);
        if (!slot) {
            const countRow = await get('SELECT COUNT(*) n FROM pools WHERE league_id=? AND division_level=2', [league.id]);
            const newPool = await ensurePool(client, league.id, country.name_da, 2, Number(countRow?.n || 0) + 1);
            const firstBot = await get("SELECT id FROM teams WHERE pool_id=? AND kind='SENIOR' AND club_id IS NULL ORDER BY id LIMIT 1", [newPool.id]);
            slot = { team_id: firstBot.id, pool_id: newPool.id, division_level: 2, pool_index: newPool.pool_index };
        }
        const clubRes = await run(`
            INSERT INTO clubs (user_id, name, stadium_name, badge_color, youth_squad_name, credits, locked_credits,
                stadium_tier, stadium_capacity, stadium_condition, ticket_price, supporter_count,
                training_level, pitch_level, physio_level, formation, mentality, tempo,
                win_streak, vifa_points, league_points, goals_for, goals_against,
                youth_pulls_this_week, last_reset_date, last_sold_out, league_id, division_level, pool_index)
            VALUES (?, ?, ?, ?, ?, 1500000, 0, 1, 1000, 100, 12, 1200, 1, 1, 1, '4-4-2', 'BALANCED', 'NORMAL',
                0, 1000, 0, 0, 0, 0, '', 0, ?, ?, ?)
        `, [userId, name, `${name} Stadion`.slice(0, 60), color, youth || `${name} U19`, league.id, slot.division_level, slot.pool_index]);
        const clubId = Number(clubRes.lastInsertRowid);
        await run('UPDATE teams SET club_id=?, bot_name=NULL WHERE id=?', [clubId, slot.team_id]);
        await run("INSERT INTO sponsorships(club_id,sponsor_name,base_weekly_income,bonus_target_wins,bonus_amount) VALUES(?,'Nordic Tech Partner',45000,2,75000)", [clubId]);
        await run("INSERT INTO staff(club_id,name,role,motivation,keeper_rating,outfield_rating,youth_rating) VALUES(?,'Mikkel Holm','TRAINER',14,13,14,13),(?,'Sofie Dalgaard','SCOUT',15,10,12,14)", [clubId, clubId]);
        const starter = [
            ['Kasper','Bjerre',25,'GK',62,55,74,42,72,64,64,76,4000,1,'SENIOR'],
            ['Simon','Krog',24,'DEF',64,60,73,48,75,68,69,78,4500,2,'SENIOR'],
            ['Daniel','Møller',26,'DEF',63,59,72,46,74,66,67,75,4500,3,'SENIOR'],
            ['Rasmus','Toft',22,'DEF',65,63,71,50,76,72,73,81,4200,4,'SENIOR'],
            ['Frederik','Lindholm',23,'DEF',67,65,70,52,77,74,75,80,4200,5,'SENIOR'],
            ['Jonas','Kjær',25,'MID',74,71,65,64,78,71,70,80,5200,6,'SENIOR'],
            ['Lukas','Svensson',22,'MID',75,73,62,66,77,73,72,83,4800,7,'SENIOR'],
            ['Oliver','Bak',24,'MID',72,74,60,67,76,76,75,81,4900,8,'SENIOR'],
            ['Andreas','Nissen',21,'MID',73,75,58,65,75,78,77,85,4600,9,'SENIOR'],
            ['Mads','Skov',24,'ATT',64,72,44,75,74,77,78,81,5500,10,'SENIOR'],
            ['Victor','Vang',20,'ATT',62,74,42,76,73,80,81,87,5000,11,'SENIOR'],
            ['Mathias','Eriksen',27,'MID',68,67,64,62,72,68,68,72,3500,12,'SENIOR'],
            ['Nikolai','Hauge',23,'DEF',60,58,68,44,71,67,67,74,3300,13,'SENIOR'],
            ['Jakob','Dam',22,'ATT',58,68,40,70,70,75,76,77,3400,14,'SENIOR'],
            ['Oscar','Holst',17,'MID',65,66,54,57,74,72,72,88,1500,99,'YOUTH'],
            ['Aksel','Rømer',16,'ATT',56,65,38,64,72,76,77,89,1400,99,'YOUTH']
        ];
        let capId = null;
        for (let i = 0; i < starter.length; i++) {
            const [fn, ln, age, pos, pa, dr, ta, sh, st, ac, sp, pot, wage, ord, sq] = starter[i];
            const ovr = Math.min(99, Math.max(40, Math.round((pa + dr + ta + sh + st + ac + sp) / 7)));
            const res = await run(`
                INSERT INTO players(
                    club_id, squad_type, first_name, last_name, age, primary_position,
                    passing, dribbling, tackling, shooting, stamina, acceleration, speed,
                    leadership, perseverance, overall_rating, potential, scouted_potential,
                    contract_days, market_value, wage, distinction, lineup_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 65, 72, ?, ?, ?, 21, ?, ?, ?, ?)
            `, [
                clubId, sq, fn, ln, age, pos,
                pa, dr, ta, sh, st, ac, sp,
                ovr, pot, pot >= 84 ? 'Elite' : 'Promising',
                ovr * 15000, wage,
                age <= 20 && pot >= 86 ? 'WONDERKID' : 'STANDARD', ord
            ]);
            if (i === 5) capId = Number(res.lastInsertRowid);
        }
        await run('UPDATE clubs SET captain_id=? WHERE id=?', [capId, clubId]);
        return { clubId, poolId: slot.pool_id };
    });
}

export async function enrollU23(db, clubId) {
    const client = db || tursoDb;
    return tx(client, async () => {
        const club = await get('SELECT * FROM clubs WHERE id=?', [clubId]);
        const existing = await get("SELECT t.*, p.name pool_name FROM teams t JOIN pools p ON p.id=t.pool_id WHERE t.club_id=? AND t.kind='U23'", [clubId]);
        if (existing) return { alreadyEnrolled: true, poolName: existing.pool_name };
        if (Number(club.credits) < 250000) throw new Error('U23-tilmelding koster 250.000 Credits.');
        await run('UPDATE clubs SET credits = credits - 250000 WHERE id=?', [clubId]);
        const league = await get('SELECT * FROM leagues WHERE id=?', [club.league_id]);
        const country = await get('SELECT name_da FROM countries WHERE code=?', [league.country_code]);
        let pool = await get("SELECT p.* FROM pools p JOIN teams t ON t.pool_id=p.id WHERE p.league_id=? AND p.division_level=90 GROUP BY p.id HAVING COUNT(t.id)<8 LIMIT 1", [league.id]);
        if (!pool) {
            const idxRow = await get('SELECT COUNT(*)+1 n FROM pools WHERE league_id=? AND division_level=90', [league.id]);
            const idx = Number(idxRow?.n || 1);
            await run('INSERT INTO pools(league_id,division_level,pool_index,name) VALUES(?,90,?,?)', [league.id, idx, `${country.name_da} U23 Liga - Pulje ${idx}`]);
            pool = await get('SELECT * FROM pools WHERE league_id=? AND division_level=90 AND pool_index=?', [league.id, idx]);
            for (let i = 0; i < 7; i++) {
                await run("INSERT INTO teams(pool_id,league_id,kind,bot_name,bot_strength) VALUES(?,?,'U23',?,52)", [pool.id, league.id, `U23 Akademi ${i + 1}`]);
            }
        }
        await run("INSERT INTO teams(pool_id,league_id,kind,club_id) VALUES(?,?,'U23',?)", [pool.id, league.id, clubId]);
        await run('DELETE FROM fixtures WHERE pool_id=? AND season_no=?', [pool.id, league.current_season]);
        await generateFixturesForPool(client, pool.id, league.id, league.current_season, 'U23');
        return { alreadyEnrolled: false, poolName: pool.name };
    });
}

export async function poolTable(db, poolId, seasonNo) {
    const teams = await all("SELECT t.*, c.name club_name, c.vifa_points FROM teams t LEFT JOIN clubs c ON c.id=t.club_id WHERE t.pool_id=? AND t.kind='SENIOR'", [poolId]);
    const fixtures = await all("SELECT * FROM fixtures WHERE pool_id=? AND season_no=? AND competition='LEAGUE' AND status='PLAYED'", [poolId, seasonNo]);
    const map = new Map();
    for (const t of teams) {
        map.set(t.id, {
            team_id: t.id,
            club_id: t.club_id,
            name: t.club_name || t.bot_name,
            is_bot: !t.club_id,
            vifa_points: t.vifa_points || 1000,
            played: 0, won: 0, drawn: 0, lost: 0, goals_for: 0, goals_against: 0, points: 0
        });
    }
    for (const f of fixtures) {
        const h = map.get(f.home_team_id);
        const a = map.get(f.away_team_id);
        if (!h || !a) continue;
        h.played++; a.played++;
        h.goals_for += f.home_goals; h.goals_against += f.away_goals;
        a.goals_for += f.away_goals; a.goals_against += f.home_goals;
        if (f.home_goals > f.away_goals) { h.won++; h.points += 3; a.lost++; }
        else if (f.home_goals < f.away_goals) { a.won++; a.points += 3; h.lost++; }
        else { h.drawn++; a.drawn++; h.points++; a.points++; }
    }
    return [...map.values()].sort((x, y) =>
        y.points - x.points ||
        (y.goals_for - y.goals_against) - (x.goals_for - x.goals_against) ||
        y.goals_for - x.goals_for ||
        x.name.localeCompare(y.name)
    );
}