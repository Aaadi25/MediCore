import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { log } from './lib/log.js';
import { startInlineDispatcher } from './lib/notify.js';
startInlineDispatcher();

const server = createApp().listen(config.port, () => log.info({ port: config.port }, 'medicore-api listening'));
const shutdown = (sig: string) => {
  log.info({ sig }, 'graceful shutdown');
  server.close(async () => { await pool.end().catch(() => {}); process.exit(0); });
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
