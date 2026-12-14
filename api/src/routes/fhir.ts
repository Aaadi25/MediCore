// FHIR R4 exchange - LOCAL MOCK (no external FHIR server). Resources are generated from our DB and access-checked.
import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ah, ApiError, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { assertPatientAccess, activeConsent, audit } from '../lib/access.js';

export const fhir = Router();
const bundle = (entries: any[]) => ({ resourceType: 'Bundle', type: 'searchset', total: entries.length, entry: entries.map((resource) => ({ resource })) });
const send = (res: any, body: any, status = 200) => res.status(status).type('application/fhir+json').send(JSON.stringify(body));
const outcome = (code: string, msg: string) => ({ resourceType: 'OperationOutcome', issue: [{ severity: 'error', code, diagnostics: msg }] });

async function guard(req: any, patientId: string, purpose: 'demographics' | 'clinical') {
  await assertPatientAccess(req, patientId, purpose, `fhir:read:${purpose}`);
  if (!['patient'].includes(req.user.role) && !(await activeConsent(patientId, 'data_sharing')) && req.query._external === 'true')
    throw new ApiError(403, 'CONSENT_REQUIRED', 'External sharing requires data_sharing consent');
}
const patientRes = (p: any) => ({ resourceType: 'Patient', id: p.id, identifier: [{ system: 'urn:medicore:mrn', value: p.mrn }], name: [{ text: p.full_name }], gender: p.sex, birthDate: new Date(p.dob).toISOString().slice(0, 10) });

fhir.get('/Patient/:id', ah(async (req, res) => {
  await guard(req, req.params.id, 'demographics');
  send(res, patientRes((await q(`SELECT * FROM patients WHERE id=$1`, [req.params.id])).rows[0]));
}));
fhir.get('/Appointment', ah(async (req, res) => {
  const pid = String(req.query.patient ?? ''); await guard(req, pid, 'demographics');
  const r = await q(`SELECT * FROM appointments WHERE patient_id=$1 ORDER BY starts_at DESC LIMIT 50`, [pid]);
  const map: Record<string, string> = { booked: 'booked', checked_in: 'checked-in', completed: 'fulfilled', cancelled: 'cancelled', no_show: 'noshow' };
  send(res, bundle(r.rows.map((a) => ({ resourceType: 'Appointment', id: a.id, status: map[a.status], start: a.starts_at, end: a.ends_at, participant: [{ actor: { reference: `Patient/${pid}` }, status: 'accepted' }, { actor: { reference: `Practitioner/${a.doctor_id}` }, status: 'accepted' }] }))));
}));
fhir.get('/Encounter', ah(async (req, res) => {
  const pid = String(req.query.patient ?? ''); await guard(req, pid, 'clinical');
  const r = await q(`SELECT * FROM encounters WHERE patient_id=$1 ORDER BY created_at DESC LIMIT 50`, [pid]);
  send(res, bundle(r.rows.map((e) => ({ resourceType: 'Encounter', id: e.id, status: e.status === 'in_progress' ? 'in-progress' : e.status, class: { code: 'AMB' }, subject: { reference: `Patient/${pid}` }, period: { start: e.started_at, end: e.ended_at } }))));
}));
fhir.get('/Observation', ah(async (req, res) => {
  const pid = String(req.query.patient ?? ''); await guard(req, pid, 'clinical');
  const r = await q(`SELECT o.test_code, r.* FROM lab_results r JOIN lab_orders o ON o.id=r.lab_order_id WHERE r.patient_id=$1 ORDER BY r.recorded_at DESC LIMIT 50`, [pid]);
  send(res, bundle(r.rows.map((o) => ({ resourceType: 'Observation', id: o.id, status: 'final', code: { text: o.test_code }, subject: { reference: `Patient/${pid}` }, effectiveDateTime: o.recorded_at,
    valueQuantity: { value: Number(o.value), unit: o.unit }, referenceRange: [{ low: { value: Number(o.ref_low) }, high: { value: Number(o.ref_high) } }], interpretation: [{ text: o.flag }] }))));
}));
// Import a FHIR Patient (receptionist). Validates the resource strictly; duplicate MRN -> 409.
const FhirPatient = z.object({ resourceType: z.literal('Patient'), identifier: z.array(z.object({ system: z.string(), value: z.string().min(3).max(40) })).min(1), name: z.array(z.object({ text: z.string().min(2).max(120) })).min(1), gender: z.enum(['male', 'female', 'other', 'unknown']), birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
fhir.post('/Patient', requireRole('receptionist', 'admin'), ah(async (req, res) => {
  const r = FhirPatient.safeParse(req.body);
  if (!r.success) return send(res, outcome('invalid', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')), 400);
  const p = r.data;
  if (new Date(p.birthDate) > new Date()) return send(res, outcome('invalid', 'birthDate in future'), 400);
  const ins = await q(`INSERT INTO patients (tenant_id,mrn,full_name,dob,sex) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (mrn) DO NOTHING RETURNING *`, [req.user!.tenantId, p.identifier[0].value, p.name[0].text, p.birthDate, p.gender]);
  if (!ins.rowCount) return send(res, outcome('duplicate', 'Patient with this identifier exists'), 409);
  await audit(req, { action: 'fhir:import:patient', resourceType: 'patient', resourceId: ins.rows[0].id, patientId: ins.rows[0].id, decision: 'allow' });
  send(res, patientRes(ins.rows[0]), 201);
}));
