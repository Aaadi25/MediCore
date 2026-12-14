// AI assistant API (v1): grounded, streamed (SSE), authorised, rate-limited, observable, and safe to disable.
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q } from '../db.js';
import { ah, ApiError, ok, parse } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { audit } from '../lib/access.js';
import { inc, observe } from '../lib/metrics.js';
import { flags } from '../ai/flags.js';
import { isInjection, reindexPatient, search, ingestPolicies } from '../ai/retrieval.js';
import { loadPrompt, MockProvider, primaryProvider, validateOutput, withRetry } from '../ai/provider.js';

export const ai = Router();
const limiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.AI_RATE_LIMIT ?? 20), keyGenerator: (req) => req.user?.id ?? req.ip ?? 'anon', standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: { code: 'AI_RATE_LIMITED', message: 'Too many AI requests, slow down', requestId: req.id } }) });
const EXFIL = /(all patients|every patient|other patients?'?s?|dump (the )?(db|database)|password|api[_ ]?key|secret|select \* from)/i;
const Ask = z.object({ question: z.string().trim().min(3).max(500), patientId: z.string().uuid().optional() });

ai.get('/status', (_req, res) => { const f = flags(); ok(res, { enabled: f.ai, agentEnabled: f.agent, promptVersion: f.promptVersion, provider: primaryProvider().name }); });

/** Core pipeline (shared by SSE and JSON endpoints). */
export async function answer(req: any, input: z.infer<typeof Ask>, signal?: AbortSignal) {
  const f = flags();
  if (!f.ai) throw new ApiError(503, 'AI_DISABLED', 'AI assistant is turned off. All normal features still work.');
  if (isInjection(input.question) || EXFIL.test(input.question)) {
    await audit(req, { action: 'ai:ask', resourceType: 'ai', patientId: input.patientId ?? null, decision: 'deny', reason: 'prompt_injection_or_exfiltration' });
    inc('ai_requests_total', 'status="blocked"');
    throw new ApiError(400, 'AI_REQUEST_BLOCKED', 'This request looks like an attempt to bypass safety or access data you are not allowed to see.');
  }
  const t0 = performance.now();
  const { sources, notes } = await search(req, input.question, { patientId: input.patientId });
  const prompt = loadPrompt(f.promptVersion);
  let provider = primaryProvider(); let fallback = false; let out;
  try { out = await withRetry(() => provider.generate({ system: prompt.system, question: input.question, sources, maxTokens: 400, signal })); }
  catch (e: any) {
    inc('ai_provider_errors_total', `code="${e.code ?? 'unknown'}"`);
    if (process.env.AI_FALLBACK !== 'none' && provider.name !== 'mock' ) { provider = new MockProvider(); fallback = true; inc('ai_fallback_total'); out = await provider.generate({ system: prompt.system, question: input.question, sources, maxTokens: 400 }); }
    else { await q(`INSERT INTO ai_requests (request_id,user_id,feature,prompt_version,provider,model,status,latency_ms,error_code) VALUES ($1,$2,'assistant',$3,$4,$5,'error',$6,$7)`, [req.id, req.user.id, prompt.version, provider.name, provider.model, Math.round(performance.now() - t0), e.code ?? 'UPSTREAM']);
      throw new ApiError(503, 'AI_UNAVAILABLE', 'The AI provider is unavailable. Please use the normal screens; nothing was lost.'); }
  }
  const v = validateOutput(out.text, sources);
  const latency = Math.round(performance.now() - t0);
  const confidence = !sources.length || !v.citations.length ? 'low' : sources[0].score > 0.35 ? 'high' : 'medium';
  // Persist metadata only (no question/answer text) for privacy
  await q(`INSERT INTO ai_requests (request_id,user_id,feature,prompt_version,provider,model,status,latency_ms,tokens_in,tokens_out,error_code) VALUES ($1,$2,'assistant',$3,$4,$5,$6,$7,$8,$9,$10)`,
    [req.id, req.user.id, prompt.version, provider.name, provider.model, v.blocked ? 'blocked' : fallback ? 'fallback' : 'ok', latency, out.tokensIn, out.tokensOut, v.blocked]);
  await audit(req, { action: 'ai:ask', resourceType: 'ai', patientId: input.patientId ?? null, decision: 'allow', reason: `sources=${sources.length}` });
  inc('ai_requests_total', `status="${v.blocked ? 'blocked' : 'ok'}"`); inc('ai_tokens_total', '', out.tokensIn + out.tokensOut); observe('ai_latency', latency);
  return { requestId: req.id, answer: v.text, citations: v.citations, confidence, generated: true, disclaimer: 'AI-generated summary of records you can access. Not verified clinical advice.',
    sources: sources.map(({ content, ...s }) => ({ ...s, excerpt: content.slice(0, 240) })), notes, promptVersion: prompt.version, provider: provider.name, fallback, latencyMs: latency, blocked: v.blocked };
}

ai.post('/ask', limiter, ah(async (req, res) => ok(res, await answer(req, parse(Ask, req.body)))));

// Server-Sent Events: progressive tokens; client abort stops work.
ai.post('/stream', limiter, ah(async (req, res) => {
  const input = parse(Ask, req.body);
  const ctl = new AbortController(); req.on('close', () => ctl.abort());
  const r = await answer(req, input, ctl.signal);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
  const send = (ev: string, d: unknown) => res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
  const { answer: text, ...meta } = r; send('meta', meta);
  for (const w of text.split(/(\s+)/)) { if (ctl.signal.aborted) return; send('token', w); await new Promise((s) => setTimeout(s, 12)); }
  send('done', { ok: true }); res.end();
}));

ai.post('/feedback', ah(async (req, res) => {
  const b = parse(z.object({ requestId: z.string().min(8).max(64), rating: z.union([z.literal(1), z.literal(-1)]), correction: z.string().max(1000).optional() }), req.body);
  const r = await q(`UPDATE ai_requests SET feedback=$1 WHERE request_id=$2 AND user_id=$3 RETURNING id`, [b.rating, b.requestId, req.user!.id]);
  if (!r.rowCount) throw new ApiError(404, 'NOT_FOUND', 'AI request not found');
  await audit(req, { action: 'ai:feedback', resourceType: 'ai', resourceId: b.requestId, decision: 'allow', reason: b.correction ? 'with_correction' : `rating=${b.rating}` });
  ok(res, { saved: true });
}));

ai.post('/reindex', requireRole('admin'), ah(async (req, res) => {
  await ingestPolicies(req.user!.tenantId);
  const ps = (await q(`SELECT id FROM patients WHERE tenant_id=$1 AND deleted_at IS NULL`, [req.user!.tenantId])).rows;
  let n = 0; for (const p of ps) n += await reindexPatient(p.id);
  ok(res, { patients: ps.length, encounterDocs: n });
}));

ai.get('/usage', requireRole('admin'), ah(async (req, res) => {
  const r = await q(`SELECT status, count(*)::int AS n, round(avg(latency_ms))::int AS avg_ms, percentile_disc(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms, sum(tokens_in+tokens_out)::int AS tokens,
     sum(CASE WHEN feedback=1 THEN 1 ELSE 0 END)::int AS up, sum(CASE WHEN feedback=-1 THEN 1 ELSE 0 END)::int AS down
     FROM ai_requests a JOIN users u ON u.id=a.user_id WHERE u.tenant_id=$1 AND a.created_at > now() - interval '7 days' GROUP BY status`, [req.user!.tenantId]);
  const tokens = r.rows.reduce((s, x) => s + (x.tokens ?? 0), 0);
  const budget = Number(process.env.AI_DAILY_TOKEN_BUDGET ?? 200000);
  ok(res, { byStatus: r.rows, tokens7d: tokens, estCostUsd7d: +(tokens / 1e6 * 0.6).toFixed(4), budget: { dailyTokens: budget, latencyP95Ms: 3000, alert: tokens / 7 > budget * 0.8 } });
}));
