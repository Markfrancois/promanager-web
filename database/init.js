import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = path.join(__dirname, 'promanager.db');
const schemaPath = path.join(__dirname, 'schema.sql');

export function computeOverall(p) {
    if (p.primary_position === 'GK') {
        return Math.round((p.tackling * 0.45) + (p.acceleration * 0.25) + (p.passing * 0.15) + (p.perseverance * 0.15));
    }
    if (p.primary_position === 'DEF') {
        return Math.round((p.tackling * 0.40) + (p.passing * 0.20) + (p.speed * 0.15) + (p.stamina * 0.15) + (p.perseverance * 0.10));
    }
    if (p.primary_position === 'MID') {
        return Math.round((p.passing * 0.35) + (p.dribbling * 0.25) + (p.stamina * 0.15) + (p.tackling * 0.15) + (p.shooting * 0.10));
    }
    return Math.round((p.shooting * 0.40) + (p.dribbling * 0.25) + (p.speed * 0.20) + (p.acceleration * 0.15));
}

export function computeDistinction(age, overall, potential) {
    if (overall >= 88) return 'World Class';
    if (overall >= 80) return 'Class';
    if (age >= 17 && age <= 22 && overall >= 72 && potential >= 85) return 'Wonderkid';
    if (age >= 15 && age <= 18 && potential >= 80) return 'Talent';
    return 'Standard';
}

export function getScoutGrade(potential) {
    if (potential >= 92) return 'Enormous';
    if (potential >= 86) return 'Formidable';
    if (potential >= 80) return 'Promising';
    if (potential >= 74) return 'Reasonable';
    if (potential >= 68) return 'OK';
    if (potential >= 60) return 'Poor';
    if (potential >= 52) return 'Below Average';
    if (potential >= 45) return 'Miserable';
    return 'Catastrophic';
}

export function initializeDatabase() {
    const db = new DatabaseSync(dbPath);
    const schema = fs.readFileSync(schemaPath, 'utf8');
    db.exec(schema);

    const existingClubs = db.prepare('SELECT COUNT(*) as count FROM clubs').get();
    if (existingClubs.count > 0) {
        return db;
    }

    console.log('Seeding ProManager Web world...');

    const firstNames = ['Lucas', 'Mateo', 'Liam', 'Noah', 'Oliver', 'Elias', 'Leo', 'Julian', 'Gabriel', 'Arthur', 'Hugo', 'Louis', 'Martin', 'Theo', 'Soren', 'Kasper', 'Mikkel', 'Jonas', 'David', 'Daniel'];
    const lastNames = ['Silva', 'Rossi', 'Muller', 'Jensen', 'Nielsen', 'Kovacs', 'Dubois', 'Bernard', 'Costa', 'Alvarez', 'Lindqvist', 'Bakker', 'Novak', 'Vargas', 'Moreau', 'Richter', 'Gomez', 'Hansen', 'Sato', 'Sterling'];

    const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

    function createPlayer(clubId, pos, squadType = 'SENIOR', idx = 0) {
        const isYouth = squadType === 'YOUTH';
        const age = isYouth ? rand(15, 17) : rand(18, 31);
        const base = isYouth ? rand(44, 58) : rand(56, 76);
        const potential = isYouth ? rand(72, 95) : Math.min(97, base + rand(6, 20));

        const stats = {
            passing: Math.min(99, base + (pos === 'MID' ? rand(6, 14) : rand(-4, 6))),
            dribbling: Math.min(99, base + (pos === 'ATT' || pos === 'MID' ? rand(5, 12) : rand(-6, 4))),
            tackling: Math.min(99, base + (pos === 'DEF' || pos === 'GK' ? rand(6, 14) : rand(-10, 3))),
            shooting: Math.min(99, base + (pos === 'ATT' ? rand(6, 15) : rand(-12, 3))),
            stamina: rand(62, 92),
            acceleration: Math.min(99, base + (pos === 'ATT' ? rand(5, 12) : rand(-4, 6))),
            speed: Math.min(99, base + (pos === 'ATT' ? rand(5, 12) : rand(-4, 6))),
            leadership: age >= 26 ? rand(65, 92) : rand(38, 74),
            perseverance: rand(45, 90)
        };

        const overall_rating = computeOverall({ primary_position: pos, ...stats });
        const distinction = computeDistinction(age, overall_rating, potential);
        const market_value = overall_rating * 15000 + Math.max(0, potential - overall_rating) * 20000;
        const wage = Math.round(market_value * 0.012);
        const positions = ['GK', 'DEF', 'MID', 'ATT'];
        const secondary_position = Math.random() > 0.45 ? pick(positions.filter(x => x !== pos)) : null;

        // Seed realistic Morning Pulse alerts on user club
        let contract_days = rand(9, 21);
        let energy = rand(72, 100);
        let mood = rand(75, 98);
        let injured_days = 0;

        if (clubId === 1 && !isYouth) {
            if (idx === 2 || idx === 7) contract_days = 2; // Critical < 48h alert
            if (idx === 5) energy = 36;                    // Low energy < 40%
            if (idx === 9) mood = 44;                      // Low mood < 50%
            if (idx === 13) injured_days = 3;              // Injured player for Physio Lab
        }

        return {
            club_id: clubId,
            squad_type: squadType,
            lineup_order: idx + 1,
            first_name: pick(firstNames),
            last_name: pick(lastNames),
            age,
            primary_position: pos,
            secondary_position,
            ...stats,
            overall_rating,
            potential,
            scouted_potential: getScoutGrade(potential),
            energy,
            mood,
            contract_days,
            market_value,
            wage,
            distinction,
            injured_days
        };
    }

    const insertUser = db.prepare('INSERT INTO users (username, email, password_hash, user_tier, tickets) VALUES (?, ?, ?, ?, ?)');
    const insertClub = db.prepare(`
        INSERT INTO clubs (user_id, name, badge_color, stadium_name, credits, stadium_capacity, stadium_condition, ticket_price)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertStaff = db.prepare(`
        INSERT INTO staff (club_id, role, name, youth_rating, outfield_rating, keeper_rating, potential_assessment, ability_assessment, motivation, discipline, weekly_wage)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSponsor = db.prepare(`
        INSERT INTO sponsorships (club_id, sponsor_name, base_weekly_income, bonus_target_wins, bonus_amount, penalty_amount)
        VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertPlayer = db.prepare(`
        INSERT INTO players (
            club_id, squad_type, lineup_order, first_name, last_name, age, primary_position, secondary_position,
            passing, dribbling, tackling, shooting, stamina, acceleration, speed, leadership, perseverance,
            overall_rating, potential, scouted_potential, energy, mood, contract_days, market_value, wage, distinction, injured_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const clubsData = [
        { user: 'Manager', tier: 'pro', name: 'Atletico Nova FC', color: '#10b981', stadium: 'Nova Arena', cond: 79 },
        { user: 'AI_1', tier: 'free', name: 'Nordic United', color: '#3b82f6', stadium: 'Fjord Park', cond: 94 },
        { user: 'AI_2', tier: 'free', name: 'Real Valkyrie', color: '#ef4444', stadium: 'Valkyrie Dome', cond: 91 },
        { user: 'AI_3', tier: 'free', name: 'Olympique Solaris', color: '#f59e0b', stadium: 'Solaris Ground', cond: 88 }
    ];

    // Starting XI order matches 4-4-2 slots first (1 GK, 4 DEF, 4 MID, 2 ATT), followed by reserves
    const seniorTemplate = ['GK', 'DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'MID', 'ATT', 'ATT', 'GK', 'DEF', 'MID', 'ATT'];
    const youthTemplate = ['GK', 'DEF', 'MID', 'ATT'];

    db.exec('BEGIN');
    try {
        clubsData.forEach((c, cIdx) => {
            const uRes = insertUser.run(c.user, `${c.user.toLowerCase()}@promanager.local`, 'hashed_secret', c.tier, 15);
            const cRes = insertClub.run(Number(uRes.lastInsertRowid), c.name, c.color, c.stadium, 2500000, 1000, c.cond, 5);
            const clubId = Number(cRes.lastInsertRowid);

            insertStaff.run(clubId, 'TRAINER', 'Coach Henrik Lind', 15, 16, 14, 10, 10, 10, 10, 8500);
            insertStaff.run(clubId, 'SCOUT', 'Scout Marco Rossi', 10, 10, 10, 16, 15, 15, 14, 7000);
            insertSponsor.run(clubId, 'Vifa Global Partners', 90000, 3, 160000, 45000);

            let captainId = null;
            let maxLeadership = -1;

            seniorTemplate.forEach((pos, pIdx) => {
                const p = createPlayer(cIdx + 1, pos, 'SENIOR', pIdx);
                const pRes = insertPlayer.run(
                    clubId, p.squad_type, p.lineup_order, p.first_name, p.last_name, p.age, p.primary_position, p.secondary_position,
                    p.passing, p.dribbling, p.tackling, p.shooting, p.stamina, p.acceleration, p.speed, p.leadership, p.perseverance,
                    p.overall_rating, p.potential, p.scouted_potential, p.energy, p.mood, p.contract_days, p.market_value, p.wage, p.distinction, p.injured_days
                );
                if (pIdx < 11 && p.leadership > maxLeadership) {
                    maxLeadership = p.leadership;
                    captainId = Number(pRes.lastInsertRowid);
                }
            });

            if (captainId) {
                db.prepare('UPDATE clubs SET captain_id = ? WHERE id = ?').run(captainId, clubId);
            }

            youthTemplate.forEach((pos, yIdx) => {
                const p = createPlayer(cIdx + 1, pos, 'YOUTH', yIdx);
                insertPlayer.run(
                    clubId, p.squad_type, p.lineup_order, p.first_name, p.last_name, p.age, p.primary_position, p.secondary_position,
                    p.passing, p.dribbling, p.tackling, p.shooting, p.stamina, p.acceleration, p.speed, p.leadership, p.perseverance,
                    p.overall_rating, p.potential, p.scouted_potential, p.energy, p.mood, p.contract_days, p.market_value, p.wage, p.distinction, 0
                );
            });
        });

        const marketPlayers = db.prepare("SELECT id, club_id, market_value FROM players WHERE club_id > 1 AND squad_type = 'SENIOR' LIMIT 5").all();
        const insertTransfer = db.prepare(`
            INSERT INTO transfers (player_id, seller_club_id, list_price, current_bid, auction_started, status)
            VALUES (?, ?, ?, ?, 0, 'ACTIVE')
        `);
        marketPlayers.forEach(p => {
            const price = Math.round(p.market_value * 0.85);
            insertTransfer.run(p.id, p.club_id, price, price);
        });

        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        throw err;
    }

    console.log('Database initialized and seeded successfully.');
    return db;
}
