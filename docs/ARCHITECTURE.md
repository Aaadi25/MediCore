# MediCore Architecture

All diagrams are derived from the code in this repo (`docker-compose.yml`, `render.yaml`, `api/src/app.ts`, `api/migrations/001_init.sql`, `002_pgvector_optional.sql`). Synthetic data only.

## 1. System architecture

```mermaid
flowchart LR
  B[Browser<br/>role-based UI] -->|HTTPS| W[web<br/>Next.js App Router<br/>BFF proxy /api/*]
  W -->|HTTPS + x-forwarded-host| A[api<br/>Node 22 + Express<br/>RBAC, consent, audit]
  A -->|SQL, TLS| DB[(PostgreSQL 16<br/>system of record<br/>+ doc_chunks)]
  A -->|x-service-token, 8s timeout, 1 retry| P[analytics<br/>FastAPI + Pydantic]
  P -->|read-only SQL| DB
  A -.->|BullMQ enqueue<br/>local compose only| R[(Redis 7)]
  R -.-> K[worker<br/>notifications]
  K -.-> DB
  A -->|inline outbox dispatcher<br/>when no REDIS_URL| N[Email/SMS sandbox<br/>MOCK]
  A --> M[Mock LLM provider<br/>deterministic]
  A --> F[FHIR R4 mock<br/>/api/v1/fhir]
```

| Service | Local (docker compose) | Render (live) |
|---|---|---|
| web | `:3000`, network `frontend` | https://medicore-web-fx8c.onrender.com |
| api | `:4000`, networks `frontend` + `backend` | https://medicore-api-h0e5.onrender.com |
| analytics | `backend` only | https://medicore-analytics-frts.onrender.com (protected by `x-service-token`) |
| db | `backend` only (`internal: true`, no host port) | Neon Postgres, TLS `sslmode=require` |
| redis + worker | `backend` only | **Not deployed** (known limitation; inline dispatcher used instead) |

All Dockerfiles run as non-root (`USER node` / `USER app`) and define a `HEALTHCHECK`.

## 2. ER diagram (from `api/migrations/001_init.sql`)

```mermaid
erDiagram
  tenants ||--o{ departments : has
  tenants ||--o{ users : has
  tenants ||--o{ patients : has
  departments ||--o{ users : groups
  users ||--o{ refresh_tokens : owns
  users |o--o| patients : "portal login (user_id)"
  patients ||--o{ care_team : ""
  users ||--o{ care_team : ""
  users ||--o{ provider_schedules : "doctor schedule"
  patients ||--o{ appointments : books
  users ||--o{ appointments : "doctor_id / created_by"
  patients ||--o{ waitlist : joins
  appointments |o--o| encounters : "appointment_id UNIQUE"
  patients ||--o{ encounters : ""
  encounters ||--o{ diagnoses : ""
  encounters ||--o{ prescriptions : ""
  encounters ||--o{ lab_orders : ""
  lab_orders ||--o| lab_results : "UNIQUE"
  patients ||--o{ invoices : billed
  encounters |o--o{ invoices : ""
  invoices ||--o{ payments : ""
  patients ||--o{ consents : "history, latest wins"
  tenants ||--o{ documents : ""
  patients |o--o{ documents : "NULL = policy doc"
  documents ||--o{ doc_chunks : "ON DELETE CASCADE"
  users ||--o{ agent_runs : starts

  appointments {
    uuid id PK
    uuid doctor_id FK
    uuid patient_id FK
    timestamptz starts_at
    timestamptz ends_at
    text status "booked|checked_in|completed|cancelled|no_show"
    text idempotency_key UK
    exclude no_doctor_overlap "gist tstzrange && WHERE active"
    exclude no_patient_overlap "gist tstzrange && WHERE active"
  }
  consents {
    uuid patient_id FK
    text scope "treatment|data_sharing|ai_processing|notifications"
    text status "granted|revoked"
    timestamptz created_at "clock_timestamp()"
  }
  audit_logs {
    bigserial id PK
    uuid actor_id
    text action
    uuid patient_id
    text decision "allow|deny"
    text reason
    text request_id
    trigger audit_no_update "append-only"
  }
  documents {
    text access_roles "text[]"
    text status "active|revoked|deleted"
    text content_hash
    date retention_until
    int version
  }
  doc_chunks {
    uuid tenant_id
    uuid patient_id
    text access_roles "text[]"
    real embedding "real[] (64 dims)"
    text embedding_version "hashbow-64-v1"
  }
```

Standalone tables (no FK): `audit_logs` (append-only trigger), `notifications` (outbox, `idempotency_key UNIQUE`), `failed_jobs` (dead letters), `ai_requests` (AI metadata only, never prompt/answer text).

Key constraints: `no_doctor_overlap` / `no_patient_overlap` (`EXCLUDE USING gist`, needs `btree_gist`), `CHECK` on every status/enum column, `ends_at > starts_at` and max 4 h, `dob <= current_date`, `amount_cents >= 0`, `duration_days 1..365`, `lab_results.lab_order_id UNIQUE`, `encounters.appointment_id UNIQUE`.

**Embeddings:** `002_pgvector_optional.sql` adds `doc_chunks.embedding_vec vector(64)` only if the host has the `vector` extension. Retrieval code uses the `real[]` column and cosine similarity in TypeScript (`api/src/ai/retrieval.ts`) in every environment, so behaviour is the same with or without pgvector.

## 3. Data flow: a clinician opens a patient record

```mermaid
sequenceDiagram
  autonumber
  participant U as Doctor (browser)
  participant W as web (BFF /api/*)
  participant A as api
  participant DB as PostgreSQL
  U->>W: GET /api/v1/patients/{id}/record (cookie mc_at)
  W->>A: forward + x-forwarded-host, x-request-id
  A->>A: authenticate (JWT) → csrfGuard (GET skipped)
  A->>DB: patient exists AND same tenant?
  alt other tenant / missing
    A->>DB: INSERT audit_logs (deny, not_found_or_other_tenant)
    A-->>U: 404 NOT_FOUND
  else role purpose not allowed / no care relationship / treatment consent revoked
    A->>DB: INSERT audit_logs (deny, reason)
    A-->>U: 403 ACCESS_DENIED
  else allowed
    A->>DB: INSERT audit_logs (allow, clinical)
    A->>DB: SELECT encounters, diagnoses, prescriptions, labs
    A-->>U: 200 record
  end
```

## 4. Data flow: booking (capstone)

```mermaid
sequenceDiagram
  autonumber
  participant R1 as Request 1
  participant R2 as Request 2 (same slot, concurrent)
  participant A as api
  participant DB as PostgreSQL
  R1->>A: POST /appointments (Idempotency-Key k1)
  R2->>A: POST /appointments (Idempotency-Key k2)
  A->>DB: INSERT appointment (tx 1)
  A->>DB: INSERT appointment (tx 2)
  DB-->>A: tx 1 commits
  DB-->>A: tx 2 fails 23P01 (no_doctor_overlap)
  A-->>R1: 201 Created (+ audit + notification outbox row)
  A-->>R2: 409 APPOINTMENT_CONFLICT
```

Proof: `api/test/capstone.test.ts` (8 concurrent bookings → exactly one 201), results in `docs/test-reports/api.txt`.

## 5. Data flow: analytics and AI

```mermaid
flowchart LR
  subgraph Ingest
    S[encounters, diagnoses, Rx, labs] -->|reindexPatient| D[documents<br/>content_hash, access_roles]
    PO[policy docs] -->|ingestPolicies| D
    D -->|chunk + embed hashbow-64-v1| C[doc_chunks]
  end
  Q[User question] --> G{injection / exfil filter}
  G -->|blocked| X[400 AI_REQUEST_BLOCKED + audit deny]
  G --> F[Hard filters BEFORE ranking:<br/>tenant, role in access_roles,<br/>own patient / assertPatientAccess,<br/>ai_processing consent,<br/>status=active, retention]
  C --> F --> RK[cosine rank top 4] --> SAN[strip instruction-like sentences] --> LLM[Mock provider + versioned prompt] --> V[validate citations] --> OUT[answer + sources + confidence + disclaimer]
  A2[analytics reports] -->|aggregates only| DB2[(appointments, lab_orders, patients)]
```

Analytics endpoints (`analytics/app/main.py`) return counts, rates and durations only. No endpoint returns a diagnosis or treatment suggestion.

## 6. Access control and consent

| Role | Purposes allowed (`api/src/lib/access.ts`) | Extra condition |
|---|---|---|
| patient | demographics, clinical, lab, billing, consent | own record only |
| doctor, nurse | demographics, clinical, lab | care-team or appointment relationship **and** active `treatment` consent |
| lab_tech | demographics, lab | active `treatment` consent for lab |
| receptionist | demographics, consent | none |
| billing | demographics, billing | none |
| admin | demographics, consent | cannot read clinical notes (no break-glass) |

Every decision writes exactly one `audit_logs` row (allow or deny, reason, request id). A DB trigger blocks UPDATE/DELETE on `audit_logs`. Other-tenant ids return 404 (no existence oracle).
