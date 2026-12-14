import pg from 'pg';
import { config } from './config.js';
const ssl = /sslmode=require/.test(config.databaseUrl) || /render\.com/.test(config.databaseUrl) ? { rejectUnauthorized: false } : undefined;
export const pool = new pg.Pool({ connectionString: config.databaseUrl.replace(/[?&]sslmode=require/, ''), ssl, max: 10, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
export const q = <T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) => pool.query<T>(text, params);
export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
}
