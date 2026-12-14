// Proxy to the FastAPI analytics service with timeout + bounded retry; role-gated. No diagnosis/treatment output.
import { Router } from 'express';
import { config } from '../config.js';
import { ah, ApiError } from '../lib/http.js';
import { requireRole } from '../lib/auth.js';
import { withRetry } from '../ai/provider.js';

export const analytics = Router();
analytics.get('/:report(utilization|wait-times|lab-turnaround|population)', requireRole('admin', 'receptionist', 'doctor'), ah(async (req, res) => {
  const url = `${config.analyticsUrl}/v1/${req.params.report}?tenant_id=${encodeURIComponent(req.user!.tenantId)}&days=${Math.min(Number(req.query.days) || 14, 90)}`;
  try {
    const r = await withRetry(async () => { const x = await fetch(url, { headers: { 'x-service-token': process.env.SERVICE_TOKEN ?? 'dev-service-token', 'x-request-id': req.id }, signal: AbortSignal.timeout(8000) }); if (x.status >= 500) throw new Error('upstream'); return x; }, 1);
    res.status(r.status).json(await r.json());
  } catch { throw new ApiError(503, 'ANALYTICS_UNAVAILABLE', 'Analytics service is unavailable (it may be waking up). Core features are unaffected.'); }
}));
