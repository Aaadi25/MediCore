import { migrate } from '../src/migrate.js';
import { pool } from '../src/db.js';
export default async function () { await migrate(); await pool.end(); }
