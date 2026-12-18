import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@libsql/client';

const args = process.argv.slice(2);
const targetArg = args.find((a) => a.startsWith('--url='));
const url = targetArg ? targetArg.slice('--url='.length) : process.env.TURSO_DATABASE_URL;
const authToken = targetArg ? undefined : process.env.TURSO_AUTH_TOKEN;

if (!url) {
  console.error('Mangler TURSO_DATABASE_URL eller --url=...');
  process.exit(1);
}

const client = createClient(authToken ? { url, authToken } : { url });

try {
  await client.execute(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const migrationsDir = path.resolve('database/migrations');
  if (!fs.existsSync(migrationsDir)) {
    console.log('Ingen database/migrations mappe fundet.');
    process.exit(0);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of files) {
    const already = await client.execute({
      sql: 'SELECT filename FROM schema_migrations WHERE filename = ?',
      args: [file],
    });
    if (already.rows.length > 0) {
      console.log(`Springer over (allerede kørt): ${file}`);
      continue;
    }

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const statements = sql
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);

    for (const stmt of statements) {
      await client.execute(stmt);
    }

    await client.execute({
      sql: 'INSERT INTO schema_migrations (filename) VALUES (?)',
      args: [file],
    });
    console.log(`Anvendt migration: ${file}`);
  }
} finally {
  client.close();
}
