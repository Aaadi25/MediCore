import { Router } from 'express';
import { q } from '../db.js';
import { ah, ok, page } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';

export const admin = Router();
admin.get('/audit', requireRole('admin'), ah(async (req, res) => {
  const { limit, offset } = page(req.query);
  const p: unknown[] = [req.user!.tenantId]; let extra = '';
  if (typeof req.query.patientId === 'string' && /^[0-9a-f-]{36}$/i.test(req.query.patientId)) { p.push(req.query.patientId); extra += ` AND patient_id=$${p.length}`; }
  if (req.query.decision === 'deny' || req.query.decision === 'allow') { p.push(req.query.decision); extra += ` AND decision=$${p.length}`; }
  p.push(limit, offset);
  const r = await q(`SELECT a.id, a.at, a.actor_role, u.full_name AS actor, a.action, a.resource_type, a.resource_id, a.patient_id, a.decision, a.reason, a.request_id
     FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_id WHERE a.tenant_id=$1 ${extra} ORDER BY a.id DESC LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
  ok(res, r.rows, 200, { limit, offset });
}));
admin.get('/stats', requireRole('admin', 'receptionist'), ah(async (req, res) => {
  const t = req.user!.tenantId;
  const r = await q(`SELECT
    (SELECT count(*) FROM patients WHERE tenant_id=$1 AND deleted_at IS NULL)::int AS patients,
    (SELECT count(*) FROM users WHERE tenant_id=$1 AND role<>'patient')::int AS staff,
    (SELECT count(*) FROM appointments WHERE tenant_id=$1 AND starts_at::date = current_date)::int AS today,
    (SELECT count(*) FROM appointments WHERE tenant_id=$1 AND status='booked' AND starts_at > now())::int AS upcoming,
    (SELECT count(*) FROM audit_logs WHERE tenant_id=$1 AND decision='deny' AND at > now() - interval '7 days')::int AS denied_7d`, [t]);
  ok(res, r.rows[0]);
}));
import { z } from 'zod';
import { parse } from '../lib/http.js';
import { flags, setFlags } from '../ai/flags.js';
import { audit } from '../lib/access.js';
import { deliver } from '../lib/notify.js';
// Kill switch / prompt rollback at runtime (incident containment)
admin.get('/flags', requireRole('admin'), (_req, res) => ok(res, flags()));
admin.post('/flags', requireRole('admin'), ah(async (req, res) => {
  const b = parse(z.object({ ai: z.boolean().optional(), agent: z.boolean().optional(), promptVersion: z.enum(['assistant.v1', 'assistant.v2']).optional() }), req.body);
  setFlags(b); await audit(req, { action: 'admin:flags', resourceType: 'flags', decision: 'allow', reason: JSON.stringify(b) }); ok(res, flags());
}));
admin.get('/notifications', requireRole('admin'), ah(async (_req, res) => ok(res, (await q(`SELECT id, channel, template, status, attempts, last_error, created_at, sent_at FROM notifications ORDER BY created_at DESC LIMIT 50`)).rows)));
// Controlled recovery path for failed jobs
admin.post('/notifications/:id/retry', requireRole('admin'), ah(async (req, res) => {
  await q(`UPDATE notifications SET status='queued', attempts=0 WHERE id=$1 AND status='failed'`, [req.params.id]);
  await q(`UPDATE failed_jobs SET recovered_at=now() WHERE job_id=$1 AND recovered_at IS NULL`, [req.params.id]);
  ok(res, { result: await deliver(req.params.id).catch((e) => `failed: ${e.message}`) });
}));
