// Allow-listed tools for the agent and the MCP adapter. Each has a JSON schema, scopes, timeout and output validation.
import { z } from 'zod';
import { q } from '../db.js';
import { ApiError } from '../lib/http.js';
import { assertPatientAccess, audit } from '../lib/access.js';
import { inc } from '../lib/metrics.js';

export interface Tool<I = any, O = any> { name: string; description: string; readOnly: boolean; requiresApproval: boolean; roles: string[]; timeoutMs: number; inputSchema: object; input: z.ZodType<I>; output: z.ZodType<O>; run(req: any, a: I): Promise<O> }

const Slot = z.object({ startsAt: z.string() });
export const TOOLS: Record<string, Tool> = {
  find_slots: {
    name: 'find_slots', description: 'List free 30-minute slots for a doctor on a date (read-only).', readOnly: true, requiresApproval: false, roles: ['receptionist', 'doctor', 'admin', 'patient'], timeoutMs: 3000,
    inputSchema: { type: 'object', required: ['doctorId', 'date'], additionalProperties: false, properties: { doctorId: { type: 'string', format: 'uuid' }, date: { type: 'string', format: 'date' } } },
    input: z.object({ doctorId: z.string().uuid(), date: z.string().date() }).strict(), output: z.array(Slot).max(48),
    async run(req, a) {
      const r = await q(`SELECT slot AS "startsAt" FROM provider_schedules s JOIN users u ON u.id=s.doctor_id AND u.tenant_id=$3,
          generate_series(($2::date + s.start_time) AT TIME ZONE s.timezone, ($2::date + s.end_time) AT TIME ZONE s.timezone - interval '30 min', interval '30 min') slot
        WHERE s.doctor_id=$1 AND s.weekday=extract(dow FROM $2::date) AND slot > now()
          AND NOT EXISTS (SELECT 1 FROM appointments x WHERE x.doctor_id=$1 AND x.status IN ('booked','checked_in') AND tstzrange(x.starts_at,x.ends_at,'[)') && tstzrange(slot, slot + interval '30 min','[)')) ORDER BY slot`, [a.doctorId, a.date, req.user.tenantId]);
      return r.rows.map((x) => ({ startsAt: new Date(x.startsAt).toISOString() }));
    },
  },
  get_patient_summary: {
    name: 'get_patient_summary', description: 'Get demographics (no clinical data) for a patient the caller may access (read-only).', readOnly: true, requiresApproval: false, roles: ['receptionist', 'doctor', 'nurse', 'admin'], timeoutMs: 3000,
    inputSchema: { type: 'object', required: ['patientId'], additionalProperties: false, properties: { patientId: { type: 'string', format: 'uuid' } } },
    input: z.object({ patientId: z.string().uuid() }).strict(), output: z.object({ id: z.string(), mrn: z.string(), full_name: z.string() }),
    async run(req, a) { await assertPatientAccess(req, a.patientId, 'demographics', 'tool:get_patient_summary'); return (await q(`SELECT id, mrn, full_name FROM patients WHERE id=$1`, [a.patientId])).rows[0]; },
  },
  book_appointment: {
    name: 'book_appointment', description: 'Book an appointment. WRITE action: requires human approval and an idempotency key. Compensation: cancel_appointment.', readOnly: false, requiresApproval: true, roles: ['receptionist', 'admin', 'doctor'], timeoutMs: 5000,
    inputSchema: { type: 'object', required: ['patientId', 'doctorId', 'startsAt', 'idempotencyKey'], additionalProperties: false, properties: { patientId: { type: 'string', format: 'uuid' }, doctorId: { type: 'string', format: 'uuid' }, startsAt: { type: 'string', format: 'date-time' }, idempotencyKey: { type: 'string', minLength: 8 } } },
    input: z.object({ patientId: z.string().uuid(), doctorId: z.string().uuid(), startsAt: z.string().datetime({ offset: true }), idempotencyKey: z.string().min(8).max(100) }).strict(),
    output: z.object({ id: z.string(), starts_at: z.any(), status: z.string(), replay: z.boolean() }),
    async run(req, a) {
      const ex = (await q(`SELECT id, starts_at, status FROM appointments WHERE idempotency_key=$1`, [a.idempotencyKey])).rows[0];
      if (ex) return { ...ex, replay: true };
      const ok = (await q(`SELECT 1 FROM patients p JOIN users d ON d.id=$2 AND d.role='doctor' AND d.tenant_id=p.tenant_id WHERE p.id=$1 AND p.tenant_id=$3`, [a.patientId, a.doctorId, req.user.tenantId])).rowCount;
      if (!ok) throw new ApiError(404, 'NOT_FOUND', 'Patient or doctor not found');
      try {
        const r = await q(`INSERT INTO appointments (tenant_id,patient_id,doctor_id,starts_at,ends_at,reason,idempotency_key,created_by) VALUES ($1,$2,$3,$4::timestamptz,$4::timestamptz + interval '30 min','Follow-up (agent proposed, human approved)',$5,$6) RETURNING id, starts_at, status`,
          [req.user.tenantId, a.patientId, a.doctorId, a.startsAt, a.idempotencyKey, req.user.id]);
        await audit(req, { action: 'tool:book_appointment', resourceType: 'appointment', resourceId: r.rows[0].id, patientId: a.patientId, decision: 'allow', reason: 'agent_approved' });
        return { ...r.rows[0], replay: false };
      } catch (e: any) { if (e.code === '23P01') throw new ApiError(409, 'APPOINTMENT_CONFLICT', 'Slot was taken meanwhile'); throw e; }
    },
  },
  cancel_appointment: {
    name: 'cancel_appointment', description: 'Compensating action: cancel an appointment created by the agent. WRITE, requires approval.', readOnly: false, requiresApproval: true, roles: ['receptionist', 'admin'], timeoutMs: 3000,
    inputSchema: { type: 'object', required: ['appointmentId'], additionalProperties: false, properties: { appointmentId: { type: 'string', format: 'uuid' } } },
    input: z.object({ appointmentId: z.string().uuid() }).strict(), output: z.object({ cancelled: z.boolean() }),
    async run(req, a) { const r = await q(`UPDATE appointments SET status='cancelled', cancelled_reason='agent compensation' WHERE id=$1 AND tenant_id=$2 AND status='booked'`, [a.appointmentId, req.user.tenantId]); return { cancelled: !!r.rowCount }; },
  },
};

/** The only way tools run: allowlist, role scope, argument + output validation, timeout, audit, metrics. */
export async function callTool(req: any, name: string, args: unknown, opts: { approved?: boolean } = {}) {
  const t = TOOLS[name];
  if (!t) throw new ApiError(400, 'TOOL_NOT_ALLOWED', `Unknown tool ${String(name).slice(0, 40)}`);
  if (!t.roles.includes(req.user.role)) { await audit(req, { action: `tool:${name}`, resourceType: 'tool', decision: 'deny', reason: 'role_scope' }); throw new ApiError(403, 'TOOL_FORBIDDEN', 'Your role cannot use this tool'); }
  if (t.requiresApproval && !opts.approved) throw new ApiError(409, 'APPROVAL_REQUIRED', 'This action needs human approval');
  const parsed = t.input.safeParse(args);
  if (!parsed.success) { inc('tool_calls_total', `tool="${name}",status="invalid_args"`); throw new ApiError(400, 'TOOL_ARGS_INVALID', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')); }
  let timer: NodeJS.Timeout;
  try {
    const out = await Promise.race([t.run(req, parsed.data), new Promise((_, rej) => { timer = setTimeout(() => rej(new ApiError(504, 'TOOL_TIMEOUT', `${name} timed out`)), t.timeoutMs); })]);
    const v = t.output.safeParse(out);
    if (!v.success) throw new ApiError(502, 'TOOL_OUTPUT_INVALID', `${name} returned invalid output`);
    inc('tool_calls_total', `tool="${name}",status="ok"`); return v.data;
  } catch (e: any) { inc('tool_calls_total', `tool="${name}",status="error"`); throw e; } finally { clearTimeout(timer!); }
}
export const toolDefinitions = () => Object.values(TOOLS).map(({ name, description, readOnly, requiresApproval, roles, timeoutMs, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnly, requiresApproval, roles, timeoutMs } }));
