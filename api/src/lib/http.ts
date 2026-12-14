import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { log } from './log.js';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); }
}
export const ah = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler => (req, res, next) => { fn(req, res, next).catch(next); };
export const parse = <S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> => {
  const r = schema.safeParse(data);
  if (!r.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid input', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
};
export const ok = (res: Response, data: unknown, status = 200, meta?: unknown) => res.status(status).json(meta ? { data, meta } : { data });
export const page = (query: any) => {
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
  const offset = Math.max(Number(query.offset) || 0, 0);
  return { limit, offset };
};
// Postgres error code -> safe API error
const PG: Record<string, [number, string, string]> = {
  '23P01': [409, 'APPOINTMENT_CONFLICT', 'Time slot overlaps an existing appointment'],
  '23505': [409, 'DUPLICATE', 'Resource already exists'],
  '23514': [400, 'CONSTRAINT_VIOLATION', 'Value violates a business rule'],
  '23503': [400, 'INVALID_REFERENCE', 'Referenced resource does not exist'],
  '22P02': [400, 'VALIDATION_ERROR', 'Malformed identifier or value'],
};
export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  const requestId = (req as any).id;
  let e: ApiError;
  if (err instanceof ApiError) e = err;
  else if (err instanceof ZodError) e = new ApiError(400, 'VALIDATION_ERROR', 'Invalid input');
  else if (err?.type === 'entity.parse.failed') e = new ApiError(400, 'MALFORMED_JSON', 'Request body is not valid JSON');
  else if (err?.code && PG[err.code]) { const [s, c, m] = PG[err.code]; e = new ApiError(s, c, m, err.constraint ? { constraint: err.constraint } : undefined); }
  else if (err?.code === 'ECONNREFUSED' || err?.code === '57P01' || /timeout/i.test(err?.message ?? '')) e = new ApiError(503, 'DEPENDENCY_UNAVAILABLE', 'A dependency is temporarily unavailable');
  else e = new ApiError(500, 'INTERNAL', 'Unexpected error');
  if (e.status >= 500) log.error({ requestId, err: { message: err?.message, code: err?.code } }, 'request failed');
  res.status(e.status).json({ error: { code: e.code, message: e.message, requestId, ...(e.details ? { details: e.details } : {}) } });
}
