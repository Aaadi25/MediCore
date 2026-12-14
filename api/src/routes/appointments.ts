import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ah, ApiError, ok, page, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { audit } from '../lib/access.js';
import { enqueue } from '../lib/notify.js';

export const appointments = Router();
export const doctors = Router();

const own = async (userId: string) => (await q(`SELECT id FROM patients WHERE user_id=$1`, [userId])).rows[0]?.id as string | undefined;

doctors.get('/', ah(async (req, res) => {
  const r = await q(`SELECT u.id, u.full_name, d.name AS department, u.timezone FROM users u LEFT JOIN departments d ON d.id=u.department_id WHERE u.tenant_id=$1 AND u.role='doctor' AND u.active ORDER BY u.full_name`, [req.user!.tenantId]);
  ok(res, r.rows);
}));

// Free 30-min slots for a date, computed in the doctor's own time zone.
doctors.get('/:id/availability', ah(async (req, res) => {
  const { date } = parse(z.object({ date: z.string().date() }), req.query);
  const r = await q(`WITH s AS (SELECT ps.* FROM provider_schedules ps JOIN users u ON u.id=ps.doctor_id
                       WHERE ps.doctor_id=$1 AND u.tenant_id=$3 AND ps.weekday = extract(dow FROM $2::date))
     SELECT slot AS starts_at FROM s, generate_series(($2::date + s.start_time) AT TIME ZONE s.timezone, ($2::date + s.end_time) AT TIME ZONE s.timezone - interval '30 min', interval '30 min') slot
     WHERE slot > now() AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.doctor_id=$1 AND a.status IN ('booked','checked_in') AND tstzrange(a.starts_at,a.ends_at,'[)') && tstzrange(slot, slot + interval '30 min','[)'))
     ORDER BY slot`, [req.params.id, date, req.user!.tenantId]);
  ok(res, r.rows);
}));

appointments.get('/', ah(async (req, res) => {
  const u = req.user!; const { limit, offset } = page(req.query);
  const f = parse(z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(), doctorId: z.string().uuid().optional(), status: z.string().max(20).optional() }), req.query);
  const where = ['a.tenant_id=$1']; const p: unknown[] = [u.tenantId];
  const add = (sql: string, v: unknown) => { p.push(v); where.push(sql.replace('?', `$${p.length}`)); };
  if (u.role === 'patient') add('a.patient_id=?', (await own(u.id)) ?? '00000000-0000-0000-0000-000000000000');
  else if (u.role === 'doctor') add('a.doctor_id=?', u.id);
  else if (!['receptionist', 'nurse', 'admin'].includes(u.role)) throw new ApiError(403, 'FORBIDDEN', 'Your role cannot view appointments');
  if (f.doctorId) add('a.doctor_id=?', f.doctorId);
  if (f.from) add('a.starts_at>=?', f.from);
  if (f.to) add('a.starts_at<?', f.to);
  if (f.status) add('a.status=?', f.status);
  p.push(limit, offset);
  const r = await q(`SELECT a.id, a.starts_at, a.ends_at, a.status, a.reason, a.patient_id, p.full_name AS patient_name, a.doctor_id, d.full_name AS doctor_name, count(*) OVER() AS total
     FROM appointments a JOIN patients p ON p.id=a.patient_id JOIN users d ON d.id=a.doctor_id WHERE ${where.join(' AND ')} ORDER BY a.starts_at LIMIT $${p.length - 1} OFFSET $${p.length}`, p);
  await audit(req, { action: 'list:appointments', resourceType: 'appointment', decision: 'allow', reason: `count=${r.rowCount}` });
  ok(res, r.rows.map(({ total, ...a }) => a), 200, { limit, offset, total: Number(r.rows[0]?.total ?? 0) });
}));

const Book = z.object({
  patientId: z.string().uuid(), doctorId: z.string().uuid(),
  startsAt: z.string().datetime({ offset: true }), durationMin: z.number().int().min(10).max(120).default(30),
  reason: z.string().trim().max(300).optional(),
});
appointments.post('/', requireRole('patient', 'receptionist', 'admin'), ah(async (req, res) => {
  const u = req.user!; const b = parse(Book, req.body);
  const key = req.header('Idempotency-Key')?.slice(0, 100);
  if (key) {
    const ex = (await q(`SELECT * FROM appointments WHERE idempotency_key=$1`, [key])).rows[0];
    if (ex) { if (ex.created_by !== u.id) throw new ApiError(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key already used'); return ok(res, ex, 200); }
  }
  if (u.role === 'patient' && (await own(u.id)) !== b.patientId) {
    await audit(req, { action: 'create:appointment', resourceType: 'appointment', patientId: b.patientId, decision: 'deny', reason: 'patient_books_for_other' });
    throw new ApiError(403, 'ACCESS_DENIED', 'Patients can only book for themselves');
  }
  const start = new Date(b.startsAt); const end = new Date(start.getTime() + b.durationMin * 60_000);
  if (start.getTime() < Date.now()) throw new ApiError(400, 'VALIDATION_ERROR', 'Appointment must be in the future');
  const chk = (await q(`SELECT
      (SELECT tenant_id FROM patients WHERE id=$1 AND deleted_at IS NULL) AS p_tenant,
      (SELECT tenant_id FROM users WHERE id=$2 AND role='doctor' AND active) AS d_tenant,
      EXISTS (SELECT 1 FROM provider_schedules s WHERE s.doctor_id=$2 AND s.weekday = extract(dow FROM ($3::timestamptz AT TIME ZONE s.timezone))
              AND ($3::timestamptz AT TIME ZONE s.timezone)::time >= s.start_time AND ($4::timestamptz AT TIME ZONE s.timezone)::time <= s.end_time
              AND ($3::timestamptz AT TIME ZONE s.timezone)::date = ($4::timestamptz AT TIME ZONE s.timezone)::date) AS in_hours`,
    [b.patientId, b.doctorId, start.toISOString(), end.toISOString()])).rows[0];
  if (chk.p_tenant !== u.tenantId || chk.d_tenant !== u.tenantId) throw new ApiError(404, 'NOT_FOUND', 'Patient or doctor not found');
  if (!chk.in_hours) throw new ApiError(422, 'OUTSIDE_AVAILABILITY', 'Doctor is not available at that time');
  try {
    // The EXCLUDE constraint makes this atomic even under concurrent requests (no check-then-insert race).
    const r = await q(`INSERT INTO appointments (tenant_id, patient_id, doctor_id, starts_at, ends_at, reason, idempotency_key, created_by)
                       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [u.tenantId, b.patientId, b.doctorId, start, end, b.reason ?? null, key ?? null, u.id]);
    await audit(req, { action: 'create:appointment', resourceType: 'appointment', resourceId: r.rows[0].id, patientId: b.patientId, decision: 'allow' });
    ok(res, r.rows[0], 201);
  } catch (e: any) {
    if (e.code === '23P01') {
      await audit(req, { action: 'create:appointment', resourceType: 'appointment', patientId: b.patientId, decision: 'deny', reason: e.constraint });
      throw new ApiError(409, 'APPOINTMENT_CONFLICT', e.constraint === 'no_patient_overlap' ? 'Patient already has an appointment at that time' : 'Doctor already has an appointment at that time');
    }
    if (e.code === '23505' && key) { const ex = (await q(`SELECT * FROM appointments WHERE idempotency_key=$1`, [key])).rows[0]; if (ex?.created_by === u.id) return ok(res, ex, 200); }
    throw e;
  }
}));

appointments.post('/waitlist', requireRole('patient', 'receptionist', 'admin'), ah(async (req, res) => {
  const u = req.user!;
  const b = parse(z.object({ patientId: z.string().uuid(), doctorId: z.string().uuid(), preferredDate: z.string().date() }), req.body);
  if (u.role === 'patient' && (await own(u.id)) !== b.patientId) throw new ApiError(403, 'ACCESS_DENIED', 'Patients can only join the waitlist for themselves');
  const r = await q(`INSERT INTO waitlist (patient_id,doctor_id,preferred_date) SELECT $1,$2,$3 FROM patients p JOIN users d ON d.id=$2 AND d.tenant_id=p.tenant_id WHERE p.id=$1 AND p.tenant_id=$4
                     ON CONFLICT (patient_id,doctor_id,preferred_date) DO UPDATE SET status=waitlist.status RETURNING *`, [b.patientId, b.doctorId, b.preferredDate, u.tenantId]);
  if (!r.rowCount) throw new ApiError(404, 'NOT_FOUND', 'Patient or doctor not found');
  await audit(req, { action: 'create:waitlist', resourceType: 'waitlist', resourceId: r.rows[0].id, patientId: b.patientId, decision: 'allow' });
  ok(res, r.rows[0], 201);
}));

// Explicit state machine for appointment lifecycle
const NEXT: Record<string, string[]> = { booked: ['checked_in', 'cancelled', 'no_show'], checked_in: ['completed', 'cancelled'], completed: [], cancelled: [], no_show: [] };
appointments.post('/:id/status', requireRole('patient', 'receptionist', 'doctor', 'nurse', 'admin'), ah(async (req, res) => {
  const u = req.user!;
  const b = parse(z.object({ status: z.enum(['checked_in', 'completed', 'cancelled', 'no_show']), reason: z.string().max(300).optional() }), req.body);
  const a = (await q(`SELECT a.*, p.user_id AS patient_user FROM appointments a JOIN patients p ON p.id=a.patient_id WHERE a.id=$1 AND a.tenant_id=$2`, [req.params.id, u.tenantId])).rows[0];
  if (!a) throw new ApiError(404, 'NOT_FOUND', 'Appointment not found');
  const mine = (u.role === 'patient' && a.patient_user === u.id) || (u.role === 'doctor' && a.doctor_id === u.id) || ['receptionist', 'nurse', 'admin'].includes(u.role);
  if (!mine || (u.role === 'patient' && b.status !== 'cancelled')) {
    await audit(req, { action: `update:appointment:${b.status}`, resourceType: 'appointment', resourceId: a.id, patientId: a.patient_id, decision: 'deny', reason: 'not_permitted' });
    throw new ApiError(403, 'ACCESS_DENIED', 'You cannot change this appointment');
  }
  if (!NEXT[a.status].includes(b.status)) throw new ApiError(409, 'INVALID_TRANSITION', `Cannot move from ${a.status} to ${b.status}`);
  // optimistic concurrency: only update if status unchanged since read
  const r = await q(`UPDATE appointments SET status=$1, cancelled_reason=$2, updated_at=now() WHERE id=$3 AND status=$4 RETURNING *`, [b.status, b.status === 'cancelled' ? b.reason ?? null : null, a.id, a.status]);
  if (!r.rowCount) throw new ApiError(409, 'CONCURRENT_UPDATE', 'Appointment was changed by someone else, reload');
  await audit(req, { action: `update:appointment:${b.status}`, resourceType: 'appointment', resourceId: a.id, patientId: a.patient_id, decision: 'allow' });
  if (b.status === 'cancelled') {
    // Waiting list: offer the freed slot to the earliest waiting patient for this doctor/date (notification is idempotent per slot)
    const w = (await q(`UPDATE waitlist SET status='offered' WHERE id = (SELECT w.id FROM waitlist w WHERE w.doctor_id=$1 AND w.preferred_date=($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date AND w.status='waiting' ORDER BY w.created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
                        RETURNING waitlist.*, (SELECT email FROM patients WHERE id=waitlist.patient_id) AS email`, [a.doctor_id, a.starts_at])).rows[0];
    if (w?.email) await enqueue({ channel: 'email', to: w.email, template: 'waitlist_slot_offered', payload: { startsAt: a.starts_at }, key: `waitlist:${w.id}:${a.id}` });
  }
  ok(res, r.rows[0]);
}));
