// Bounded, checkpointed agent: "book a follow-up" as an explicit state graph (LangGraph-equivalent, in TS).
// plan -> check_access -> find_slots -> propose -> [HUMAN APPROVAL] -> book -> notify -> done
//                                    \-> escalated (no slots)        \-> rejected
import { z } from 'zod';
import { q } from '../db.js';
import { ApiError } from '../lib/http.js';
import { audit } from '../lib/access.js';
import { enqueue } from '../lib/notify.js';
import { inc } from '../lib/metrics.js';
import { callTool } from './tools.js';

export const FollowupInput = z.object({ patientId: z.string().uuid(), doctorId: z.string().uuid(), withinDays: z.number().int().min(1).max(14).default(7), request: z.string().max(300).optional() });
type Node = 'plan' | 'check_access' | 'find_slots' | 'propose' | 'book' | 'notify' | 'done' | 'escalated' | 'failed' | 'rejected';
export interface AgentState { input: z.infer<typeof FollowupInput>; preferred: 'morning' | 'afternoon' | 'any'; dates: string[]; candidates: string[]; proposal?: string; appointmentId?: string; error?: string; trace: { node: Node; at: string; note: string }[] }
const MAX_STEPS = 10;
const STATUS: Partial<Record<Node, string>> = { propose: 'awaiting_approval', done: 'succeeded', escalated: 'escalated', failed: 'failed', rejected: 'rejected' };

async function save(id: string, node: Node, state: AgentState, steps: number, extra = '') {
  await q(`UPDATE agent_runs SET node=$1, state=$2, steps=$3, status=$4, updated_at=now() ${extra} WHERE id=$5`, [node, state, steps, STATUS[node] ?? 'running', id]);
}
const istDate = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const istHour = (iso: string) => Number(new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));

/** Run nodes until a checkpoint that needs a human (propose) or a terminal node. Safe to call again (resume). */
export async function step(req: any, runId: string): Promise<any> {
  let run = (await q(`SELECT * FROM agent_runs WHERE id=$1`, [runId])).rows[0];
  let node: Node = run.node; const s: AgentState = run.state; let steps = run.steps;
  const go = async (next: Node, note: string) => { s.trace.push({ node, at: new Date().toISOString(), note }); node = next; steps++; await save(runId, node, s, steps); };
  try {
    while (!['propose', 'done', 'escalated', 'failed', 'rejected'].includes(node)) {
      if (steps >= MAX_STEPS) { s.error = 'step budget exceeded'; await go('escalated', 'bounded iteration limit hit'); break; }
      if (node === 'plan') {
        const t = (s.input.request ?? '').toLowerCase(); // deterministic planner (mock model): extract time preference
        s.preferred = /morning|\bam\b/.test(t) ? 'morning' : /afternoon|evening|\bpm\b/.test(t) ? 'afternoon' : 'any';
        s.dates = Array.from({ length: s.input.withinDays }, (_, i) => istDate(new Date(Date.now() + (i + 1) * 864e5)));
        await go('check_access', `plan: ${s.dates.length} days, preference ${s.preferred}`);
      } else if (node === 'check_access') {
        await callTool(req, 'get_patient_summary', { patientId: s.input.patientId });
        await go('find_slots', 'caller may act for this patient');
      } else if (node === 'find_slots') {
        for (const date of s.dates) {
          const slots = (await callTool(req, 'find_slots', { doctorId: s.input.doctorId, date })) as { startsAt: string }[];
          const fit = slots.map((x) => x.startsAt).filter((x) => s.preferred === 'any' || (s.preferred === 'morning' ? istHour(x) < 12 : istHour(x) >= 12));
          if (fit.length) { s.candidates = fit.slice(0, 3); break; }
        }
        if (!s.candidates.length) await go('escalated', 'no matching slots; escalate to front desk');
        else { s.proposal = s.candidates[0]; await go('propose', `proposed ${s.proposal}; waiting for human approval`); }
      } else if (node === 'book') {
        const r: any = await callTool(req, 'book_appointment', { patientId: s.input.patientId, doctorId: s.input.doctorId, startsAt: s.proposal, idempotencyKey: `agent:${runId}` }, { approved: true });
        s.appointmentId = r.id; await go('notify', r.replay ? 'booking already existed (idempotent replay)' : 'booked');
      } else if (node === 'notify') {
        const p = (await q(`SELECT email FROM patients WHERE id=$1`, [s.input.patientId])).rows[0];
        if (p?.email) await enqueue({ channel: 'email', to: p.email, template: 'appointment_booked', payload: { startsAt: s.proposal }, key: `agent-notify:${runId}` });
        await go('done', 'patient notified (sandbox)');
      }
    }
  } catch (e: any) {
    if (e?.code === 'APPOINTMENT_CONFLICT' && node === 'book') { s.candidates = s.candidates.filter((c) => c !== s.proposal); s.proposal = s.candidates[0]; await go(s.proposal ? 'propose' : 'escalated', 'slot taken meanwhile; re-proposing'); }
    else { s.error = e?.code ?? 'ERROR'; await go(e?.status === 403 || e?.status === 404 ? 'failed' : 'failed', `error: ${s.error}`); }
  }
  inc('agent_steps_total', '', steps - run.steps);
  run = (await q(`SELECT id, kind, node, status, steps, state, approved_by, approved_at, created_at FROM agent_runs WHERE id=$1`, [runId])).rows[0];
  return run;
}

export async function startRun(req: any, input: z.infer<typeof FollowupInput>, key?: string) {
  if (key) { const ex = (await q(`SELECT id FROM agent_runs WHERE idempotency_key=$1 AND user_id=$2`, [key, req.user.id])).rows[0]; if (ex) return step(req, ex.id); }
  const state: AgentState = { input, preferred: 'any', dates: [], candidates: [], trace: [] };
  const r = await q(`INSERT INTO agent_runs (user_id, kind, state, node, status, idempotency_key) VALUES ($1,'followup_booking',$2,'plan','running',$3) RETURNING id`, [req.user.id, state, key ?? null]);
  await audit(req, { action: 'agent:start', resourceType: 'agent_run', resourceId: r.rows[0].id, patientId: input.patientId, decision: 'allow' });
  return step(req, r.rows[0].id);
}

export async function decide(req: any, runId: string, approve: boolean) {
  const run = (await q(`SELECT * FROM agent_runs WHERE id=$1`, [runId])).rows[0];
  if (!run || (run.user_id !== req.user.id && req.user.role !== 'admin')) throw new ApiError(404, 'NOT_FOUND', 'Agent run not found');
  if (run.status !== 'awaiting_approval') throw new ApiError(409, 'INVALID_TRANSITION', `Run is ${run.status}`);
  // Approval is recorded with who approved and exactly what was proposed
  const u = await q(`UPDATE agent_runs SET node=$1, status=$2, approved_by=$3, approved_at=now(), updated_at=now() WHERE id=$4 AND status='awaiting_approval'`, [approve ? 'book' : 'rejected', approve ? 'running' : 'rejected', req.user.id, runId]);
  if (!u.rowCount) throw new ApiError(409, 'CONCURRENT_UPDATE', 'Run already decided');
  await audit(req, { action: approve ? 'agent:approve' : 'agent:reject', resourceType: 'agent_run', resourceId: runId, patientId: run.state.input.patientId, decision: 'allow', reason: `proposal=${run.state.proposal}` });
  return approve ? step(req, runId) : (await q(`SELECT id, node, status, steps, state FROM agent_runs WHERE id=$1`, [runId])).rows[0];
}
