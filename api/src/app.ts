import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import { pool } from './db.js';
import { config } from './config.js';
import { log } from './lib/log.js';
import { errorHandler, ApiError } from './lib/http.js';
import { authenticate, csrfGuard } from './lib/auth.js';
import { inc, observe, render } from './lib/metrics.js';
import { auth } from './routes/auth.js';
import { patients } from './routes/patients.js';
import { appointments, doctors } from './routes/appointments.js';
import { admin } from './routes/admin.js';
import { clinical } from './routes/clinical.js';
import { billing } from './routes/billing.js';
import { fhir } from './routes/fhir.js';
import { ai } from './routes/ai.js';
import { agent, mcp } from './routes/agent.js';
import { analytics } from './routes/analytics.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req, res, next) => {
    // Request/correlation id: accept a sane inbound one, else generate
    const inbound = req.header('x-request-id');
    req.id = inbound && /^[\w-]{8,64}$/.test(inbound) ? inbound : crypto.randomUUID();
    res.setHeader('x-request-id', req.id);
    const t0 = performance.now();
    res.on('finish', () => {
      const ms = performance.now() - t0;
      inc('http_requests_total', `status="${res.statusCode}"`); observe('http_request', ms);
      if (req.path !== '/health') log.info({ requestId: req.id, method: req.method, path: req.route?.path ?? req.path, status: res.statusCode, ms: Math.round(ms), user: req.user?.id, role: req.user?.role }, 'http');
    });
    next();
  });
  app.use((req, res, next) => {
    const o = req.headers.origin;
    if (o && config.corsOrigins.includes(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Access-Control-Allow-Credentials', 'true'); res.setHeader('Vary', 'Origin'); }
    if (req.method === 'OPTIONS') { res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, idempotency-key, x-request-id'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE'); return res.sendStatus(204); }
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'medicore-api', version: process.env.APP_VERSION ?? 'dev' }));
  app.get('/ready', async (_req, res) => {
    try { await pool.query('SELECT 1'); res.json({ status: 'ready', db: 'up' }); }
    catch { res.status(503).json({ status: 'not_ready', db: 'down' }); }
  });
  app.get('/metrics', (_req, res) => res.type('text/plain').send(render()));

  const v1 = express.Router();
  v1.use(csrfGuard);
  v1.use('/auth', auth);
  v1.use(authenticate);
  v1.use('/patients', patients);
  v1.use('/appointments', appointments);
  v1.use('/doctors', doctors);
  v1.use('/admin', admin);
  v1.use('/', clinical);
  v1.use('/billing', billing);
  v1.use('/fhir', fhir);
  v1.use('/ai', ai);
  v1.use('/agent', agent);
  v1.use('/mcp', mcp);
  v1.use('/analytics', analytics);
  app.use('/api/v1', v1);
  app.use((req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Route not found')));
  app.use(errorHandler);
  return app;
}
