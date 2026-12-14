# MediCore Coverage Matrix

Last updated 2026-12-14. Test results (from `docs/test-reports/`): API 63/63 passed, analytics 16 passed, web 4 passed. Anything not executed is marked Not run.

Status: Done / Mock / Not done. "Target" = what we will honestly deliver. "Now" = current state. Proof = repo path / test.

| # | Brief item | Target | Phase | Now | Proof |
|---|---|---|---|---|---|
| A01 | Role-based frontend (patient, doctor, receptionist, nurse, lab, billing, admin) | Done | 1-2 | Done | `web/app/(app)/dashboard`, RBAC from `/auth/me` |
| A01-AI | AI-assisted UX: streaming assistant, sources, feedback, cancel, history, works when AI off | Done (mock provider) | 2 | Done (mock provider) | `web/components/Assistant.tsx` |
| A02 | Backend APIs: patients, schedules, appointments, encounters, prescriptions, lab orders/results, billing, consent + audit hooks | Done | 1-2 | Done | `api/src/routes/*`, `api/test/*.test.ts` |
| A02-AI | LLM-backed API: provider-agnostic, versioned prompts, structured I/O, timeouts, retries, correlation IDs, metadata persisted | Done (mock provider) | 2 | Done (mock; OpenAI-compatible optional) | `api/src/ai/*`, table `ai_requests` |
| A03 | Clinical relational DB (all entities, constraints, indexes, migrations) | Done | 1 | Done | `api/migrations/*.sql` |
| A03-AI | AI-ready data model: chunks, embedding version, access scope, retention, re-index | Done (pgvector if host has it, else real[] + cosine in code) | 2 | Done (real[] + cosine in code; pgvector column if host has it) | `doc_chunks` table, `api/src/ai/retrieval.ts` |
| A04 | Security: RBAC, record-level auth, consent, secure sessions, audit, IDOR protection | Done | 1 | Done | `api/src/lib/access.ts`, `api/test/capstone.test.ts`, `api/test/auth.test.ts` |
| A04-AI | AI security: prompt injection, exfiltration, output escaping, rate limits, tool allowlist, human approval | Done (thin) | 2 | Done | `api/test/ai.test.ts` |
| A05 | Python data processing: lab/appointment datasets, units validation, reports, malformed values, benchmark | Done | 2 | Done | `analytics/app/processing.py`, `analytics/tests` |
| A05-AI | Python AI pipeline: ingest, normalize, dedupe, chunk, embed, idempotent resumable batches, sample dataset + provenance | Done (thin) | 2 | Done | `analytics/app/pipeline.py` |
| A06 | FastAPI analytics: utilization, wait-time, lab turnaround, population; no diagnosis/treatment | Done | 2 | Done | `analytics/app/main.py` |
| A06-AI | FastAPI model/retrieval service: Pydantic, health/ready, DI, concurrency, timeouts, rate limit, fallback, confidence | Done (mock model) | 2 | Done (mock triage classifier) | `analytics/app/main.py` (`/v1/ai/triage`) |
| A07 | Workflow engine: availability, time zones, conflicts, cancel, waitlist, encounter lifecycle, Rx/lab transitions | Done (thin) | 1-2 | Done | `api/src/routes/appointments.ts`, state machines |
| A07-AI | Stateful agent: typed state graph, bounded steps, checkpoints, per-step perms, HITL approval, idempotency | Done (own state machine, LangGraph-equivalent) | 2 | Done | `api/src/agent/*`, table `agent_runs` |
| A08 | FHIR Patient/Appointment/Encounter/Observation + email/SMS sandbox | Mock (local FHIR mock + sandbox outbox) | 2 | Mock | `api/src/routes/fhir.ts`, `notifications` table |
| A08-AI | Tool calling + MCP adapter: ≥2 tools, JSON schemas, scopes, read vs write, idempotency, audit | Done (MCP-compatible JSON-RPC adapter) | 2 | Done | `api/src/agent/tools.ts`, `/mcp` |
| A09 | Docker: UI, API, analytics, DB, worker; private DB, non-root, healthchecks, volumes | Done | 1 | Done (not built locally; CI builds) | `docker-compose.yml`, `*/Dockerfile` |
| A09-AI | Containerized AI runtime: externalized provider/model/flags, mock provider | Done | 2 | Done | `.env.example`, compose |
| A10 | Git review: protected branches, PR template, CODEOWNERS, migration/access-control review | Done (files) + you enable branch protection | 3 | Not done (no PR template / CODEOWNERS in repo) | — |
| A10-AI | Versioned prompts/agents with owners, rationale, eval command, rollback | Done | 2 | Partial (versioned prompts + eval + rollback flag) | `api/prompts/*.json`, `npm run eval` |
| A11 | CI/CD: tests, lint, dependency scan, container build, migration check, staging + approval release | Done (staging = Render deploy hook, approval = GH environment) | 1-3 | Done (workflow written; CI run evidence Not attached) | `.github/workflows/ci.yml` |
| A11-AI | AI quality gates: mocked model tests, eval suite with thresholds, blocks release | Done | 2-3 | Done (Not run in CI yet; local eval passed) | CI job `eval` |
| A12 | Privacy/workflow tests: collisions, roles, consent change, invalid Rx, missing lab data, audit, cross-patient | Done | 1-2 | Done | `api/test/*` |
| A12-AI | AI eval harness: golden dataset, groundedness, injection, tool failures, rubric | Done (small) | 2 | Done (13 cases) | `api/eval/golden.v1.json`, `api/eval/run.ts`, `docs/AI.md` §8 |
| A13 | API docs: OpenAPI + Postman with examples and errors | Done | 3 | Done (OpenAPI 3.0.3, validated with openapi-spec-validator; Postman 57 requests generated from it; no `/docs` Swagger UI route) | `docs/openapi.yaml`, `docs/postman.json` |
| A13-AI | AI/tool API docs, tool JSON schemas, sequence diagram | Done | 3 | Done | `docs/AI.md` (endpoints, 4 tool JSON schemas, state graph, 2 sequence diagrams) |
| A14 | Secure deployment: HTTPS, secrets, backups, restore validation, audit retention, monitoring, contacts | Done on Render (HTTPS auto); backup/restore via pg_dump evidence | 1-3 | Partial (deployed on Render with HTTPS; secrets in Render env; Neon DB TLS; monitoring via /health /ready /metrics; HTTPS evidence capture and pg_dump/restore Not run) | https://medicore-web-fx8c.onrender.com, `docs/RUNBOOK.md` |
| A14-AI | AI observability: latency, errors, tokens/cost, fallback, flags, rollback, budgets | Done (`/metrics`) | 2 | Partial (/metrics, /ai/usage, flags) | `api/src/lib/metrics.ts` |
| A15 | Incident simulation (5 scenarios) + report | Done (docs + regression tests) | 3 | Not done (short playbooks only, no simulation report) | `docs/RUNBOOK.md` §5 |
| A15-AI | Agentic incident: provider outage, runaway tool calls, kill switch, rollback, report | Done | 3 | Partial (kill switch, fallback, step limit, tests; no written incident report) | `api/test/ai.test.ts`, `docs/RUNBOOK.md` §5 |
| Capstone | No overlapping doctor appointments (incl. concurrent), no unauthorized access, all access audited + consent-aware | Done | 1 | Done (22 tests incl. 8 concurrent bookings) | DB EXCLUDE constraint, `api/test/capstone.test.ts`, `docs/test-reports/api.txt` |
| S8 | Non-functional: security, reliability, performance, a11y, maintainability, observability, integrity | Done (thin) | 1-3 | Partial | `docs/ARCHITECTURE.md`, `docs/RUNBOOK.md` |
| S9 | Submission package (repo, URLs, README, diagrams, OpenAPI, Postman, tests report, Docker, CI evidence, deploy/HTTPS/backup evidence, demo, limitations) | Done | 3 | Partial (README, diagrams, OpenAPI, Postman, test reports, Docker, CI file, deploy notes, limitations done; CI run evidence, HTTPS/backup evidence, demo video pending) | `README.md`, `docs/` |
| Infra | Redis/BullMQ worker | Done locally (compose); Not deployed on Render (known limitation) | 2 | Done locally (compose); not on Render (inline outbox dispatcher used) | `api/src/worker.ts` |


Diagrams: `docs/ARCHITECTURE.md`. Deploy/HTTPS/backup: `docs/RUNBOOK.md`. Embeddings: `real[]` + cosine in code; pgvector column only if the host has the extension.
