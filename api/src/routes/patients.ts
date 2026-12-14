import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ah, ApiError, ok, page, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { assertPatientAccess, audit } from '../lib/access.js';

export const patients = Router();
const STAFF = ['receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'] as const;

// Demographic directory (no clinical data). Doctors/nurses only see patients they care for.
patients.get('/', requireRole(...STAFF), ah(async (req, res) => {
  const u = req.user!; const { limit, offset } = page(req.query);
  const search = typeof req.query.q === 'string' ? `%${req.query.q.slice(0, 50)}%` : '%';
  const scoped = ['doctor', 'nurse'].includes(u.role);
  const r = await q(`SELECT p.id, p.mrn, p.full_name, p.dob, p.sex, count(*) OVER() AS total FROM patients p
     WHERE p.tenant_id=$1 AND p.deleted_at IS NULL AND p.full_name ILIKE $2
     ${scoped ? `AND (EXISTS (SELECT 1 FROM care_team c WHERE c.patient_id=p.id AND c.user_id=$5) OR EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id=p.id AND a.doctor_id=$5))` : ''}
     ORDER BY p.full_name LIMIT $3 OFFSET $4`, scoped ? [u.tenantId, search, limit, offset, u.id] : [u.tenantId, search, limit, offset]);
  await audit(req, { action: 'list:patients', resourceType: 'patient', decision: 'allow', reason: `count=${r.rowCount}` });
  ok(res, r.rows.map(({ total, ...p }) => p), 200, { limit, offset, total: Number(r.rows[0]?.total ?? 0) });
}));

const PatientIn = z.object({ fullName: z.string().trim().min(2).max(120), dob: z.string().date(), sex: z.enum(['female', 'male', 'other', 'unknown']), phone: z.string().max(30).optional(), email: z.string().email().optional() });
patients.post('/', requireRole('receptionist', 'admin'), ah(async (req, res) => {
  const b = parse(PatientIn, req.body);
  if (new Date(b.dob) > new Date()) throw new ApiError(400, 'VALIDATION_ERROR', 'Date of birth cannot be in the future');
  const mrn = 'MRN-' + Date.now().toString(36).toUpperCase() + Math.floor(Math.random() * 1e3);
  const r = await q(`INSERT INTO patients (tenant_id, mrn, full_name, dob, sex, phone, email) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, mrn, full_name, dob, sex`,
    [req.user!.tenantId, mrn, b.fullName, b.dob, b.sex, b.phone ?? null, b.email ?? null]);
  await audit(req, { action: 'create:patient', resourceType: 'patient', resourceId: r.rows[0].id, patientId: r.rows[0].id, decision: 'allow' });
  ok(res, r.rows[0], 201);
}));

patients.get('/:id', ah(async (req, res) => {
  await assertPatientAccess(req, req.params.id, 'demographics');
  const r = await q(`SELECT id, mrn, full_name, dob, sex, phone, email FROM patients WHERE id=$1`, [req.params.id]);
  ok(res, r.rows[0]);
}));

// Clinical record: relationship + consent + audit enforced in assertPatientAccess
patients.get('/:id/record', ah(async (req, res) => {
  const id = req.params.id;
  await assertPatientAccess(req, id, 'clinical');
  const [enc, dx, rx, labs] = await Promise.all([
    q(`SELECT id, status, started_at, ended_at, notes, doctor_id FROM encounters WHERE patient_id=$1 ORDER BY created_at DESC`, [id]),
    q(`SELECT id, encounter_id, code, description, created_at FROM diagnoses WHERE patient_id=$1 ORDER BY created_at DESC`, [id]),
    q(`SELECT id, encounter_id, drug, dose, frequency, duration_days, status FROM prescriptions WHERE patient_id=$1 ORDER BY created_at DESC`, [id]),
    q(`SELECT o.id, o.test_code, o.status, o.ordered_at, r.value, r.unit, r.ref_low, r.ref_high, r.flag FROM lab_orders o LEFT JOIN lab_results r ON r.lab_order_id=o.id WHERE o.patient_id=$1 ORDER BY o.ordered_at DESC`, [id]),
  ]);
  ok(res, { encounters: enc.rows, diagnoses: dx.rows, prescriptions: rx.rows, labs: labs.rows });
}));

// Consent: patient manages own; receptionist/admin record on behalf. History preserved (append-only rows).
patients.get('/:id/consents', ah(async (req, res) => {
  await assertPatientAccess(req, req.params.id, 'consent');
  const r = await q(`SELECT DISTINCT ON (scope) scope, status, created_at FROM consents WHERE patient_id=$1 ORDER BY scope, created_at DESC`, [req.params.id]);
  ok(res, r.rows);
}));
patients.post('/:id/consents', ah(async (req, res) => {
  const b = parse(z.object({ scope: z.enum(['treatment', 'data_sharing', 'ai_processing', 'notifications']), status: z.enum(['granted', 'revoked']) }), req.body);
  await assertPatientAccess(req, req.params.id, 'consent', `write:consent:${b.scope}:${b.status}`);
  const r = await q(`INSERT INTO consents (patient_id, scope, status, recorded_by) VALUES ($1,$2,$3,$4) RETURNING scope, status, created_at`, [req.params.id, b.scope, b.status, req.user!.id]);
  // Revoking AI consent also revokes patient documents from retrieval
  if (b.scope === 'ai_processing' && b.status === 'revoked') await q(`UPDATE documents SET status='revoked', updated_at=now() WHERE patient_id=$1 AND status='active'`, [req.params.id]);
  ok(res, r.rows[0], 201);
}));
