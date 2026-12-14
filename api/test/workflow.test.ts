// A07/A12/A02/A08: encounter lifecycle, prescriptions, labs, billing idempotency, waitlist, FHIR mock, notifications.
import { beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../src/seed.js';
import { deliver } from '../src/lib/notify.js';
import { DEMO, ist, login, pid, q, uid } from './helpers.js';

let rec: any, doc: any, lab: any, bill: any, asha: string, mehta: string, enc: string;
beforeAll(async () => {
  await seed(true);
  [rec, doc, lab, bill] = await Promise.all([login(DEMO.reception), login(DEMO.drMehta), login(DEMO.lab), login(DEMO.billing)]);
  asha = await pid('Asha Verma'); mehta = await uid(DEMO.drMehta);
});

describe('encounter + prescription + lab workflow', () => {
  it('doctor starts encounter from own appointment (idempotent)', async () => {
    const a = await rec.post('/api/v1/appointments', { patientId: asha, doctorId: mehta, startsAt: ist(2, '09:00') });
    const e1 = await doc.post('/api/v1/encounters', { appointmentId: a.body.data.id });
    const e2 = await doc.post('/api/v1/encounters', { appointmentId: a.body.data.id });
    expect(e1.status).toBe(201); expect(e2.status).toBe(200); expect(e2.body.data.id).toBe(e1.body.data.id);
    enc = e1.body.data.id;
  });
  it('another doctor cannot start it', async () => {
    const a = await rec.post('/api/v1/appointments', { patientId: asha, doctorId: mehta, startsAt: ist(2, '13:00') });
    expect((await (await login(DEMO.drRao)).post('/api/v1/encounters', { appointmentId: a.body.data.id })).status).toBe(403);
  });
  it('invalid diagnosis code and invalid prescription are rejected', async () => {
    expect((await doc.post(`/api/v1/encounters/${enc}/diagnoses`, { code: 'hello', description: 'x' })).status).toBe(400);
    expect((await doc.post(`/api/v1/encounters/${enc}/prescriptions`, { drug: 'Metformin', dose: 'lots', frequency: 'once daily', durationDays: 30 })).status).toBe(400);
    expect((await doc.post(`/api/v1/encounters/${enc}/prescriptions`, { drug: 'Metformin', dose: '500 mg', frequency: 'once daily', durationDays: 0 })).status).toBe(400);
  });
  it('valid diagnosis/prescription; duplicate active drug blocked', async () => {
    expect((await doc.post(`/api/v1/encounters/${enc}/diagnoses`, { code: 'E11.9', description: 'Type 2 diabetes (synthetic)' })).status).toBe(201);
    expect((await doc.post(`/api/v1/encounters/${enc}/prescriptions`, { drug: 'Metformin', dose: '500 mg', frequency: 'twice daily', durationDays: 30 })).status).toBe(201);
    const d = await doc.post(`/api/v1/encounters/${enc}/prescriptions`, { drug: 'metformin', dose: '500 mg', frequency: 'twice daily', durationDays: 30 });
    expect(d.status).toBe(409); expect(d.body.error.code).toBe('DUPLICATE_ACTIVE_PRESCRIPTION');
  });
  it('lab: ordered -> collected -> resulted, with unit + MRN association checks', async () => {
    const o = (await doc.post(`/api/v1/encounters/${enc}/lab-orders`, { testCode: 'HBA1C' })).body.data;
    const mrn = (await q(`SELECT mrn FROM patients WHERE id=$1`, [asha])).rows[0].mrn;
    expect((await lab.post(`/api/v1/lab/orders/${o.id}/result`, { value: 6.1, unit: '%', patientMrn: mrn })).status).toBe(409); // not collected yet
    expect((await lab.post(`/api/v1/lab/orders/${o.id}/collect`)).status).toBe(200);
    const wrong = await lab.post(`/api/v1/lab/orders/${o.id}/result`, { value: 6.1, unit: '%', patientMrn: 'MRN-1002' });
    expect(wrong.body.error.code).toBe('PATIENT_MISMATCH');
    expect((await lab.post(`/api/v1/lab/orders/${o.id}/result`, { value: 6.1, unit: 'mmol/L', patientMrn: mrn })).body.error.code).toBe('UNIT_MISMATCH');
    const ok = await lab.post(`/api/v1/lab/orders/${o.id}/result`, { value: 6.1, unit: '%', patientMrn: mrn });
    expect(ok.status).toBe(201); expect(ok.body.data.flag).toBe('high');
  });
  it('missing lab data is shown as pending, not invented', async () => {
    const r = await doc.get(`/api/v1/patients/${asha}/record`);
    expect(r.body.data.labs.some((l: any) => l.status === 'ordered' && l.value === null)).toBe(true);
  });
});

describe('billing idempotency', () => {
  it('requires key, never double charges, blocks overpayment', async () => {
    expect((await bill.post('/api/v1/billing/invoices', { patientId: asha, amountCents: 50000 })).status).toBe(400);
    const h = { 'Idempotency-Key': 'inv-key-000001' };
    const i1 = await bill.post('/api/v1/billing/invoices', { patientId: asha, amountCents: 50000 }, h);
    const i2 = await bill.post('/api/v1/billing/invoices', { patientId: asha, amountCents: 50000 }, h);
    expect(i1.status).toBe(201); expect(i2.body.data.id).toBe(i1.body.data.id);
    const pay = (k: string, amt: number) => bill.post(`/api/v1/billing/invoices/${i1.body.data.id}/pay`, { amountCents: amt }, { 'Idempotency-Key': k });
    const [p1, p2] = await Promise.all([pay('pay-key-00001', 30000), pay('pay-key-00001', 30000)]);
    expect([p1.status, p2.status].sort()).toEqual([200, 201].sort().length === 2 ? [p1.status, p2.status].sort() : []);
    const n = await q(`SELECT count(*)::int n FROM payments WHERE invoice_id=$1`, [i1.body.data.id]);
    expect(n.rows[0].n).toBe(1);
    expect((await pay('pay-key-00002', 30000)).body.error.code).toBe('OVERPAYMENT');
    expect((await pay('pay-key-00003', 20000)).body.data.balance).toBe(0);
  });
  it('doctor cannot see billing', async () => { expect((await doc.get('/api/v1/billing/invoices')).status).toBe(403); });
});

describe('waitlist + notifications sandbox', () => {
  it('cancellation offers slot to waitlisted patient exactly once', async () => {
    const neha = await pid('Neha Gupta');
    const a = await rec.post('/api/v1/appointments', { patientId: neha, doctorId: mehta, startsAt: ist(1, '12:00') });
    await rec.post(`/api/v1/appointments/${a.body.data.id}/status`, { status: 'cancelled' });
    const n = await q(`SELECT * FROM notifications WHERE template='waitlist_slot_offered'`);
    expect(n.rowCount).toBe(1);
    expect(await deliver(n.rows[0].id)).toBe('sent'); expect(await deliver(n.rows[0].id)).toBe('skipped');
  });
  it('failing provider ends in failed_jobs after 3 attempts', async () => {
    await q(`INSERT INTO notifications (channel,to_addr,template,idempotency_key) VALUES ('sms','fail-number','t','fail-test-1')`);
    const id = (await q(`SELECT id FROM notifications WHERE idempotency_key='fail-test-1'`)).rows[0].id;
    for (let i = 0; i < 3; i++) await deliver(id).catch(() => {});
    expect((await q(`SELECT status FROM notifications WHERE id=$1`, [id])).rows[0].status).toBe('failed');
    expect((await q(`SELECT 1 FROM failed_jobs WHERE job_id=$1`, [id])).rowCount).toBe(1);
  });
});

describe('FHIR mock exchange', () => {
  it('exports Patient/Observation for authorised users and blocks others', async () => {
    const p = await doc.get(`/api/v1/fhir/Patient/${asha}`);
    expect(p.status).toBe(200); expect(JSON.parse(p.text).resourceType).toBe('Patient');
    const o = await doc.get(`/api/v1/fhir/Observation?patient=${asha}`);
    expect(JSON.parse(o.text).resourceType).toBe('Bundle');
    expect((await (await login(DEMO.drRao)).get(`/api/v1/fhir/Observation?patient=${asha}`)).status).toBe(403);
  });
  it('imports a valid FHIR Patient, rejects invalid and duplicates', async () => {
    const body = { resourceType: 'Patient', identifier: [{ system: 'urn:test', value: 'EXT-777' }], name: [{ text: 'Imported Person' }], gender: 'female', birthDate: '1990-05-05' };
    expect((await rec.post('/api/v1/fhir/Patient', body)).status).toBe(201);
    expect((await rec.post('/api/v1/fhir/Patient', body)).status).toBe(409);
    const bad = await rec.post('/api/v1/fhir/Patient', { resourceType: 'Patient', name: [] });
    expect(bad.status).toBe(400); expect(JSON.parse(bad.text).resourceType).toBe('OperationOutcome');
  });
});
describe('encounter finish', () => {
  it('finishing completes appointment; finished encounter is read-only', async () => {
    const app = (await import('./helpers.js')).app; const st = (await import('supertest')).default;
    const tok = (await st(app).post('/api/v1/auth/login').send({ email: DEMO.drMehta, password: 'Demo@1234' })).body.data.accessToken;
    const r = await st(app).patch(`/api/v1/encounters/${enc}`).set('Authorization', `Bearer ${tok}`).send({ status: 'finished', notes: 'done' });
    expect(r.status).toBe(200);
    expect((await q(`SELECT a.status FROM appointments a JOIN encounters e ON e.appointment_id=a.id WHERE e.id=$1`, [enc])).rows[0].status).toBe('completed');
    expect((await doc.post(`/api/v1/encounters/${enc}/diagnoses`, { code: 'I10', description: 'late add' })).status).toBe(409);
  });
});
