import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const dir = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../migrations'), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations')].find(fs.existsSync)!;
export async function migrate() {
  const c = await pool.connect();
  try {
    await c.query(`SELECT pg_advisory_lock(424242)`); // one migrator at a time
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await c.query(`SELECT name FROM schema_migrations`)).rows.map((r) => r.name));
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      await c.query('BEGIN');
      try { await c.query(fs.readFileSync(path.join(dir, f), 'utf8')); await c.query(`INSERT INTO schema_migrations(name) VALUES ($1)`, [f]); await c.query('COMMIT'); console.log('applied', f); }
      catch (e) { await c.query('ROLLBACK'); throw e; }
    }
  } finally { await c.query(`SELECT pg_advisory_unlock(424242)`).catch(() => {}); c.release(); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) migrate().then(() => pool.end()).catch((e) => { console.error('migration failed:', e.message); process.exit(1); });
