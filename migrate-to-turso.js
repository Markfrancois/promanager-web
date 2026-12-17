import 'dotenv/config';
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import fs from 'fs';

const localDb = new DatabaseSync('./database/promanager.db');

const turso = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN
});

console.log('Starter overførsel...');

// Hent alle tabeller
const tables = localDb.prepare(`
  SELECT name FROM sqlite_master 
  WHERE type='table' AND name NOT LIKE 'sqlite_%'
`).all();

for (const { name } of tables) {
  console.log(`Overfører tabel: ${name}`);

  // Hent CREATE TABLE statement
  const createSql = localDb.prepare(`
    SELECT sql FROM sqlite_master WHERE type='table' AND name = ?
  `).get(name).sql;

  // Opret tabellen i Turso (ignorer hvis den allerede findes)
  try {
    await turso.execute(createSql);
  } catch (err) {
    if (!err.message.includes('already exists')) {
      console.error(`Fejl ved oprettelse af ${name}:`, err.message);
    }
  }

  // Hent alle rækker
  const rows = localDb.prepare(`SELECT * FROM "${name}"`).all();

  if (rows.length === 0) {
    console.log(`  → Ingen data i ${name}`);
    continue;
  }

  // Byg INSERT statements
  const columns = Object.keys(rows[0]);
  const placeholders = columns.map(() => '?').join(', ');
  const insertSql = `INSERT INTO "${name}" (${columns.map(c => `"${c}"`).join(', ')}) VALUES (${placeholders})`;

  // Indsæt i batches
  for (const row of rows) {
    const values = columns.map(c => row[c]);
    try {
      await turso.execute({ sql: insertSql, args: values });
    } catch (err) {
      console.error(`  Fejl i ${name}:`, err.message);
    }
  }

  console.log(`  → ${rows.length} rækker overført`);
}

console.log('\nFærdig! Alle data er overført til Turso.');
localDb.close();