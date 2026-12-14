const env = process.env;
const prod = env.NODE_ENV === 'production';
if (prod && (!env.JWT_SECRET || env.JWT_SECRET.length < 32)) throw new Error('JWT_SECRET must be set (>=32 chars) in production');
export const config = {
  prod,
  secureCookies: prod && env.COOKIE_INSECURE !== 'true',
  port: Number(env.PORT ?? 4000),
  databaseUrl: env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/medicore',
  jwtSecret: env.JWT_SECRET ?? 'dev-only-secret-change-me-dev-only-secret',
  accessTtlSec: 15 * 60,
  refreshTtlDays: 7,
  corsOrigins: (env.CORS_ORIGIN ?? 'http://localhost:3000').split(',').map((s) => s.trim()).filter(Boolean),
  appUrl: env.APP_URL ?? 'http://localhost:3000',
  analyticsUrl: env.ANALYTICS_URL ?? 'http://localhost:8000',
  aiEnabled: (env.AI_ENABLED ?? 'true') === 'true',
  aiProvider: env.AI_PROVIDER ?? 'mock',
  seedDemo: (env.SEED_DEMO ?? 'true') === 'true',
};
