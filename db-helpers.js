import { AsyncLocalStorage } from 'node:async_hooks';
import db from './db.js';

const current = new AsyncLocalStorage();
let queue = Promise.resolve();

async function execute(sql, args = []) {
  return (current.getStore() || db).execute({ sql, args });
}

// Alle get/all/run inde i fn kører i samme transaktion. Én skrivetransaktion ad gangen.
export function transaction(fn) {
  if (current.getStore()) return fn();
  const job = queue.then(async () => {
    const t = await db.transaction('write');
    try {
      const result = await current.run(t, fn);
      await t.commit();
      return result;
    } finally {
      t.close();
    }
  });
  queue = job.catch(() => {});
  return job;
}

export async function get(sql, args) { return (await execute(sql, args)).rows[0] || null; }
export async function all(sql, args) { return (await execute(sql, args)).rows; }
export async function run(sql, args) {
  const r = await execute(sql, args);
  return { changes: r.rowsAffected, lastInsertRowid: r.lastInsertRowid };
}
export async function exec(sql) { await execute(sql); }
export { db };
