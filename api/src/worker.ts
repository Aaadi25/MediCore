// BullMQ worker (docker compose). Retries with backoff; final failures land in failed_jobs for controlled recovery.
import { Worker } from 'bullmq';
import { deliver } from './lib/notify.js';
import { log } from './lib/log.js';
const w = new Worker('notifications', async (job) => deliver(job.data.id), { connection: { url: process.env.REDIS_URL ?? 'redis://localhost:6379' }, concurrency: 5 });
w.on('failed', (job, err) => log.warn({ job: job?.id, attempts: job?.attemptsMade, err: err.message }, 'notification job failed'));
log.info('notification worker started');
const stop = async () => { await w.close(); process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
