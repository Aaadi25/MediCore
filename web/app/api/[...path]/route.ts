// Same-origin BFF proxy: browser -> Next (/api/*) -> Express API. Keeps auth cookies first-party (no third-party cookie issues).
import type { NextRequest } from 'next/server';
export const dynamic = 'force-dynamic';
const API = (process.env.API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const PASS = ['content-type', 'cookie', 'authorization', 'idempotency-key', 'origin', 'x-request-id', 'accept'];
const DROP = ['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding', 'connection'];

async function handler(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const headers = new Headers();
  for (const h of PASS) { const v = req.headers.get(h); if (v) headers.set(h, v); }
  headers.set('x-forwarded-host', req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '');
  const fwdFor = req.headers.get('x-forwarded-for'); if (fwdFor) headers.set('x-forwarded-for', fwdFor);
  try {
    const r = await fetch(`${API}/api/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`, {
      method: req.method, headers, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(65_000),
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
    });
    const out = new Headers();
    r.headers.forEach((v, k) => { if (!DROP.includes(k)) out.set(k, v); });
    for (const c of r.headers.getSetCookie()) out.append('set-cookie', c);
    return new Response(r.body, { status: r.status, headers: out });
  } catch {
    return Response.json({ error: { code: 'API_UNAVAILABLE', message: 'The API is waking up or unavailable. Please retry in a few seconds.' } }, { status: 503 });
  }
}
export { handler as GET, handler as POST, handler as PATCH, handler as PUT, handler as DELETE };
