# MediCore Runbook (deploy, HTTPS, backup/restore, operations)

Never commit secrets. All secrets live only in Render environment variables.

## 1. Live deployment (Render free tier)

| Service | URL | Render Root Directory |
|---|---|---|
| Web (Next.js) | https://medicore-web-fx8c.onrender.com | `web` |
| API (Express) | https://medicore-api-h0e5.onrender.com (base `/api/v1`) | `api` |
| Analytics (FastAPI) | https://medicore-analytics-frts.onrender.com | `analytics` |
| Database | Neon PostgreSQL (external) | n/a |
| Redis + BullMQ worker | **Not deployed** (known limitation) | n/a |

Each service is a separate Render Web Service (runtime Docker), one per Docker folder. `render.yaml` in the repo is a Blueprint for the same layout with a Render Postgres; the live deploy instead uses Neon.

### Environment variables (names only)
- **api:** `DATABASE_URL` (Neon external URL with `?sslmode=require`), `JWT_SECRET`, `NODE_ENV=production`, `CORS_ORIGIN` and `APP_URL` = web URL, `ANALYTICS_URL` = analytics URL, `SERVICE_TOKEN`, `AI_ENABLED`, `AI_PROVIDER=mock`.
- **analytics:** `DATABASE_URL` (same, `sslmode=require`), `SERVICE_TOKEN` (same value as api).
- **web:** `API_URL` = API URL.

### Deploy / redeploy
1. `git push` to `main` → Render auto-deploys each service.
2. Migrations + seed run against Neon (see README).
3. Free services sleep: open `https://medicore-api-h0e5.onrender.com/health` and the analytics `/health` first, wait for `{"status":"ok"}` (up to ~1 min).
4. Smoke test: log in on the web URL with a demo user, open Appointments.

### Deploy notes / gotchas (seen in practice)
- Outside a Render Project the DB must be the **external** URL with `?sslmode=require`.
- `CORS_ORIGIN` / `APP_URL` must be the exact web URL, else login is blocked.
- Behind Render's proxy the CSRF origin check uses `x-forwarded-host` (`api/src/lib/auth.ts` `csrfGuard`; web BFF sets it in `web/app/api/[...path]/route.ts`).
- Cookies are `httpOnly`, `secure` in production, `sameSite=lax`, first-party via the web BFF proxy.

## 2. HTTPS evidence

Render terminates TLS with managed certificates for every `*.onrender.com` service; plain HTTP is redirected to HTTPS. The database is not exposed by the app: only api and analytics connect to it, over TLS (`sslmode=require`).

How to capture evidence (Git Bash):
```bash
curl -sI https://medicore-api-h0e5.onrender.com/health | head -5
curl -sI http://medicore-web-fx8c.onrender.com/login | head -3     # expect 301/308 to https
curl -sv https://medicore-web-fx8c.onrender.com/login -o /dev/null 2>&1 | grep -iE "SSL connection|subject:|issuer:|expire"
```
Save output to `docs/evidence/https.txt` and take a browser screenshot of the padlock/certificate.

**Status:** evidence capture **Not run** by the author's build environment (its network cannot reach onrender.com). Paste real output above when run.

## 3. Backup and restore

Neon keeps automatic point-in-time history (free tier has a limited window). Logical backup procedure:

```bash
# Backup (Git Bash; DATABASE_URL set in your shell only, never committed)
pg_dump "$DATABASE_URL" --format=custom --no-owner --file=medicore_$(date +%F).dump

# Restore validation into a scratch DB (local Docker Postgres)
docker run -d --name mc-restore -e POSTGRES_PASSWORD=restore -p 5433:5432 postgres:16
pg_restore --no-owner --dbname="postgresql://postgres:restore@localhost:5433/postgres" medicore_$(date +%F).dump

# Validate: row counts match and constraints exist
psql "postgresql://postgres:restore@localhost:5433/postgres" -c "SELECT (SELECT count(*) FROM patients) p, (SELECT count(*) FROM appointments) a, (SELECT count(*) FROM audit_logs) audit;"
psql "postgresql://postgres:restore@localhost:5433/postgres" -c "SELECT conname FROM pg_constraint WHERE conname='no_doctor_overlap';"
```
Compare counts with the same query on the live DB. Targets: RPO 24 h (daily dump) + Neon history; RTO < 1 h.

**Status:** backup and restore **Not run** yet. Record date, file size and the two count outputs here when executed.

## 4. Operations

| Check | How |
|---|---|
| Liveness | `GET /health` (api, analytics) |
| Readiness (DB) | `GET /ready` → `503` if DB down |
| Metrics | `GET /metrics` (HTTP status counts, latency, AI requests/errors/fallbacks/tokens, tool calls, agent steps, notifications) |
| Logs | Render → service → Logs. JSON logs with `requestId`; clinical content and AI text are never logged |
| Audit | `GET /api/v1/admin/audit?decision=deny` (admin); `audit_logs` is append-only (DB trigger) |
| AI usage/budget | `GET /api/v1/ai/usage` (admin) |

**Audit retention:** audit rows are never updated or deleted by the app (trigger). Archival policy (e.g. 7 years) is documented only; no automated archival job (limitation).

## 5. Incident playbooks (short)

| Incident | Detect | Contain | Recover |
|---|---|---|---|
| AI provider outage | `ai_provider_errors_total`, 503 `AI_UNAVAILABLE` | automatic mock fallback; or `POST /admin/flags {"ai":false}` | re-enable flag after provider healthy |
| Bad prompt release | `/ai/usage` down-votes, eval failures | `POST /admin/flags {"promptVersion":"assistant.v1"}` | fix prompt, `npm run eval`, redeploy |
| Runaway agent | `agent_steps_total` spike, runs `escalated` | `POST /admin/flags {"agent":false}`; `MAX_STEPS=10` per run | review `agent_runs.state.trace`, cancel via `cancel_appointment` |
| Double booking attempt | 409 `APPOINTMENT_CONFLICT` | DB EXCLUDE constraint (cannot happen) | none needed |
| Unauthorized access attempt | `audit_logs` deny spike, `/admin/stats.denied_7d` | 403/404 already returned | review actor; disable user (`users.active=false`) |
| Notification failures | `notifications.status='failed'`, `failed_jobs` | sandbox only | `POST /admin/notifications/{id}/retry` |
| API asleep / analytics down | `ANALYTICS_UNAVAILABLE` 503 | core features unaffected | hit `/health`, wait |

Note: flags are in-memory (single instance); a restart resets them to env values. A full incident simulation report (`docs/INCIDENTS.md`) is **Not done**.

## 6. Contacts (synthetic)
On-call: project author (GitHub repo owner). Escalation: tech lead (placeholder). No real contacts are stored in this repo.

## 7. Known limitations (Section 9)
- Redis/BullMQ worker not deployed on Render; an in-process outbox dispatcher sends sandbox notifications instead.
- Render free services sleep; first request can take up to ~1 min.
- FHIR is a local mock; email/SMS are a sandbox outbox (Mock).
- AI uses a deterministic mock provider and hashed embeddings, not a real model.
- pgvector column added only if the host has the extension; ranking always uses `real[]` + cosine in code.
- Feature flags are in-memory per instance.
- No break-glass emergency access; admin cannot read clinical notes.
- Branch protection, PR template and CODEOWNERS not added (A10 Not done).
- HTTPS and backup/restore evidence: procedure documented, execution Not run (see sections 2 and 3).
