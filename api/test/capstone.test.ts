// CAPSTONE: prevent overlapping doctor appointments + unauthorized record access; audited + consent-aware.
import { beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../src/seed.js';
import { DEMO, ist, login, pid, q, uid } from './helpers.js';

let rec: Awaited<ReturnType<typeof login>>; let doc: string; let asha: string; let rahul: string; let neha: string;
beforeAll(async () => {
  await seed(true);
  rec = await login(DEMO.reception);
  [doc, asha, rahul, neha] = await Promise.all([uid(DEMO.drMehta), pid('Asha Verma'), pid('Rahul Iyer'), pid('Neha Gupta')]);
});
const book = (patientId: string, startsAt: string, extra: object = {}, h: Record<string, string> = {}) =>
  rec.post('/api/v1/appointments', { patientId, doctorId: doc, startsAt, durationMin: 30, ...extra }, h);

describe('capstone: overlapping doctor appointments', () => {
  it('books a free slot (201) and audits it', async () => {
    const r = await book(asha, ist(2, '10:00'));
    expect(r.status).toBe(201);
    const a = await q(`SELECT decision FROM audit_logs WHERE action='create:appointment' AND resource_id=$1`, [r.body.data.id]);
    expect(a.rows[0].decision).toBe('allow');
  });
  it('blocks an overlapping slot for the same doctor (409)', async () => {
    const r = await book(neha, ist(2, '10:15'));
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('APPOINTMENT_CONFLICT');
    expect(r.body.error.requestId).toBeTruthy();
  });
  it('allows back-to-back slots (end == start is not an overlap)', async () => {
    expect((await book(neha, ist(2, '10:30'))).status).toBe(201);
  });
  it('blocks the same patient double-booked with another doctor', async () => {
    const r = await rec.post('/api/v1/appointments', { patientId: asha, doctorId: await uid(DEMO.drRao), startsAt: ist(2, '10:10'), durationMin: 30 });
    expect(r.status).toBe(409);
  });
  it('concurrent requests for one slot: exactly one wins', async () => {
    const ids = (await q(`SELECT id FROM patients WHERE user_id IS NULL AND full_name <> 'Zed Othertenant' AND tenant_id=(SELECT tenant_id FROM users WHERE email=$1) LIMIT 8`, [DEMO.reception])).rows.map((r) => r.id);
    const rs = await Promise.all(ids.map((p) => book(p, ist(3, '11:00'))));
    const codes = rs.map((r) => r.status).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(ids.length - 1);
    const n = await q(`SELECT count(*)::int AS n FROM appointments WHERE doctor_id=$1 AND starts_at=$2 AND status='booked'`, [doc, ist(3, '11:00')]);
    expect(n.rows[0].n).toBe(1);
  });
  it('a cancelled slot can be rebooked', async () => {
    const a = await book(rahul, ist(4, '09:00')); expect(a.status).toBe(201);
    expect((await rec.post(`/api/v1/appointments/${a.body.data.id}/status`, { status: 'cancelled', reason: 'test' })).status).toBe(200);
    expect((await book(neha, ist(4, '09:00'))).status).toBe(201);
  });
  it('idempotent retry returns the same appointment, no duplicate', async () => {
    const h = { 'Idempotency-Key': 'retry-key-0001' };
    const a = await book(rahul, ist(5, '12:00'), {}, h); const b = await book(rahul, ist(5, '12:00'), {}, h);
    expect(a.status).toBe(201); expect(b.status).toBe(200); expect(b.body.data.id).toBe(a.body.data.id);
  });
  it('rejects time outside doctor availability (time-zone aware, 422)', async () => {
    const r = await book(rahul, ist(5, '20:00'));
    expect(r.status).toBe(422); expect(r.body.error.code).toBe('OUTSIDE_AVAILABILITY');
  });
  it('rejects invalid input with field details (400), past times too', async () => {
    const r = await rec.post('/api/v1/appointments', { patientId: 'x', doctorId: doc, startsAt: 'tomorrow' });
    expect(r.status).toBe(400); expect(r.body.error.details.length).toBeGreaterThan(0);
    expect((await book(rahul, '2020-01-01T10:00:00+05:30')).status).toBe(400);
  });
  it('blocks invalid state transitions (completed -> booked style)', async () => {
    const done = (await q(`SELECT id FROM appointments WHERE status='completed' AND doctor_id=$1 LIMIT 1`, [doc])).rows[0].id;
    const r = await rec.post(`/api/v1/appointments/${done}/status`, { status: 'checked_in' });
    expect(r.status).toBe(409); expect(r.body.error.code).toBe('INVALID_TRANSITION');
  });
  it('patient cannot book for another patient (403, audited deny)', async () => {
    const p = await login(DEMO.asha);
    const r = await p.post('/api/v1/appointments', { patientId: rahul, doctorId: doc, startsAt: ist(6, '10:00') });
    expect(r.status).toBe(403);
    expect((await q(`SELECT 1 FROM audit_logs WHERE reason='patient_books_for_other'`)).rowCount).toBeGreaterThan(0);
  });
  it('database constraint itself rejects overlap even if API checks are bypassed', async () => {
    await expect(q(`INSERT INTO appointments(tenant_id,patient_id,doctor_id,starts_at,ends_at,created_by) SELECT tenant_id,$1,$2,$3::timestamptz,$3::timestamptz + interval '30 min',$2 FROM patients WHERE id=$1`, [rahul, doc, ist(2, '10:05')])).rejects.toMatchObject({ code: '23P01' });
  });
});

describe('capstone: unauthorized record access is blocked, audited and consent-aware', () => {
  const lastAudit = async (actor: string, patientId: string) => (await q(`SELECT decision, reason FROM audit_logs WHERE actor_id=$1 AND patient_id=$2 ORDER BY id DESC LIMIT 1`, [actor, patientId])).rows[0];
  it('treating doctor with consent can read the record (allow audited)', async () => {
    const d = await login(DEMO.drMehta);
    const r = await d.get(`/api/v1/patients/${asha}/record`);
    expect(r.status).toBe(200); expect(r.body.data.diagnoses.length).toBeGreaterThan(0);
    expect(await lastAudit(doc, asha)).toMatchObject({ decision: 'allow' });
  });
  it('doctor without care relationship is denied (deny audited)', async () => {
    const rao = await uid(DEMO.drRao); const d = await login(DEMO.drRao);
    expect((await d.get(`/api/v1/patients/${asha}/record`)).status).toBe(403);
    expect(await lastAudit(rao, asha)).toMatchObject({ decision: 'deny', reason: 'no_care_relationship' });
  });
  it('revoked treatment consent blocks even the treating doctor', async () => {
    const d = await login(DEMO.drMehta);
    expect((await d.get(`/api/v1/patients/${rahul}/record`)).status).toBe(403);
    expect(await lastAudit(doc, rahul)).toMatchObject({ decision: 'deny', reason: 'treatment_consent_not_active' });
  });
  it('consent change takes effect immediately (revoke -> deny, re-grant -> allow)', async () => {
    const p = await login(DEMO.asha); const d = await login(DEMO.drMehta);
    expect((await p.post(`/api/v1/patients/${asha}/consents`, { scope: 'treatment', status: 'revoked' })).status).toBe(201);
    expect((await d.get(`/api/v1/patients/${asha}/record`)).status).toBe(403);
    expect((await p.post(`/api/v1/patients/${asha}/consents`, { scope: 'treatment', status: 'granted' })).status).toBe(201);
    expect((await d.get(`/api/v1/patients/${asha}/record`)).status).toBe(200);
  });
  it('patient sees own record but not another patient (IDOR)', async () => {
    const p = await login(DEMO.asha);
    expect((await p.get(`/api/v1/patients/${asha}/record`)).status).toBe(200);
    expect((await p.get(`/api/v1/patients/${rahul}/record`)).status).toBe(403);
  });
  it('least privilege: receptionist, billing and admin cannot read clinical records', async () => {
    for (const e of [DEMO.reception, DEMO.billing, DEMO.admin]) expect((await (await login(e)).get(`/api/v1/patients/${asha}/record`)).status).toBe(403);
  });
  it('other-tenant user gets 404 (no existence oracle)', async () => {
    const o = await login(DEMO.other);
    expect((await o.get(`/api/v1/patients/${asha}/record`)).status).toBe(404);
  });
  it('every record access attempt writes exactly one audit row', async () => {
    const before = (await q(`SELECT count(*)::int n FROM audit_logs WHERE patient_id=$1`, [neha])).rows[0].n;
    const d = await login(DEMO.drRao); const m = await login(DEMO.drMehta);
    await d.get(`/api/v1/patients/${neha}/record`); await m.get(`/api/v1/patients/${neha}/record`); await d.get(`/api/v1/patients/${neha}`);
    const after = (await q(`SELECT count(*)::int n FROM audit_logs WHERE patient_id=$1`, [neha])).rows[0].n;
    expect(after - before).toBe(3);
  });
  it('audit log is append-only (UPDATE/DELETE rejected by DB)', async () => {
    await expect(q(`UPDATE audit_logs SET decision='allow' WHERE decision='deny'`)).rejects.toThrow(/append-only/);
    await expect(q(`DELETE FROM audit_logs`)).rejects.toThrow(/append-only/);
  });
  it('admin can review denied access in the audit trail', async () => {
    const a = await login(DEMO.admin);
    const r = await a.get(`/api/v1/admin/audit?decision=deny&patientId=${asha}`);
    expect(r.status).toBe(200); expect(r.body.data.length).toBeGreaterThan(0);
    expect((await (await login(DEMO.drMehta)).get('/api/v1/admin/audit')).status).toBe(403);
  });
});
