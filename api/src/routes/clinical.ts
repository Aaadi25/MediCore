// Encounters, diagnoses, prescriptions and lab workflow with explicit state transitions.
import { Router } from 'express';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { ah, ApiError, ok, page, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { assertPatientAccess, audit } from '../lib/access.js';
import { enqueue } from '../lib/notify.js';
import { reindexPatient } from '../ai/retrieval.js';

export const clinical = Router();
// Lab catalog: canonical units and reference ranges (synthetic)
export const LAB_CATALOG: Record<string, { name: string; unit: string; low: number; high: number }> = {
  CBC: { name: 'Haemoglobin', unit: 'g/dL', low: 12, high: 17 }, LIPID: { name: 'Total cholesterol', unit: 'mg/dL', low: 0, high: 200 },
  HBA1C: { name: 'HbA1c', unit: '%', low: 4, high: 5.7 }, VITD: { name: 'Vitamin D', unit: 'ng/mL', low: 30, high: 100 }, TSH: { name: 'TSH', unit: 'mIU/L', low: 0.4, high: 4 },
};

async function loadEncounter(id: string, tenantId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid id');
  const e = (await q(`SELECT * FROM encounters WHERE id=$1 AND tenant_id=$2`, [id, tenantId])).rows[0];
  if (!e) throw new ApiError(404, 'NOT_FOUND', 'Encounter not found');
  return e;
}
const editable = (e: any, userId: string) => {
  if (e.doctor_id !== userId) throw new ApiError(403, 'ACCESS_DENIED', 'Only the treating doctor can change this encounter');
  if (e.status !== 'in_progress') throw new ApiError(409, 'INVALID_TRANSITION', `Encounter is ${e.status}`);
};

// Start encounter from an appointment (doctor of that appointment). Idempotent: one encounter per appointment.
clinical.post('/encounters', requireRole('doctor'), ah(async (req, res) => {
  const { appointmentId } = parse(z.object({ appointmentId: z.string().uuid() }), req.body);
  const a = (await q(`SELECT * FROM appointments WHERE id=$1 AND tenant_id=$2`, [appointmentId, req.user!.tenantId])).rows[0];
  if (!a) throw new ApiError(404, 'NOT_FOUND', 'Appointment not found');
  if (a.doctor_id !== req.user!.id) throw new ApiError(403, 'ACCESS_DENIED', 'Not your appointment');
  await assertPatientAccess(req, a.patient_id, 'clinical', 'write:encounter');
  const existing = (await q(`SELECT * FROM encounters WHERE appointment_id=$1`, [a.id])).rows[0];
  if (existing) return ok(res, existing, 200);
  if (!['booked', 'checked_in'].includes(a.status)) throw new ApiError(409, 'INVALID_TRANSITION', `Appointment is ${a.status}`);
  const e = await tx(async (c) => {
    await c.query(`UPDATE appointments SET status='checked_in', updated_at=now() WHERE id=$1 AND status='booked'`, [a.id]);
    return (await c.query(`INSERT INTO encounters (tenant_id,patient_id,doctor_id,appointment_id,status,started_at) VALUES ($1,$2,$3,$4,'in_progress',now()) RETURNING *`, [a.tenant_id, a.patient_id, a.doctor_id, a.id])).rows[0];
  });
  ok(res, e, 201);
}));

clinical.get('/encounters/:id', ah(async (req, res) => {
  const e = await loadEncounter(req.params.id, req.user!.tenantId);
  await assertPatientAccess(req, e.patient_id, 'clinical', 'read:encounter');
  const [dx, rx, labs, p] = await Promise.all([
    q(`SELECT * FROM diagnoses WHERE encounter_id=$1 ORDER BY created_at`, [e.id]), q(`SELECT * FROM prescriptions WHERE encounter_id=$1 ORDER BY created_at`, [e.id]),
    q(`SELECT o.*, r.value, r.unit, r.flag FROM lab_orders o LEFT JOIN lab_results r ON r.lab_order_id=o.id WHERE o.encounter_id=$1 ORDER BY ordered_at`, [e.id]),
    q(`SELECT full_name, mrn, dob, sex FROM patients WHERE id=$1`, [e.patient_id])]);
  ok(res, { ...e, patient: p.rows[0], diagnoses: dx.rows, prescriptions: rx.rows, labs: labs.rows });
}));

clinical.patch('/encounters/:id', requireRole('doctor'), ah(async (req, res) => {
  const b = parse(z.object({ notes: z.string().max(5000).optional(), status: z.enum(['finished', 'cancelled']).optional() }), req.body);
  const e = await loadEncounter(req.params.id, req.user!.tenantId); editable(e, req.user!.id);
  await assertPatientAccess(req, e.patient_id, 'clinical', 'write:encounter');
  const r = await tx(async (c) => {
    const u = (await c.query(`UPDATE encounters SET notes=COALESCE($1,notes), status=COALESCE($2,status), ended_at=CASE WHEN $2::text IS NOT NULL THEN now() END WHERE id=$3 AND status='in_progress' RETURNING *`, [b.notes ?? null, b.status ?? null, e.id])).rows[0];
    if (!u) throw new ApiError(409, 'CONCURRENT_UPDATE', 'Encounter changed, reload');
    if (b.status && e.appointment_id) await c.query(`UPDATE appointments SET status=$1, updated_at=now() WHERE id=$2 AND status IN ('booked','checked_in')`, [b.status === 'finished' ? 'completed' : 'cancelled', e.appointment_id]);
    return u;
  });
  if (b.status === 'finished') await reindexPatient(e.patient_id).catch(() => {});
  ok(res, r);
}));

clinical.post('/encounters/:id/diagnoses', requireRole('doctor'), ah(async (req, res) => {
  const b = parse(z.object({ code: z.string().regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, 'Use ICD-10 style code e.g. I10 or E55.9'), description: z.string().trim().min(3).max(300) }), req.body);
  const e = await loadEncounter(req.params.id, req.user!.tenantId); editable(e, req.user!.id);
  await assertPatientAccess(req, e.patient_id, 'clinical', 'write:diagnosis');
  ok(res, (await q(`INSERT INTO diagnoses (encounter_id,patient_id,code,description,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [e.id, e.patient_id, b.code, b.description, req.user!.id])).rows[0], 201);
}));

const Rx = z.object({ drug: z.string().trim().min(2).max(120), dose: z.string().trim().regex(/^\d+(\.\d+)?\s?(mg|mcg|g|ml|IU|tab|cap)s?\b.*$/i, 'Dose must start with an amount and unit, e.g. 500 mg'), frequency: z.enum(['once daily', 'twice daily', 'three times daily', 'at night', 'as needed']), durationDays: z.number().int().min(1).max(365) });
clinical.post('/encounters/:id/prescriptions', requireRole('doctor'), ah(async (req, res) => {
  const b = parse(Rx, req.body);
  const e = await loadEncounter(req.params.id, req.user!.tenantId); editable(e, req.user!.id);
  await assertPatientAccess(req, e.patient_id, 'clinical', 'write:prescription');
  const dup = await q(`SELECT 1 FROM prescriptions WHERE patient_id=$1 AND lower(drug)=lower($2) AND status='active'`, [e.patient_id, b.drug]);
  if (dup.rowCount) throw new ApiError(409, 'DUPLICATE_ACTIVE_PRESCRIPTION', 'Patient already has an active prescription for this drug');
  ok(res, (await q(`INSERT INTO prescriptions (encounter_id,patient_id,prescriber_id,drug,dose,frequency,duration_days) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [e.id, e.patient_id, req.user!.id, b.drug, b.dose, b.frequency, b.durationDays])).rows[0], 201);
}));
const RX_NEXT: Record<string, Record<string, string[]>> = { active: { dispensed: ['nurse'], cancelled: ['doctor'] }, draft: { active: ['doctor'], cancelled: ['doctor'] } };
clinical.post('/prescriptions/:id/status', requireRole('doctor', 'nurse'), ah(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['dispensed', 'cancelled', 'active']) }), req.body);
  const p = (await q(`SELECT rx.* FROM prescriptions rx JOIN patients pt ON pt.id=rx.patient_id WHERE rx.id=$1 AND pt.tenant_id=$2`, [req.params.id, req.user!.tenantId])).rows[0];
  if (!p) throw new ApiError(404, 'NOT_FOUND', 'Prescription not found');
  await assertPatientAccess(req, p.patient_id, 'clinical', `update:prescription:${status}`);
  if (!RX_NEXT[p.status]?.[status]?.includes(req.user!.role)) throw new ApiError(409, 'INVALID_TRANSITION', `Cannot move prescription from ${p.status} to ${status} as ${req.user!.role}`);
  ok(res, (await q(`UPDATE prescriptions SET status=$1 WHERE id=$2 AND status=$3 RETURNING *`, [status, p.id, p.status])).rows[0]);
}));

clinical.post('/encounters/:id/lab-orders', requireRole('doctor'), ah(async (req, res) => {
  const { testCode } = parse(z.object({ testCode: z.enum(Object.keys(LAB_CATALOG) as [string, ...string[]]) }), req.body);
  const e = await loadEncounter(req.params.id, req.user!.tenantId); editable(e, req.user!.id);
  await assertPatientAccess(req, e.patient_id, 'clinical', 'write:lab_order');
  ok(res, (await q(`INSERT INTO lab_orders (encounter_id,patient_id,ordered_by,test_code) VALUES ($1,$2,$3,$4) RETURNING *`, [e.id, e.patient_id, req.user!.id, testCode])).rows[0], 201);
}));

// Lab work queue (lab_tech): demographics + order only
clinical.get('/lab/orders', requireRole('lab_tech', 'admin'), ah(async (req, res) => {
  const { limit, offset } = page(req.query);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const r = await q(`SELECT o.id, o.test_code, o.status, o.ordered_at, o.collected_at, o.resulted_at, p.full_name AS patient_name, p.mrn, r.value, r.unit, r.flag
     FROM lab_orders o JOIN patients p ON p.id=o.patient_id LEFT JOIN lab_results r ON r.lab_order_id=o.id
     WHERE p.tenant_id=$1 AND ($2::text IS NULL OR o.status=$2) ORDER BY o.ordered_at DESC LIMIT $3 OFFSET $4`, [req.user!.tenantId, status, limit, offset]);
  await audit(req, { action: 'list:lab_orders', resourceType: 'lab_order', decision: 'allow', reason: `count=${r.rowCount}` });
  ok(res, r.rows.map((o) => ({ ...o, catalog: LAB_CATALOG[o.test_code] })), 200, { limit, offset });
}));
const LAB_NEXT: Record<string, string> = { ordered: 'collected', collected: 'resulted' };
async function loadOrder(req: any) {
  const o = (await q(`SELECT o.*, p.mrn, p.email, p.tenant_id FROM lab_orders o JOIN patients p ON p.id=o.patient_id WHERE o.id=$1`, [req.params.id])).rows[0];
  if (!o || o.tenant_id !== req.user.tenantId) throw new ApiError(404, 'NOT_FOUND', 'Lab order not found');
  await assertPatientAccess(req, o.patient_id, 'lab', `update:lab_order`);
  return o;
}
clinical.post('/lab/orders/:id/collect', requireRole('lab_tech'), ah(async (req, res) => {
  const o = await loadOrder(req);
  if (LAB_NEXT[o.status] !== 'collected') throw new ApiError(409, 'INVALID_TRANSITION', `Order is ${o.status}`);
  ok(res, (await q(`UPDATE lab_orders SET status='collected', collected_at=now() WHERE id=$1 AND status='ordered' RETURNING *`, [o.id])).rows[0]);
}));
clinical.post('/lab/orders/:id/result', requireRole('lab_tech'), ah(async (req, res) => {
  const b = parse(z.object({ value: z.number().finite(), unit: z.string().min(1).max(20), patientMrn: z.string().min(3).max(40) }), req.body);
  const o = await loadOrder(req);
  // Guard against wrong-patient association (incident scenario): the specimen's MRN must match the order.
  if (b.patientMrn !== o.mrn) { await audit(req, { action: 'result:lab_order', resourceType: 'lab_order', resourceId: o.id, patientId: o.patient_id, decision: 'deny', reason: 'mrn_mismatch' }); throw new ApiError(409, 'PATIENT_MISMATCH', 'Specimen MRN does not match the order patient'); }
  const cat = LAB_CATALOG[o.test_code];
  if (b.unit !== cat.unit) throw new ApiError(400, 'UNIT_MISMATCH', `Expected unit ${cat.unit} for ${o.test_code}`);
  if (o.status !== 'collected') throw new ApiError(409, 'INVALID_TRANSITION', `Order is ${o.status}; collect specimen first`);
  const flag = b.value < cat.low ? 'low' : b.value > cat.high ? 'high' : 'normal';
  const r = await tx(async (c) => {
    const u = await c.query(`UPDATE lab_orders SET status='resulted', resulted_at=now() WHERE id=$1 AND status='collected'`, [o.id]);
    if (!u.rowCount) throw new ApiError(409, 'CONCURRENT_UPDATE', 'Order changed, reload');
    return (await c.query(`INSERT INTO lab_results (lab_order_id,patient_id,value,unit,ref_low,ref_high,flag,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [o.id, o.patient_id, b.value, b.unit, cat.low, cat.high, flag, req.user!.id])).rows[0];
  });
  if (o.email) await enqueue({ channel: 'email', to: o.email, template: 'lab_result_ready', payload: { test: o.test_code }, key: `lab-ready:${o.id}` });
  await reindexPatient(o.patient_id).catch(() => {});
  ok(res, r, 201);
}));
