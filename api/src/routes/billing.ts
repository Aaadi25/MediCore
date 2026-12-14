import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { ah, ApiError, ok, page, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { assertPatientAccess, audit } from '../lib/access.js';

export const billing = Router();
const needKey = (req: any) => { const k = req.header('Idempotency-Key'); if (!k || k.length < 8 || k.length > 100) throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header (8-100 chars) is required for billing writes'); return k as string; };

billing.get('/invoices', requireRole('billing', 'patient', 'admin'), ah(async (req, res) => {
  const u = req.user!; const { limit, offset } = page(req.query);
  const own = u.role === 'patient' ? (await q(`SELECT id FROM patients WHERE user_id=$1`, [u.id])).rows[0]?.id ?? null : null;
  const r = await q(`SELECT i.id, i.amount_cents, i.status, i.created_at, p.full_name AS patient_name, p.mrn, i.patient_id,
      COALESCE((SELECT sum(amount_cents) FROM payments WHERE invoice_id=i.id),0)::int AS paid_cents
     FROM invoices i JOIN patients p ON p.id=i.patient_id WHERE i.tenant_id=$1 AND ($2::uuid IS NULL OR i.patient_id=$2) ${u.role === 'patient' ? 'AND i.patient_id=$2' : ''}
     ORDER BY i.created_at DESC LIMIT $3 OFFSET $4`, [u.tenantId, own, limit, offset]);
  await audit(req, { action: 'list:invoices', resourceType: 'invoice', patientId: own, decision: 'allow', reason: `count=${r.rowCount}` });
  ok(res, r.rows, 200, { limit, offset });
}));

billing.post('/invoices', requireRole('billing'), ah(async (req, res) => {
  const key = needKey(req);
  const b = parse(z.object({ patientId: z.string().uuid(), encounterId: z.string().uuid().optional(), amountCents: z.number().int().min(1).max(100_000_000) }), req.body);
  const ex = (await q(`SELECT * FROM invoices WHERE idempotency_key=$1`, [key])).rows[0];
  if (ex) return ok(res, ex, 200);
  await assertPatientAccess(req, b.patientId, 'billing', 'write:invoice');
  const r = await q(`INSERT INTO invoices (tenant_id,patient_id,encounter_id,amount_cents,idempotency_key) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`, [req.user!.tenantId, b.patientId, b.encounterId ?? null, b.amountCents, key]);
  ok(res, r.rows[0] ?? (await q(`SELECT * FROM invoices WHERE idempotency_key=$1`, [key])).rows[0], r.rowCount ? 201 : 200);
}));

// Sandbox payment (Mock gateway). Row lock + idempotency key => retries never double-charge.
billing.post('/invoices/:id/pay', requireRole('billing', 'patient'), ah(async (req, res) => {
  const key = needKey(req);
  const { amountCents } = parse(z.object({ amountCents: z.number().int().min(1) }), req.body);
  const prior = (await q(`SELECT * FROM payments WHERE idempotency_key=$1`, [key])).rows[0];
  if (prior) return ok(res, { payment: prior, replay: true }, 200);
  const inv0 = (await q(`SELECT * FROM invoices WHERE id=$1 AND tenant_id=$2`, [req.params.id, req.user!.tenantId])).rows[0];
  if (!inv0) throw new ApiError(404, 'NOT_FOUND', 'Invoice not found');
  await assertPatientAccess(req, inv0.patient_id, 'billing', 'write:payment');
  const out = await tx(async (c) => {
    const inv = (await c.query(`SELECT * FROM invoices WHERE id=$1 FOR UPDATE`, [inv0.id])).rows[0];
    if (inv.status !== 'issued') throw new ApiError(409, 'INVALID_TRANSITION', `Invoice is ${inv.status}`);
    const paid = (await c.query(`SELECT COALESCE(sum(amount_cents),0)::int AS s FROM payments WHERE invoice_id=$1`, [inv.id])).rows[0].s;
    if (paid + amountCents > inv.amount_cents) throw new ApiError(422, 'OVERPAYMENT', `Outstanding balance is ${inv.amount_cents - paid}`);
    const p = (await c.query(`INSERT INTO payments (invoice_id,amount_cents,idempotency_key) VALUES ($1,$2,$3) RETURNING *`, [inv.id, amountCents, key])).rows[0];
    if (paid + amountCents === inv.amount_cents) await c.query(`UPDATE invoices SET status='paid' WHERE id=$1`, [inv.id]);
    return { payment: p, balance: inv.amount_cents - paid - amountCents };
  });
  ok(res, out, 201);
}));
