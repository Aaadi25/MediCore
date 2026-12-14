import { Router } from 'express';
import { z } from 'zod';
import { q } from '../db.js';
import { ah, ApiError, ok, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { flags } from '../ai/flags.js';
import { decide, FollowupInput, startRun, step } from '../agent/followup.js';
import { callTool, TOOLS, toolDefinitions } from '../agent/tools.js';

export const agent = Router();
const on = () => { if (!flags().agent) throw new ApiError(503, 'AGENT_DISABLED', 'Agent is turned off. Book manually from Appointments.'); };
const own = async (req: any) => { const r = (await q(`SELECT user_id FROM agent_runs WHERE id=$1`, [req.params.id])).rows[0]; if (!r || (r.user_id !== req.user.id && req.user.role !== 'admin')) throw new ApiError(404, 'NOT_FOUND', 'Agent run not found'); };

agent.get('/tools', (_req, res) => ok(res, toolDefinitions()));
agent.post('/runs', requireRole('receptionist', 'doctor', 'admin'), ah(async (req, res) => { on(); ok(res, await startRun(req, parse(FollowupInput, req.body), req.header('Idempotency-Key') ?? undefined), 201); }));
agent.get('/runs', ah(async (req, res) => ok(res, (await q(`SELECT id, node, status, steps, state, approved_by, created_at FROM agent_runs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [req.user!.id])).rows)));
agent.get('/runs/:id', ah(async (req, res) => { await own(req); ok(res, (await q(`SELECT id, node, status, steps, state, approved_by, approved_at FROM agent_runs WHERE id=$1`, [req.params.id])).rows[0]); }));
agent.post('/runs/:id/resume', ah(async (req, res) => { on(); await own(req); ok(res, await step(req, req.params.id)); }));
agent.post('/runs/:id/decision', requireRole('receptionist', 'doctor', 'admin'), ah(async (req, res) => { on(); const { approve } = parse(z.object({ approve: z.boolean() }), req.body); ok(res, await decide(req, req.params.id, approve)); }));

// MCP-compatible JSON-RPC 2.0 adapter (tools/list, tools/call). Write tools are never executed here: they need human approval via /agent.
export const mcp = Router();
mcp.post('/', ah(async (req, res) => {
  const { id = null, method, params } = req.body ?? {};
  const reply = (result: unknown) => res.json({ jsonrpc: '2.0', id, result });
  const fail = (code: number, message: string) => res.json({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') return reply({ protocolVersion: '2025-06-18', serverInfo: { name: 'medicore-mcp', version: '1.0.0' }, capabilities: { tools: {} } });
  if (method === 'tools/list') return reply({ tools: toolDefinitions() });
  if (method === 'tools/call') {
    const t = TOOLS[params?.name];
    if (!t) return fail(-32602, 'Unknown tool');
    if (!t.readOnly) return reply({ isError: true, content: [{ type: 'text', text: 'Write tool requires human approval. Start an agent run at POST /api/v1/agent/runs.' }] });
    try { const out = await callTool(req, t.name, params?.arguments ?? {}); return reply({ content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: { result: out } }); }
    catch (e: any) { return reply({ isError: true, content: [{ type: 'text', text: `${e.code ?? 'ERROR'}: ${e.message}` }] }); }
  }
  return fail(-32601, 'Method not found');
}));
