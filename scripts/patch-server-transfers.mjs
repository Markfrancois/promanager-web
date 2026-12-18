import fs from 'node:fs';

const filePath = 'server.js';
let src = fs.readFileSync(filePath, 'utf8');

const targetRegex =
  /for \(const t of expired\) \{[\s\S]*?await run\("UPDATE transfers SET status = 'COMPLETED' WHERE id = \?", \[t\.id\]\);\s*\}/;

const replacement = `for (const t of expired) {
            const bidAmount = Number(t.current_bid || 0);
            const buyerId = Number(t.highest_bidder_club_id || 0);
            const sellerId = Number(t.seller_club_id || 0);
            if (buyerId > 0 && bidAmount > 0) {
                const player = await get('SELECT first_name, last_name FROM players WHERE id = ?', [t.player_id]);
                const playerLabel = player ? \`\${player.first_name} \${player.last_name}\` : \`Spiller #\${t.player_id}\`;
                await run("UPDATE players SET club_id = ?, squad_type = 'SENIOR', lineup_order = 99 WHERE id = ?", [buyerId, t.player_id]);

                const buyerLedger = await postLedgerEntry({
                    clubId: buyerId,
                    txType: 'TRANSFER_BUY',
                    amount: -bidAmount,
                    description: \`Auktion vundet: \${playerLabel}\`,
                    idempotencyKey: \`transfer:buy:\${t.id}:\${buyerId}\`,
                    relatedType: 'transfer',
                    relatedId: t.id,
                });
                await run('UPDATE clubs SET locked_credits = MAX(0, locked_credits - ?) WHERE id = ?', [bidAmount, buyerId]);

                let sellerLedger = null;
                if (sellerId > 0) {
                    sellerLedger = await postLedgerEntry({
                        clubId: sellerId,
                        txType: 'TRANSFER_SELL',
                        amount: bidAmount,
                        description: \`Auktion solgt: \${playerLabel}\`,
                        idempotencyKey: \`transfer:sell:\${t.id}:\${sellerId}\`,
                        relatedType: 'transfer',
                        relatedId: t.id,
                    });
                }

                if (!buyerLedger?.duplicate) {
                    await run("INSERT INTO transactions(club_id, category, amount, description) VALUES(?, 'TRANSFER', ?, ?)", [buyerId, -bidAmount, \`Auktion vundet: \${playerLabel}\`]);
                }
                if (sellerId > 0 && !sellerLedger?.duplicate) {
                    await run("INSERT INTO transactions(club_id, category, amount, description) VALUES(?, 'TRANSFER', ?, ?)", [sellerId, bidAmount, \`Auktion solgt: \${playerLabel}\`]);
                }
            }
            await run("UPDATE transfers SET status = 'COMPLETED' WHERE id = ?", [t.id]);
        }`;

if (!targetRegex.test(src)) {
  throw new Error('Kunne ikke finde expired-løkken i server.js');
}

src = src.replace(targetRegex, replacement);
fs.writeFileSync(filePath, src, 'utf8');
console.log('Opdaterede transfer-afregning i server.js');
