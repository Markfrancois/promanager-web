import crypto from 'crypto';
import db from '../db.js';

export function computeOverall(player) {
    const pos = player.primary_position || 'MID';
    const weights = {
        GK: { tackling: 0.30, passing: 0.25, stamina: 0.15, speed: 0.15, acceleration: 0.15 },
        DEF: { tackling: 0.35, speed: 0.20, stamina: 0.15, passing: 0.15, acceleration: 0.15 },
        MID: { passing: 0.30, dribbling: 0.25, stamina: 0.20, shooting: 0.15, tackling: 0.10 },
        ATT: { shooting: 0.35, dribbling: 0.25, acceleration: 0.20, speed: 0.20 }
    };
    const w = weights[pos] || weights.MID;
    let total = 0;
    let sumW = 0;
    for (const [k, weight] of Object.entries(w)) {
        total += Number(player[k] || 50) * weight;
        sumW += weight;
    }
    return Math.min(99, Math.max(40, Math.round(total / sumW)));
}

export function computeDistinction(age, overall, potential) {
    if (age <= 20 && potential >= 86) return 'WONDERKID';
    if (age >= 31 && overall >= 78) return 'VETERAN';
    if (potential - overall >= 14) return 'PROSPECT';
    return 'STANDARD';
}

export function getScoutGrade(potential) {
    if (potential >= 90) return 'World Class';
    if (potential >= 84) return 'Elite';
    if (potential >= 77) return 'Promising';
    return 'Solid';
}

export function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
    if (!storedHash || !storedHash.includes(':')) return false;
    const [salt, originalHex] = storedHash.split(':');
    const derived = crypto.scryptSync(password, salt, 64);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) return false;
    return crypto.timingSafeEqual(derived, original);
}

export function createToken() {
    return crypto.randomBytes(24).toString('hex');
}

export function buildFallbackEmail(username) {
    const clean = String(username || 'manager')
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, '_')
        .slice(0, 32) || 'manager';
    return `${clean}@promanager.local`;
}

async function ensureCoreTables(client) {
    const statements = [
        `CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            user_tier TEXT DEFAULT 'pro',
            tickets INTEGER DEFAULT 25,
            auth_token TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS clubs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            stadium_name TEXT NOT NULL,
            badge_color TEXT DEFAULT '#2563eb',
            youth_squad_name TEXT DEFAULT 'Youth Academy',
            credits INTEGER DEFAULT 1500000,
            locked_credits INTEGER DEFAULT 0,
            stadium_tier INTEGER DEFAULT 1,
            stadium_capacity INTEGER DEFAULT 1000,
            stadium_condition INTEGER DEFAULT 100,
            ticket_price INTEGER DEFAULT 12,
            supporter_count INTEGER DEFAULT 1200,
            training_level INTEGER DEFAULT 1,
            pitch_level INTEGER DEFAULT 1,
            physio_level INTEGER DEFAULT 1,
            formation TEXT DEFAULT '4-4-2',
            mentality TEXT DEFAULT 'BALANCED',
            tempo TEXT DEFAULT 'NORMAL',
            captain_id INTEGER,
            win_streak INTEGER DEFAULT 0,
            vifa_points INTEGER DEFAULT 1000,
            league_points INTEGER DEFAULT 0,
            goals_for INTEGER DEFAULT 0,
            goals_against INTEGER DEFAULT 0,
            youth_pulls_this_week INTEGER DEFAULT 0,
            last_reset_date TEXT DEFAULT '',
            last_sold_out INTEGER DEFAULT 0,
            league_id INTEGER,
            division_level INTEGER DEFAULT 1,
            pool_index INTEGER DEFAULT 1,
            created_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            squad_type TEXT DEFAULT 'SENIOR',
            first_name TEXT NOT NULL,
            last_name TEXT NOT NULL,
            age INTEGER NOT NULL,
            primary_position TEXT NOT NULL,
            passing INTEGER DEFAULT 50,
            dribbling INTEGER DEFAULT 50,
            tackling INTEGER DEFAULT 50,
            shooting INTEGER DEFAULT 50,
            stamina INTEGER DEFAULT 70,
            acceleration INTEGER DEFAULT 60,
            speed INTEGER DEFAULT 60,
            leadership INTEGER DEFAULT 65,
            perseverance INTEGER DEFAULT 72,
            xp_passing REAL DEFAULT 0,
            xp_dribbling REAL DEFAULT 0,
            xp_tackling REAL DEFAULT 0,
            xp_shooting REAL DEFAULT 0,
            xp_stamina REAL DEFAULT 0,
            xp_acceleration REAL DEFAULT 0,
            xp_speed REAL DEFAULT 0,
            overall_rating INTEGER DEFAULT 55,
            potential INTEGER DEFAULT 75,
            scouted_potential TEXT DEFAULT 'Solid',
            contract_days INTEGER DEFAULT 21,
            market_value INTEGER DEFAULT 300000,
            wage INTEGER DEFAULT 3500,
            distinction TEXT DEFAULT 'STANDARD',
            lineup_order INTEGER DEFAULT 99,
            instruction TEXT DEFAULT 'NONE',
            energy INTEGER DEFAULT 100,
            mood INTEGER DEFAULT 75,
            injured_days INTEGER DEFAULT 0,
            training_focus TEXT DEFAULT 'BALANCED',
            training_intensity TEXT DEFAULT 'NORMAL',
            trained_today INTEGER DEFAULT 0,
            auto_train INTEGER DEFAULT 0,
            last_trained_at TEXT
        )`,
        `CREATE TABLE IF NOT EXISTS sponsorships (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            sponsor_name TEXT NOT NULL,
            base_weekly_income INTEGER DEFAULT 45000,
            bonus_target_wins INTEGER DEFAULT 2,
            bonus_amount INTEGER DEFAULT 75000
        )`,
        `CREATE TABLE IF NOT EXISTS staff (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            role TEXT NOT NULL,
            motivation INTEGER DEFAULT 12,
            keeper_rating INTEGER DEFAULT 10,
            outfield_rating INTEGER DEFAULT 12,
            youth_rating INTEGER DEFAULT 12
        )`,
        `CREATE TABLE IF NOT EXISTS scout_reports (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            player_id INTEGER,
            criteria TEXT,
            grade TEXT,
            summary TEXT,
            ready_at TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS matches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            home_club_id INTEGER NOT NULL,
            away_club_id INTEGER NOT NULL,
            home_score INTEGER DEFAULT 0,
            away_score INTEGER DEFAULT 0,
            attendance INTEGER DEFAULT 0,
            event_log TEXT,
            played_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS transfers (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            player_id INTEGER NOT NULL,
            seller_club_id INTEGER NOT NULL,
            list_price INTEGER NOT NULL,
            current_bid INTEGER NOT NULL,
            highest_bidder_club_id INTEGER,
            auction_started INTEGER DEFAULT 0,
            expires_at TEXT,
            status TEXT DEFAULT 'ACTIVE',
            created_at TEXT DEFAULT (datetime('now'))
        )`,
        `CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            category TEXT NOT NULL,
            amount INTEGER NOT NULL,
            description TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )`
    ];

    for (const sql of statements) {
        await client.execute(sql);
    }
}

export async function createStarterClubForUser(client, userId, clubName, badgeColor = '#2563eb', youthSquadName = 'Youth Academy') {
    const cleanName = String(clubName || 'New Club').trim().slice(0, 40) || 'New Club';
    const cleanColor = /^#[0-9a-fA-F]{6}$/.test(badgeColor || '') ? badgeColor : '#2563eb';
    const cleanYouth = String(youthSquadName || `${cleanName} U19`).trim().slice(0, 32) || 'Youth Academy';

    const clubRes = await client.execute({
        sql: `
            INSERT INTO clubs (
                user_id, name, stadium_name, badge_color, youth_squad_name, credits, locked_credits,
                stadium_tier, stadium_capacity, stadium_condition, ticket_price, supporter_count,
                training_level, pitch_level, physio_level, formation, mentality, tempo,
                win_streak, vifa_points, league_points, goals_for, goals_against,
                youth_pulls_this_week, last_reset_date, last_sold_out
            ) VALUES (?, ?, ?, ?, ?, 1500000, 0, 1, 1000, 100, 12, 1200, 1, 1, 1, '4-4-2', 'BALANCED', 'NORMAL', 0, 1000, 0, 0, 0, 0, '', 0)
        `,
        args: [userId, cleanName, `${cleanName} Stadion`.slice(0, 60), cleanColor, cleanYouth]
    });

    const clubId = Number(clubRes.lastInsertRowid);

    await client.execute({
        sql: `
            INSERT INTO sponsorships (club_id, sponsor_name, base_weekly_income, bonus_target_wins, bonus_amount)
            VALUES (?, 'Nordic Tech Partner', 45000, 2, 75000)
        `,
        args: [clubId]
    });

    await client.execute({
        sql: `
            INSERT INTO staff (club_id, name, role, motivation, keeper_rating, outfield_rating, youth_rating)
            VALUES
                (?, 'Mikkel Holm', 'TRAINER', 14, 13, 14, 13),
                (?, 'Sofie Dalgaard', 'SCOUT', 15, 10, 12, 14)
        `,
        args: [clubId, clubId]
    });

    const starterRoster = [
        { first: 'Kasper', last: 'Bjerre', age: 25, pos: 'GK', pass: 62, drib: 55, tack: 74, shoot: 42, stam: 72, acc: 64, spd: 64, pot: 76, wage: 4000, order: 1 },
        { first: 'Simon', last: 'Krog', age: 24, pos: 'DEF', pass: 64, drib: 60, tack: 73, shoot: 48, stam: 75, acc: 68, spd: 69, pot: 78, wage: 4500, order: 2 },
        { first: 'Daniel', last: 'Møller', age: 26, pos: 'DEF', pass: 63, drib: 59, tack: 72, shoot: 46, stam: 74, acc: 66, spd: 67, pot: 75, wage: 4500, order: 3 },
        { first: 'Rasmus', last: 'Toft', age: 22, pos: 'DEF', pass: 65, drib: 63, tack: 71, shoot: 50, stam: 76, acc: 72, spd: 73, pot: 81, wage: 4200, order: 4 },
        { first: 'Frederik', last: 'Lindholm', age: 23, pos: 'DEF', pass: 67, drib: 65, tack: 70, shoot: 52, stam: 77, acc: 74, spd: 75, pot: 80, wage: 4200, order: 5 },
        { first: 'Jonas', last: 'Kjær', age: 25, pos: 'MID', pass: 74, drib: 71, tack: 65, shoot: 64, stam: 78, acc: 71, spd: 70, pot: 80, wage: 5200, order: 6 },
        { first: 'Lukas', last: 'Svensson', age: 22, pos: 'MID', pass: 75, drib: 73, tack: 62, shoot: 66, stam: 77, acc: 73, spd: 72, pot: 83, wage: 4800, order: 7 },
        { first: 'Oliver', last: 'Bak', age: 24, pos: 'MID', pass: 72, drib: 74, tack: 60, shoot: 67, stam: 76, acc: 76, spd: 75, pot: 81, wage: 4900, order: 8 },
        { first: 'Andreas', last: 'Nissen', age: 21, pos: 'MID', pass: 73, drib: 75, tack: 58, shoot: 65, stam: 75, acc: 78, spd: 77, pot: 85, wage: 4600, order: 9 },
        { first: 'Mads', last: 'Skov', age: 24, pos: 'ATT', pass: 64, drib: 72, tack: 44, shoot: 75, stam: 74, acc: 77, spd: 78, pot: 81, wage: 5500, order: 10 },
        { first: 'Victor', last: 'Vang', age: 20, pos: 'ATT', pass: 62, drib: 74, tack: 42, shoot: 76, stam: 73, acc: 80, spd: 81, pot: 87, wage: 5000, order: 11 },
        { first: 'Mathias', last: 'Eriksen', age: 27, pos: 'MID', pass: 68, drib: 67, tack: 64, shoot: 62, stam: 72, acc: 68, spd: 68, pot: 72, wage: 3500, order: 12 },
        { first: 'Nikolai', last: 'Hauge', age: 23, pos: 'DEF', pass: 60, drib: 58, tack: 68, shoot: 44, stam: 71, acc: 67, spd: 67, pot: 74, wage: 3300, order: 13 },
        { first: 'Jakob', last: 'Dam', age: 22, pos: 'ATT', pass: 58, drib: 68, tack: 40, shoot: 70, stam: 70, acc: 75, spd: 76, pot: 77, wage: 3400, order: 14 },
        { first: 'Oscar', last: 'Holst', age: 17, pos: 'MID', pass: 65, drib: 66, tack: 54, shoot: 57, stam: 74, acc: 72, spd: 72, pot: 88, wage: 1500, order: 99, squadType: 'YOUTH' },
        { first: 'Aksel', last: 'Rømer', age: 16, pos: 'ATT', pass: 56, drib: 65, tack: 38, shoot: 64, stam: 72, acc: 76, spd: 77, pot: 89, wage: 1400, order: 99, squadType: 'YOUTH' }
    ];

    let captainId = null;

    for (const [idx, p] of starterRoster.entries()) {
        const statsObj = {
            primary_position: p.pos,
            passing: p.pass,
            dribbling: p.drib,
            tackling: p.tack,
            shooting: p.shoot,
            stamina: p.stam,
            acceleration: p.acc,
            speed: p.spd
        };
        const ovr = computeOverall(statsObj);
        const dist = computeDistinction(p.age, ovr, p.pot);
        const val = ovr * 15000 + Math.max(0, p.pot - ovr) * 20000;

        const res = await client.execute({
            sql: `
                INSERT INTO players (
                    club_id, squad_type, first_name, last_name, age, primary_position,
                    passing, dribbling, tackling, shooting, stamina, acceleration, speed, leadership, perseverance,
                    overall_rating, potential, scouted_potential, contract_days, market_value, wage, distinction, lineup_order
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 65, 72, ?, ?, ?, 21, ?, ?, ?, ?)
            `,
            args: [
                clubId,
                p.squadType || 'SENIOR',
                p.first,
                p.last,
                p.age,
                p.pos,
                p.pass,
                p.drib,
                p.tack,
                p.shoot,
                p.stam,
                p.acc,
                p.spd,
                ovr,
                p.pot,
                getScoutGrade(p.pot),
                val,
                p.wage,
                dist,
                p.order
            ]
        });

        if (idx === 5) captainId = Number(res.lastInsertRowid);
    }

    if (captainId) {
        await client.execute({
            sql: 'UPDATE clubs SET captain_id = ? WHERE id = ?',
            args: [captainId, clubId]
        });
    }

    return clubId;
}

export async function initializeDatabase() {
    await ensureCoreTables(db);
    return db;
}
