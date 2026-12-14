// Deterministic hashed bag-of-words embedding (no paid API). Same algorithm in analytics/app/pipeline.py.
import crypto from 'node:crypto';
export const EMBEDDING_VERSION = 'hashbow-64-v1';
export const DIM = 64;
const STOP = new Set('the and for are was were what when where which who how with from that this have has you your can not but all any our its they them their there into about show list tell give please'.split(' '));
export const tokens = (t: string) => (t.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.replace(/(ing|es|s)$/, ''));
export function embed(text: string): number[] {
  const v = new Array(DIM).fill(0);
  for (const w of tokens(text)) { const h = crypto.createHash('md5').update(w).digest(); v[h[0] % DIM] += h[1] & 1 ? 1 : -1; }
  const n = Math.hypot(...v) || 1; return v.map((x) => x / n);
}
export const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);
export function chunk(text: string, max = 400): string[] {
  const parts = text.split(/(?<=[.!?\n])\s+/); const out: string[] = []; let cur = '';
  for (const p of parts) { if ((cur + ' ' + p).length > max && cur) { out.push(cur.trim()); cur = p; } else cur += ' ' + p; }
  if (cur.trim()) out.push(cur.trim()); return out;
}
