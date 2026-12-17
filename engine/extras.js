import { get, all, run, exec, transaction } from '../db-helpers.js';

async function ensureTransactionsTable() {
    await exec(`
        CREATE TABLE IF NOT EXISTS transactions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            club_id INTEGER NOT NULL,
            category TEXT NOT NULL,
            amount INTEGER NOT NULL,
            description TEXT,
            created_at TEXT DEFAULT (datetime('now'))
        )
    `);
}

export function addExtraRoutes(app, db, resolveSession) {
    app.get('/api/overview', async (req, res) => {
        try {
            const session = await resolveSession(req);
            const club = session.club;
            if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

            await ensureTransactionsTable();

            const squad = await all('SELECT * FROM players WHERE club_id=?', [club.id]);
            const senior = squad.filter(p => p.squad_type === 'SENIOR');
            const youth = squad.filter(p => p.squad_type === 'YOUTH');
            const avg = arr => arr.length
                ? Math.round(arr.reduce((s, p) => s + Number(p.overall_rating || 50), 0) / arr.length)
                : 0;

            const txns = await all('SELECT * FROM transactions WHERE club_id=? ORDER BY id DESC LIMIT 12', [club.id]);
            const u23 = await get("SELECT t.*, p.name pool_name FROM teams t JOIN pools p ON p.id=t.pool_id WHERE t.club_id=? AND t.kind='U23'", [club.id]);

            res.json({
                club,
                user: session.user ? {
                    username: session.user.username,
                    user_tier: session.user.user_tier,
                    tickets: session.user.tickets
                } : null,
                squadStats: {
                    seniorCount: senior.length,
                    youthCount: youth.length,
                    seniorAvg: avg(senior),
                    youthAvg: avg(youth),
                    injured: squad.filter(p => Number(p.injured_days || 0) > 0).length,
                    expiring: squad.filter(p => Number(p.contract_days || 0) <= 3).length
                },
                u23: u23 ? { enrolled: true, poolName: u23.pool_name } : { enrolled: false },
                transactions: txns
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    app.get('/api/fixtures', async (req, res) => {
        try {
            const session = await resolveSession(req);
            const club = session.club;
            if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

            const comp = req.query.comp === 'U23' ? 'U23' : 'LEAGUE';
            const team = await get('SELECT * FROM teams WHERE club_id=? AND kind=?', [club.id, comp]);
            if (!team) return res.json({ competition: comp, enrolled: comp === 'LEAGUE', fixtures: [] });

            const rows = await all(`
                SELECT f.*,
                       COALESCE(ch.name, th.bot_name) home_name,
                       COALESCE(ca.name, ta.bot_name) away_name
                FROM fixtures f
                JOIN teams th ON th.id = f.home_team_id
                JOIN teams ta ON ta.id = f.away_team_id
                LEFT JOIN clubs ch ON ch.id = th.club_id
                LEFT JOIN clubs ca ON ca.id = ta.club_id
                WHERE f.pool_id=? AND f.season_no=? AND f.competition=?
                ORDER BY f.round, f.id
            `, [team.pool_id, (await get('SELECT current_season s FROM leagues WHERE id=?', [team.league_id])).s, comp]);

            res.json({
                competition: comp,
                enrolled: true,
                myTeamId: team.id,
                fixtures: rows.filter(r => r.status === 'SCHEDULED')
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    app.get('/api/results', async (req, res) => {
        try {
            const session = await resolveSession(req);
            const club = session.club;
            if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

            const comp = req.query.comp === 'U23' ? 'U23' : 'LEAGUE';
            const team = await get('SELECT * FROM teams WHERE club_id=? AND kind=?', [club.id, comp]);
            if (!team) return res.json({ competition: comp, results: [] });

            const rows = await all(`
                SELECT f.*,
                       COALESCE(ch.name, th.bot_name) home_name,
                       COALESCE(ca.name, ta.bot_name) away_name
                FROM fixtures f
                JOIN teams th ON th.id = f.home_team_id
                JOIN teams ta ON ta.id = f.away_team_id
                LEFT JOIN clubs ch ON ch.id = th.club_id
                LEFT JOIN clubs ca ON ca.id = ta.club_id
                WHERE f.pool_id=? AND f.season_no=? AND f.competition=? AND f.status='PLAYED'
                ORDER BY f.round DESC, f.id DESC
            `, [team.pool_id, (await get('SELECT current_season s FROM leagues WHERE id=?', [team.league_id])).s, comp]);

            res.json({ competition: comp, myTeamId: team.id, results: rows });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    app.get('/api/market/search', async (req, res) => {
        try {
            const session = await resolveSession(req);
            const club = session.club;
            if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

            const q = String(req.query.q || '').trim().toLowerCase();
            const pos = String(req.query.pos || '').trim().toUpperCase();
            const minAge = Number(req.query.minAge || 0);
            const maxAge = Number(req.query.maxAge || 99);
            const minSkill = Number(req.query.minSkill || 0);
            const maxPrice = Number(req.query.maxPrice || 999999999);

            const rows = await all(`
                SELECT t.*, p.first_name, p.last_name, p.age, p.primary_position, p.overall_rating,
                       p.passing, p.shooting, p.tackling, p.speed, p.scouted_potential, p.distinction,
                       c.name AS seller_name
                FROM transfers t
                JOIN players p ON t.player_id = p.id
                JOIN clubs c ON t.seller_club_id = c.id
                WHERE t.status = 'ACTIVE'
            `);

            const filtered = rows.filter(r => {
                const fullName = `${r.first_name || ''} ${r.last_name || ''}`.toLowerCase();
                if (q && !fullName.includes(q) && !String(r.seller_name || '').toLowerCase().includes(q)) return false;
                if (pos && pos !== 'ALL' && r.primary_position !== pos) return false;
                if (Number(r.age || 0) < minAge || Number(r.age || 0) > maxAge) return false;
                if (Number(r.overall_rating || 0) < minSkill) return false;
                if (Number(r.current_bid || r.list_price || 0) > maxPrice) return false;
                return true;
            });

            res.json({ listings: filtered });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    app.post('/api/market/sign/:id', async (req, res) => {
        try {
            const session = await resolveSession(req);
            const club = session.club;
            if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

            await ensureTransactionsTable();

            const transferId = Number(req.params.id);
            const listing = await get("SELECT * FROM transfers WHERE id=? AND status='ACTIVE'", [transferId]);
            if (!listing) return res.status(404).json({ error: 'Spilleren er ikke længere til salg.' });
            if (Number(listing.seller_club_id) === Number(club.id)) {
                return res.status(400).json({ error: 'Du kan ikke købe din egen spiller.' });
            }
            if (Number(listing.auction_started || 0) === 1 || listing.highest_bidder_club_id) {
                return res.status(400).json({ error: 'Der er allerede afgivet bud på spilleren – afgiv et bud i auktionen i stedet.' });
            }

            const price = Number(listing.current_bid || listing.list_price || 0);
            const freshClub = await get('SELECT credits, locked_credits FROM clubs WHERE id=?', [club.id]);
            const availableCredits = Number(freshClub?.credits || 0) - Number(freshClub?.locked_credits || 0);
            if (availableCredits < price) {
                return res.status(400).json({ error: 'Ikke nok tilgængelige Credits.' });
            }

            const player = await get('SELECT first_name, last_name FROM players WHERE id=?', [listing.player_id]);
            const playerLabel = player ? `${player.first_name} ${player.last_name}` : `Spiller #${listing.player_id}`;

            await transaction(async () => {
                await run("UPDATE players SET club_id=?, squad_type='SENIOR', lineup_order=99 WHERE id=?", [club.id, listing.player_id]);
                await run('UPDATE clubs SET credits = credits - ? WHERE id=?', [price, club.id]);
                await run('UPDATE clubs SET credits = credits + ? WHERE id=?', [price, listing.seller_club_id]);
                await run("UPDATE transfers SET status='COMPLETED' WHERE id=?", [transferId]);
                await run(
                    "INSERT INTO transactions(club_id, category, amount, description) VALUES(?, 'TRANSFER', ?, ?)",
                    [club.id, -price, `Køb af ${playerLabel}`]
                );
                await run(
                    "INSERT INTO transactions(club_id, category, amount, description) VALUES(?, 'TRANSFER', ?, ?)",
                    [listing.seller_club_id, price, `Salg af ${playerLabel}`]
                );
});

            res.json({ success: true, price });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });
}
