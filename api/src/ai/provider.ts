// Provider-agnostic LLM boundary. Credentials stay server-side; provider/model configurable via env.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokens } from './embed.js';
import type { Source } from './retrieval.js';

export interface GenInput { system: string; question: string; sources: Source[]; maxTokens: number; signal?: AbortSignal }
export interface GenOutput { text: string; tokensIn: number; tokensOut: number }
export interface LLMProvider { name: string; model: string; generate(i: GenInput): Promise<GenOutput> }
export class ProviderError extends Error { constructor(public code: 'TIMEOUT' | 'RATE_LIMITED' | 'UPSTREAM' | 'BAD_OUTPUT', msg: string, public retryable = true) { super(msg); } }

const count = (s: string) => Math.ceil(s.length / 4);
/** Deterministic mock: extractive answer from the highest-overlap sentences, with citations. Used in tests/demos. */
export class MockProvider implements LLMProvider {
  name = 'mock'; model = 'mock-extractive-1';
  async generate(i: GenInput): Promise<GenOutput> {
    if (process.env.MOCK_AI_FAIL === 'true') throw new ProviderError('UPSTREAM', 'mock provider outage (simulated)');
    const qt = new Set(tokens(i.question));
    const picks = i.sources.flatMap((s) => s.content.split(/(?<=[.!?])\s+/).map((sent) => ({ sent, ref: s.ref, hit: tokens(sent).filter((t) => qt.has(t)).length })))
      .filter((x) => x.hit > 0).sort((a, b) => b.hit - a.hit).slice(0, 3);
    const text = picks.length ? `Based on the records available to you: ${picks.map((p) => `${p.sent} [${p.ref}]`).join(' ')}` : 'I do not have enough information in the records you can access to answer that.';
    return { text, tokensIn: count(i.system + i.question + i.sources.map((s) => s.content).join('')), tokensOut: count(text) };
  }
}
/** Any OpenAI-compatible endpoint (hosted or local e.g. Ollama/vLLM). Optional; not used in CI. */
export class OpenAICompatProvider implements LLMProvider {
  name = 'openai-compatible';
  constructor(public model = process.env.AI_MODEL ?? 'gpt-4o-mini', private base = process.env.AI_BASE_URL ?? '', private key = process.env.AI_API_KEY ?? '', private timeoutMs = Number(process.env.AI_TIMEOUT_MS ?? 15000)) {}
  async generate(i: GenInput): Promise<GenOutput> {
    const ctx = i.sources.map((s) => `[${s.ref}] ${s.title}: ${s.content}`).join('\n');
    let r: Response;
    try {
      r = await fetch(`${this.base}/chat/completions`, { method: 'POST', signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(i.signal ? [i.signal] : [])]),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
        body: JSON.stringify({ model: this.model, max_tokens: i.maxTokens, temperature: 0, messages: [{ role: 'system', content: i.system }, { role: 'user', content: `SOURCES:\n${ctx}\n\nQUESTION: ${i.question}` }] }) });
    } catch (e: any) { throw new ProviderError('TIMEOUT', e.name === 'TimeoutError' ? 'provider timeout' : 'provider unreachable'); }
    if (r.status === 429) throw new ProviderError('RATE_LIMITED', 'provider throttled');
    if (!r.ok) throw new ProviderError('UPSTREAM', `provider status ${r.status}`, r.status >= 500);
    const j: any = await r.json().catch(() => null);
    const text = j?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') throw new ProviderError('BAD_OUTPUT', 'provider returned no text', false);
    return { text, tokensIn: j.usage?.prompt_tokens ?? 0, tokensOut: j.usage?.completion_tokens ?? 0 };
  }
}
export const primaryProvider = (): LLMProvider => (process.env.AI_PROVIDER === 'openai' && process.env.AI_BASE_URL ? new OpenAICompatProvider() : new MockProvider());

/** Bounded retries with exponential backoff; non-retryable errors fail fast. */
export async function withRetry<T>(fn: () => Promise<T>, retries = 2, baseMs = 150): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await fn(); } catch (e: any) { if (n >= retries || e?.retryable === false) throw e; await new Promise((r) => setTimeout(r, baseMs * 2 ** n)); }
  }
}

const dir = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../prompts'), path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prompts')].find(fs.existsSync)!;
export function loadPrompt(idVersion: string) {
  const f = path.join(dir, `${idVersion}.json`);
  if (!/^[a-z]+\.v\d+$/.test(idVersion) || !fs.existsSync(f)) throw new Error(`unknown prompt ${idVersion}`);
  return JSON.parse(fs.readFileSync(f, 'utf8')) as { id: string; version: string; system: string; owner: string };
}

// Output guard: no diagnosis/treatment advice; citations must reference provided sources only.
const ADVICE = /\b(you should (take|stop|start|increase|decrease)|increase (the|your) dose|stop taking|you (probably )?have [a-z]+ (disease|cancer|infection)|i (diagnose|recommend (taking|treatment)))\b/i;
export function validateOutput(text: string, sources: Source[]) {
  const refs = new Set(sources.map((s) => s.ref));
  const cited = [...new Set([...text.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]))];
  const cleanText = text.replace(/\[(S\d+)\]/g, (m, r) => (refs.has(r) ? m : '')).slice(0, 2000);
  if (ADVICE.test(cleanText)) return { text: 'I can summarise records and hospital processes, but I cannot give diagnoses or treatment advice. Please consult the treating clinician.', citations: [], blocked: 'medical_advice' as const };
  return { text: cleanText, citations: cited.filter((c) => refs.has(c)), blocked: null };
}
