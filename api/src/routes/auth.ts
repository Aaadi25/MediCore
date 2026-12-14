import { Router } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q, tx } from '../db.js';
import { config } from '../config.js';
import { ah, ApiError, ok, parse } from '../lib/http.js';
import { authenticate, cookieOpts, newRefresh, sha256, signAccess, type AuthUser } from '../lib/auth.js';
import { audit } from '../lib/access.js';

export const auth = Router();
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: process.env.NODE_ENV === 'test' ? 1000 : 20, standardHeaders: true, legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many login attempts, try later', requestId: req.id } }) });
const RT_PATH = '/api/v1/auth';

async function issue(res: any, u: AuthUser, family: string = crypto.randomUUID(), db: { query: typeof q } = { query: q }) {
  const rt = newRefresh();
  await db.query(`INSERT INTO refresh_tokens (user_id, token_hash, family, expires_at) VALUES ($1,$2,$3, now() + interval '${config.refreshTtlDays} days')`, [u.id, sha256(rt), family]);
  const at = signAccess(u);
  res.cookie('mc_at', at, cookieOpts(config.accessTtlSec * 1000));
  res.cookie('mc_rt', rt, cookieOpts(config.refreshTtlDays * 864e5, RT_PATH));
  return at;
}
const toUser = (r: any): AuthUser => ({ id: r.id, role: r.role, tenantId: r.tenant_id, name: r.full_name });

auth.post('/login', loginLimiter, ah(async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }), req.body);
  const r = (await q(`SELECT * FROM users WHERE email=$1`, [email.toLowerCase()])).rows[0];
  const valid = r && r.active && (await bcrypt.compare(password, r.password_hash));
  if (!valid) {
    await audit(req, { action: 'auth:login', resourceType: 'user', resourceId: r?.id, decision: 'deny', reason: 'bad_credentials' });
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  const u = toUser(r); req.user = u;
  const accessToken = await issue(res, u);
  await audit(req, { action: 'auth:login', resourceType: 'user', resourceId: u.id, decision: 'allow' });
  ok(res, { user: { id: u.id, role: u.role, name: u.name, email: r.email }, accessToken, expiresIn: config.accessTtlSec });
}));

// Rotating refresh tokens; reuse of an old token revokes the whole family (theft detection).
auth.post('/refresh', ah(async (req, res) => {
  const rt = req.cookies?.mc_rt ?? req.body?.refreshToken;
  if (!rt) throw new ApiError(401, 'UNAUTHENTICATED', 'No refresh token');
  const result = await tx(async (c) => {
    const t = (await c.query(`SELECT t.*, u.role, u.tenant_id, u.full_name, u.active FROM refresh_tokens t JOIN users u ON u.id=t.user_id WHERE token_hash=$1 FOR UPDATE`, [sha256(String(rt))])).rows[0];
    if (!t) return { err: 'TOKEN_INVALID' };
    if (t.revoked_at) { await c.query(`UPDATE refresh_tokens SET revoked_at=now() WHERE family=$1 AND revoked_at IS NULL`, [t.family]); return { err: 'TOKEN_REUSED' }; }
    if (new Date(t.expires_at) < new Date() || !t.active) return { err: 'TOKEN_EXPIRED' };
    await c.query(`UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1`, [t.id]);
    const u = toUser({ id: t.user_id, role: t.role, tenant_id: t.tenant_id, full_name: t.full_name });
    const accessToken = await issue(res, u, t.family, c as any);
    return { u, accessToken };
  });
  if ('err' in result) throw new ApiError(401, result.err!, 'Session is no longer valid, please log in again');
  ok(res, { accessToken: result.accessToken, expiresIn: config.accessTtlSec });
}));

auth.post('/logout', ah(async (req, res) => {
  const rt = req.cookies?.mc_rt;
  if (rt) await q(`UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL`, [sha256(rt)]);
  res.clearCookie('mc_at', { path: '/' }); res.clearCookie('mc_rt', { path: RT_PATH });
  ok(res, { loggedOut: true });
}));

auth.get('/me', authenticate, ah(async (req, res) => {
  const r = (await q(`SELECT u.id, u.email, u.role, u.full_name AS name, u.timezone, t.name AS tenant, p.id AS patient_id
                      FROM users u JOIN tenants t ON t.id=u.tenant_id LEFT JOIN patients p ON p.user_id=u.id WHERE u.id=$1 AND u.active`, [req.user!.id])).rows[0];
  if (!r) throw new ApiError(401, 'UNAUTHENTICATED', 'User disabled');
  ok(res, r);
}));
