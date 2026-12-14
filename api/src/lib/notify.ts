// Notification outbox (email/SMS SANDBOX = Mock). Rows are the source of truth; delivery is retry-safe + idempotent.
import { q } from '../db.js';
import { config } from '../config.js';
import { log } from './log.js';
import { inc } from './metrics.js';

let queue: any = null;
async function getQueue() {
  if (!process.env.REDIS_URL || process.env.NODE_ENV === 'test') return null;
  if (!queue) { const { Queue } = await import('bullmq'); queue = new Queue('notifications', { connection: { url: process.env.REDIS_URL } }); }
  return queue;
}
export async function enqueue(n: { channel: 'email' | 'sms'; to: string; template: string; payload?: object; key: string }) {
  const r = await q(`INSERT INTO notifications (channel, to_addr, template, payload, idempotency_key) VALUES ($1,$2,$3,$4,$5)
                     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`, [n.channel, n.to, n.template, n.payload ?? {}, n.key]);
  const id = r.rows[0]?.id; if (!id) return null; // duplicate event -> no second message
  const qu = await getQueue().catch(() => null);
  if (qu) await qu.add('send', { id }, { jobId: id, attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete: 1000 });
  return id;
}
/** Sandbox "provider": never sends real messages. Addresses containing "fail" simulate provider errors. */
export async function deliver(id: string) {
  const n = (await q(`UPDATE notifications SET attempts=attempts+1 WHERE id=$1 AND status='queued' RETURNING *`, [id])).rows[0];
  if (!n) return 'skipped';
  if (/fail/.test(n.to_addr)) { await q(`UPDATE notifications SET last_error='sandbox provider rejected' WHERE id=$1`, [id]); if (n.attempts >= 3) { await q(`UPDATE notifications SET status='failed' WHERE id=$1`, [id]); await q(`INSERT INTO failed_jobs(queue,job_id,payload,error) VALUES ('notifications',$1,$2,'sandbox provider rejected')`, [id, { template: n.template }]); inc('notifications_failed_total'); } throw new Error('sandbox provider rejected'); }
  await q(`UPDATE notifications SET status='sent', sent_at=now() WHERE id=$1`, [id]);
  inc('notifications_sent_total'); log.info({ notification: id, channel: n.channel, template: n.template }, 'sandbox notification sent');
  return 'sent';
}
/** Fallback when Redis is absent (Render free): poll the outbox in-process. */
export function startInlineDispatcher() {
  if (process.env.REDIS_URL || process.env.NODE_ENV === 'test') return;
  setInterval(async () => {
    const rows = (await q(`SELECT id FROM notifications WHERE status='queued' AND attempts < 3 ORDER BY created_at LIMIT 20`).catch(() => ({ rows: [] as any[] }))).rows;
    for (const r of rows) await deliver(r.id).catch(() => {});
  }, 5000).unref();
  void config;
}
