import fs from 'node:fs';

const filePath = 'server.js';
let src = fs.readFileSync(filePath, 'utf8');

if (!src.includes("from './lib/ledger.js'")) {
  src = src.replace(
    /^(import [^\n]+;\r?\n)/,
    "$1import { postLedgerEntry } from './lib/ledger.js';\n"
  );
}

const healRegex = /app\.post\('\/api\/players\/:id\/heal'[\s\S]*?\n\}\);\r?\n/;
const newHeal = `app.post('/api/players/:id/heal', async (req, res) => {
    try {
        const session = await resolveSession(req);
        const club = getClubAndUserForSession(session);
        if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });
        if (club.user_tier === 'free') return res.status(403).json({ error: 'Physio Lab recovery acceleration requires PREMIUM or PRO tier.' });
        const player = await get('SELECT * FROM players WHERE id = ? AND club_id = ?', [Number(req.params.id), club.id]);
        if (!player || player.injured_days <= 0) return res.status(400).json({ error: 'Player is not injured.' });
        const cost = Math.round(Math.max(15000, player.injured_days * (35000 - club.physio_level * 3000)));
        if (club.credits < cost) return res.status(400).json({ error: \`Need \${cost.toLocaleString()} Credits for Physio treatment.\` });

        const idempotencyKey = \`heal:\${club.id}:\${player.id}:\${player.injured_days}:\${cost}\`;
        const ledger = await postLedgerEntry({
            clubId: Number(club.id),
            txType: 'PHYSIO_HEAL',
            amount: -cost,
            description: \`Physio treatment for player #\${player.id} (\${player.injured_days}d)\`,
            idempotencyKey,
            relatedType: 'player',
            relatedId: player.id,
        });

        if (!ledger.applied && ledger.duplicate) {
            return res.json({ success: true, cost, duplicate: true, credits: ledger.credits });
        }

        await run('UPDATE players SET injured_days = 0, energy = MIN(100, energy + 15) WHERE id = ? AND club_id = ?', [player.id, club.id]);
        res.json({ success: true, cost, credits: ledger.credits });
    } catch (err) {
        if (err.message?.includes('Utilstrækkelig saldo')) {
            return res.status(400).json({ error: err.message });
        }
        res.status(500).json({ error: err.message });
    }
});\n`;

if (!healRegex.test(src)) {
  throw new Error('Kunne ikke finde POST /api/players/:id/heal i server.js');
}
src = src.replace(healRegex, newHeal);

const infraRegex = /app\.post\('\/api\/infrastructure\/upgrade'[\s\S]*?\n\}\);\r?\n/;
const newInfra = `app.post('/api/infrastructure/upgrade', async (req, res) => {
    try {
        const { type } = req.body;
        const session = await resolveSession(req);
        const club = getClubAndUserForSession(session);
        if (!club) return res.status(404).json({ error: 'Ingen klub fundet.' });

        if (type === 'STADIUM') {
            if (club.user_tier === 'free' && club.stadium_capacity >= 1000) return res.status(403).json({ error: 'Expanding beyond 1,000 capacity requires PREMIUM or PRO tier.' });
            const nextTier = STADIUM_TIERS.find(t => t.tier === club.stadium_tier + 1);
            if (!nextTier) return res.status(400).json({ error: 'Stadium is already at max Tier 6.' });
            if (club.credits < nextTier.cost) return res.status(400).json({ error: \`Need \${nextTier.cost.toLocaleString()} Credits.\` });
            const ledger = await postLedgerEntry({
                clubId: Number(club.id),
                txType: 'INFRA_STADIUM',
                amount: -nextTier.cost,
                description: \`Stadium upgrade to Tier \${nextTier.tier}\`,
                idempotencyKey: \`infra:stadium:\${club.id}:\${nextTier.tier}\`,
                relatedType: 'club',
                relatedId: club.id,
            });
            if (!ledger.applied && ledger.duplicate) return res.json({ success: true, duplicate: true, credits: ledger.credits });
            await run('UPDATE clubs SET stadium_tier = ?, stadium_capacity = ? WHERE id = ?', [nextTier.tier, nextTier.capacity, club.id]);
            return res.json({ success: true, credits: ledger.credits });
        }

        if (type === 'REPAIR_STADIUM') {
            if (club.credits < 40000) return res.status(400).json({ error: 'Need 40,000 Credits to repair stadium.' });
            const ledger = await postLedgerEntry({
                clubId: Number(club.id),
                txType: 'INFRA_REPAIR_STADIUM',
                amount: -40000,
                description: 'Stadium repair to 100% condition',
                idempotencyKey: \`infra:repair:\${club.id}:\${club.stadium_condition}\`,
                relatedType: 'club',
                relatedId: club.id,
            });
            if (!ledger.applied && ledger.duplicate) return res.json({ success: true, duplicate: true, credits: ledger.credits });
            await run('UPDATE clubs SET stadium_condition = 100 WHERE id = ?', [club.id]);
            return res.json({ success: true, credits: ledger.credits });
        }

        if (type === 'TRAINING') {
            if (club.user_tier === 'free' && club.training_level >= 2) return res.status(403).json({ error: 'Requires PREMIUM or PRO tier.' });
            if (club.training_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
            const cost = club.training_level * 250000;
            if (club.credits < cost) return res.status(400).json({ error: \`Need \${cost.toLocaleString()} Credits.\` });
            const nextLevel = club.training_level + 1;
            const ledger = await postLedgerEntry({
                clubId: Number(club.id),
                txType: 'INFRA_TRAINING',
                amount: -cost,
                description: \`Training upgrade to level \${nextLevel}\`,
                idempotencyKey: \`infra:training:\${club.id}:\${nextLevel}\`,
                relatedType: 'club',
                relatedId: club.id,
            });
            if (!ledger.applied && ledger.duplicate) return res.json({ success: true, duplicate: true, credits: ledger.credits });
            await run('UPDATE clubs SET training_level = ? WHERE id = ?', [nextLevel, club.id]);
            return res.json({ success: true, credits: ledger.credits });
        }

        if (type === 'PITCH') {
            if (club.pitch_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
            const cost = club.pitch_level * 180000;
            if (club.credits < cost) return res.status(400).json({ error: \`Need \${cost.toLocaleString()} Credits.\` });
            const nextLevel = club.pitch_level + 1;
            const ledger = await postLedgerEntry({
                clubId: Number(club.id),
                txType: 'INFRA_PITCH',
                amount: -cost,
                description: \`Pitch upgrade to level \${nextLevel}\`,
                idempotencyKey: \`infra:pitch:\${club.id}:\${nextLevel}\`,
                relatedType: 'club',
                relatedId: club.id,
            });
            if (!ledger.applied && ledger.duplicate) return res.json({ success: true, duplicate: true, credits: ledger.credits });
            await run('UPDATE clubs SET pitch_level = ? WHERE id = ?', [nextLevel, club.id]);
            return res.json({ success: true, credits: ledger.credits });
        }

        if (type === 'PHYSIO') {
            if (club.user_tier === 'free') return res.status(403).json({ error: 'Requires PREMIUM or PRO tier.' });
            if (club.physio_level >= 6) return res.status(400).json({ error: 'Max Level 6.' });
            const cost = club.physio_level * 200000;
            if (club.credits < cost) return res.status(400).json({ error: \`Need \${cost.toLocaleString()} Credits.\` });
            const nextLevel = club.physio_level + 1;
            const ledger = await postLedgerEntry({
                clubId: Number(club.id),
                txType: 'INFRA_PHYSIO',
                amount: -cost,
                description: \`Physio upgrade to level \${nextLevel}\`,
                idempotencyKey: \`infra:physio:\${club.id}:\${nextLevel}\`,
                relatedType: 'club',
                relatedId: club.id,
            });
            if (!ledger.applied && ledger.duplicate) return res.json({ success: true, duplicate: true, credits: ledger.credits });
            await run('UPDATE clubs SET physio_level = ? WHERE id = ?', [nextLevel, club.id]);
            return res.json({ success: true, credits: ledger.credits });
        }

        res.status(400).json({ error: 'Invalid upgrade.' });
    } catch (err) {
        if (err.message?.includes('Utilstrækkelig saldo')) {
            return res.status(400).json({ error: err.message });
        }
        res.status(500).json({ error: err.message });
    }
});\n`;

if (!infraRegex.test(src)) {
  throw new Error('Kunne ikke finde POST /api/infrastructure/upgrade i server.js');
}
src = src.replace(infraRegex, newInfra);

fs.writeFileSync(filePath, src, 'utf8');
console.log('Opdaterede server.js');
