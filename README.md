# MediCore – Hospital, Appointment & Patient Care Platform

Synthetic data only. Not for clinical use. Status of every brief item: `docs/COVERAGE_MATRIX.md`.

## Live URLs
- Web: https://medicore-web-fx8c.onrender.com
- API: https://medicore-api-h0e5.onrender.com (base `/api/v1`, wake with `/health` first)
- Analytics: https://medicore-analytics-frts.onrender.com (service-token protected)

## Documentation
| Doc | What |
|---|---|
| `docs/COVERAGE_MATRIX.md` | every brief item as Done / Mock / Not done, with proof |
| `docs/ARCHITECTURE.md` | architecture, ER, data-flow and sequence diagrams, access-control matrix |
| `docs/openapi.yaml` | OpenAPI 3.0.3 spec (all routes, examples, error codes) |
| `docs/postman.json` | Postman collection (import, set `password`, run login) |
| `docs/AI.md` | AI/agent endpoints, tool JSON schemas, safety controls, eval |
| `docs/RUNBOOK.md` | Render deploy notes, HTTPS, backup/restore, operations, incidents, limitations |
| `docs/test-reports/` | test run output (api, analytics, web) |

## Architecture
- `web/` Next.js App Router + TypeScript + Tailwind v4 + TanStack Query. `/api/*` is a same-origin proxy to the API (first-party cookies, no CORS in the browser).
- `api/` Node 22 + Express + `pg` (plain SQL, justified: explicit constraints like `EXCLUDE USING gist` are first-class), Zod validation, JWT access (15 min) + rotating refresh tokens with reuse detection.
- PostgreSQL 16 is the system of record. Migrations in `api/migrations`, applied in order with an advisory lock.

## Capstone design
- **No overlapping doctor appointments:** `appointments.no_doctor_overlap` is an `EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE status IN ('booked','checked_in')` constraint. The DB rejects the second of two concurrent inserts atomically, so there is no check-then-insert race. API maps it to `409 APPOINTMENT_CONFLICT`. Same for patients (`no_patient_overlap`). Retries are safe with `Idempotency-Key`.
- **Unauthorized access blocked:** `api/src/lib/access.ts` `assertPatientAccess()` checks tenant (other tenant = 404, no existence oracle), role purpose matrix (least privilege), record relationship (care team / appointment / encounter) and active `treatment` consent (latest consent row wins, history kept).
- **Every access audited:** each decision writes one row to `audit_logs` (allow or deny + reason + request id). The table is append-only (DB trigger blocks UPDATE/DELETE).
- Proof: `api/test/capstone.test.ts` (22 tests incl. 8 concurrent bookings → exactly one 201). Latest run: API 63/63 passed (`docs/test-reports/api.txt`).

## API (v1)
Full list in `docs/openapi.yaml`: auth, patients + consents, doctors/availability, appointments + waitlist, encounters, diagnoses, prescriptions, lab orders/results, billing, admin (audit, stats, flags, notifications), FHIR mock, AI, agent, MCP, analytics proxy. `GET /health`, `/ready`, `/metrics` at the root.
Errors: `{ "error": { "code", "message", "requestId", "details?" } }`. Lists: `?limit&offset` with `meta.total`.

## Prerequisites
Node 22, Python 3.12, PostgreSQL 16 (or Docker Desktop), Git. Copy `.env.example` to `.env` (never commit `.env`).

## Run / migrate / seed / test
Full Windows PowerShell steps: `RUN.md`. Short version:
- Everything in Docker: `docker compose up --build`
- API: `cd api; npm ci; npm run migrate; npm run seed; npm run dev` (http://localhost:4000)
- Web: `cd web; npm ci; npm run dev` (http://localhost:3000)
- Analytics: `cd analytics; pip install -r requirements.txt; uvicorn app.main:app --port 8000`
- Tests: `cd api; npm test` · `cd web; npm test` · `cd analytics; pytest -q` · AI eval: `cd api; npm run eval`

## Demo logins (synthetic)
Password for all: `Demo@1234`
- admin@medicore.test · reception@medicore.test · dr.mehta@medicore.test · dr.rao@medicore.test
- nurse.kaur@medicore.test · lab.singh@medicore.test · billing.das@medicore.test
- patient.asha@medicore.test · patient.rahul@medicore.test

## Deploy (Render)
Live deploy: three Render Docker web services (Root Directory `api`, `web`, `analytics`) + Neon Postgres (external URL with `?sslmode=require`). Run `npm run migrate` and `npm run seed` once against the Neon URL from your machine. `render.yaml` is an alternative Blueprint using Render Postgres. Details, env var names, HTTPS and backup/restore: `docs/RUNBOOK.md`.

## Known limitations
- Redis/BullMQ worker not deployed on Render free tier (inline outbox dispatcher used instead).
- Render free services sleep (first request slow).
- FHIR, email and SMS are Mock (local FHIR subset, sandbox outbox). AI uses a deterministic mock provider and hashed embeddings.
- Embeddings stored as `real[]` with cosine in code; pgvector column only if the host supports it.
- No break-glass emergency access; admin cannot read clinical records by design.
- Docker images built in CI only (not verified on the author's machine).
- Not done: PR template/CODEOWNERS/branch protection (A10), written incident simulation report (A15), Swagger UI route.
- Not run: HTTPS evidence capture, pg_dump/restore validation, CI run evidence attachment (procedures in `docs/RUNBOOK.md`).
