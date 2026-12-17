// Spiller en hel sæson mod en midlertidig lokal database (rører ikke Turso)
import assert from 'node:assert';
import fs from 'node:fs';
fs.rmSync('test.db', { force: true });
process.env.TURSO_DATABASE_URL = 'file:test.db';
process.env.TURSO_AUTH_TOKEN = 'test';
const { initializeDatabase } = await import('./database/init.js');
const { migrateWorld, claimSeniorSlot } = await import('./engine/season.js');
const { playMatchday } = await import('./engine/matchday.js');
const { all, run, get } = await import('./db-helpers.js');

const db = await initializeDatabase();
await migrateWorld(db);
await run("INSERT INTO users(id,username,email,password_hash) VALUES(1,'test','t@t','x')");
await claimSeniorSlot(db, 1, { name: 'Testklub' });
for (let day = 0; day < 18; day++) await playMatchday();

const den = await get("SELECT * FROM leagues WHERE country_code='DEN'");
assert.equal(den.current_season, 2);
const sizes = await all("SELECT COUNT(*) n FROM teams WHERE kind='SENIOR' GROUP BY pool_id");
assert(sizes.every(r => r.n === 10), 'alle rækker skal have 10 hold');
const next = await get('SELECT COUNT(*) n FROM fixtures WHERE league_id=? AND season_no=2', [den.id]);
assert.equal(next.n, 180);
console.log('OK: en hel sæson spillet, op/nedrykning og nyt kampprogram virker');