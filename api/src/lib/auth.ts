import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { ApiError } from './http.js';

export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_tech' | 'billing' | 'admin';
export interface AuthUser { id: string; role: Role; tenantId: string; name: string }
declare global { namespace Express { interface Request { user?: AuthUser; id: string } } }

export const signAccess = (u: AuthUser) => jwt.sign({ sub: u.id, role: u.role, tid: u.tenantId, name: u.name }, config.jwtSecret, { expiresIn: config.accessTtlSec, issuer: 'medicore' });
export const newRefresh = () => crypto.randomBytes(32).toString('base64url');
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export const cookieOpts = (maxAgeMs: number, path = '/') => ({ httpOnly: true, secure: config.secureCookies, sameSite: 'lax' as const, maxAge: maxAgeMs, path });

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const h = req.headers.authorization;
  const token = h?.startsWith('Bearer ') ? h.slice(7) : req.cookies?.mc_at;
  if (!token) return next(new ApiError(401, 'UNAUTHENTICATED', 'Login required'));
  try {
    const p = jwt.verify(token, config.jwtSecret, { issuer: 'medicore' }) as any;
    req.user = { id: p.sub, role: p.role, tenantId: p.tid, name: p.name };
    next();
  } catch { next(new ApiError(401, 'TOKEN_INVALID', 'Session expired, please log in again')); }
}
export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : next(new ApiError(403, 'FORBIDDEN', 'Your role cannot perform this action'));

// CSRF: cookie-authenticated state-changing requests must come from our own origin.
// Behind Render/Next proxy the real host is in x-forwarded-host.
export function csrfGuard(req: Request, _res: Response, next: NextFunction) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.headers.authorization) return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // non-browser clients (Postman, curl) send no Origin; browsers always do on POST
  let host: string;
  try { host = new URL(origin).host; } catch { return next(new ApiError(403, 'CSRF', 'Bad origin')); }
  const fwd = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
  const allowed = host === fwd || config.corsOrigins.some((o) => { try { return new URL(o).host === host; } catch { return false; } });
  return allowed ? next() : next(new ApiError(403, 'CSRF', 'Cross-site request blocked'));
}
