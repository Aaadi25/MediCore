# MediCore – Hospital, Appointment & Patient Care Platform

Synthetic data only. Not for clinical use. Status of every brief item: `docs/COVERAGE_MATRIX.md`.

## Architecture (phase 1)
- `web/` Next.js App Router + TypeScript + Tailwind v4 + TanStack Query. `/api/*` is a same-origin proxy to the API (first-party cookies, no CORS in the browser).
- `api/` Node 22 + Express + `pg` (plain SQL, justified: explicit constraints like `EXCLUDE USING gist` are first-class), Zod validation, JWT access (15 min) + rotating refresh tokens with reuse detection.
- PostgreSQL 16 is the system of record. Migrations in `api/migrations`, applied in order with an advisory lock.

## Capstone design
- **No overlapping doctor appointments:** `appointments.no_doctor_overlap` is an `EXCLUDE USING gist (doctor_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE status IN ('booked','checked_in')` constraint. The DB rejects the second of two concurrent inserts atomically, so there is no check-then-insert race. API maps it to `409 APPOINTMENT_CONFLICT`. Same for patients (`no_patient_overlap`). Retries are safe with `Idempotency-Key`.
- **Unauthorized access blocked:** `api/src/lib/access.ts` `assertPatientAccess()` checks tenant (other tenant = 404, no existence oracle), role purpose matrix (least privilege), record relationship (care team / appointment / encounter) and active `treatment` consent (latest consent row wins, history kept).
- **Every access audited:** each decision writes one row to `audit_logs` (allow or deny + reason + request id). The table is append-only (DB trigger blocks UPDATE/DELETE).
- Proof: `api/test/capstone.test.ts` (22 tests incl. 8 concurrent bookings → exactly one 201).

## API (v1)
`POST /api/v1/auth/login|refresh|logout`, `GET /auth/me`, `GET|POST /patients`, `GET /patients/:id`, `GET /patients/:id/record`, `GET|POST /patients/:id/consents`, `GET /doctors`, `GET /doctors/:id/availability?date=`, `GET|POST /appointments`, `POST /appointments/:id/status`, `GET /admin/audit`, `GET /admin/stats`, `GET /health`, `GET /ready`, `GET /metrics`.
Errors: `{ "error": { "code", "message", "requestId", "details?" } }`. Lists: `?limit&offset` with `meta.total`.

## Run / test
See `RUN.md` (Windows PowerShell).

## Deploy (Render)
Render → New → Blueprint → pick this repo → Apply. `render.yaml` creates `medicore-db` (private, free), `medicore-api`, `medicore-web`. If Render gives a different URL than `medicore-web.onrender.com` / `medicore-api.onrender.com`, update `CORS_ORIGIN`, `APP_URL` (api) and `API_URL` (web).

## Known limitations (phase 1)
- Redis/BullMQ worker not deployed on Render free tier.
- No break-glass emergency access; admin cannot read clinical records by design.
- Docker images built in CI only (not verified on the author's machine in phase 1).
