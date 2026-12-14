# MediCore AI and Agent Documentation

**Provider:** deterministic mock (`api/src/ai/provider.ts` `MockProvider`). No paid API is called. An OpenAI-compatible provider is wired (`AI_PROVIDER=openai` + `AI_BASE_URL` + `AI_API_KEY`) but was **Not run** in this project. Embeddings are a deterministic hashed bag-of-words (`hashbow-64-v1`, 64 dims, `api/src/ai/embed.ts`), stored as `real[]`, ranked with cosine similarity in code. Everything is synthetic data.

## 1. Endpoints (full schemas in `docs/openapi.yaml`, tag `ai` and `agent`)

| Endpoint | Roles | Purpose |
|---|---|---|
| `GET /api/v1/ai/status` | any logged-in | flags, prompt version, provider |
| `POST /api/v1/ai/ask` | any logged-in, rate-limited (`AI_RATE_LIMIT`, default 20/min/user) | grounded answer + citations |
| `POST /api/v1/ai/stream` | same | SSE events `meta`, `token`, `done`; client disconnect aborts |
| `POST /api/v1/ai/feedback` | owner of the request | rating 1/-1 + optional correction |
| `POST /api/v1/ai/reindex` | admin | re-ingest policies + patient encounter docs (idempotent via `content_hash`) |
| `GET /api/v1/ai/usage` | admin | 7-day count, avg/p95 latency, tokens, est. cost, feedback, budget alert |
| `GET/POST /api/v1/admin/flags` | admin | kill switch `ai`, `agent`; prompt rollback `promptVersion` |
| `GET /api/v1/agent/tools` | any logged-in | tool list with JSON schemas |
| `POST /api/v1/agent/runs` | receptionist, doctor, admin | start follow-up booking agent |
| `POST /api/v1/agent/runs/{id}/decision` | receptionist, doctor, admin (run owner or admin) | human approval gate |
| `POST /api/v1/agent/runs/{id}/resume` | run owner or admin | resume from checkpoint |
| `POST /api/v1/mcp` | any logged-in | MCP-compatible JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) |
| `POST /v1/ai/triage` (analytics service) | service token | mock triage router (Pydantic in/out, confidence, rate limit) |

### `/ai/ask` response (`data`)
`requestId, answer, citations[] ("S1"...), confidence (low|medium|high), generated: true, disclaimer, sources[] {ref, documentId, title, sourceType, sourceId, score, flagged, excerpt}, notes[], promptVersion, provider, fallback, latencyMs, blocked`

### Error codes
`AI_DISABLED` 503 (kill switch), `AI_UNAVAILABLE` 503 (provider outage, no fallback), `AI_REQUEST_BLOCKED` 400 (prompt injection or exfiltration attempt, audited as deny), `AI_RATE_LIMITED` 429, `ACCESS_DENIED` 403 (patientId the caller may not access), `AGENT_DISABLED` 503, `TOOL_NOT_ALLOWED` 400, `TOOL_FORBIDDEN` 403, `APPROVAL_REQUIRED` 409, `TOOL_ARGS_INVALID` 400, `TOOL_TIMEOUT` 504, `TOOL_OUTPUT_INVALID` 502.

## 2. Safety controls (where in code)

| Control | Implementation |
|---|---|
| Retrieval isolation | `search()` in `api/src/ai/retrieval.ts`: SQL filters tenant, `role = ANY(access_roles)`, `patient_id IS NULL OR = caller's allowed patient`, `documents.status='active'`, `retention_until` **before** ranking. Patients only see their own; clinicians go through `assertPatientAccess` (care relationship + treatment consent). |
| AI consent | patient docs are excluded unless latest `ai_processing` consent is `granted` |
| Revoked / deleted content | `documents.status IN ('revoked','deleted')` never returned |
| Direct prompt injection / exfiltration | regex filters `INJECTION` + `EXFIL` → 400 + audit deny |
| Indirect injection | instruction-like sentences stripped from retrieved chunks, `flagged: true`, note added; seeded test doc `policy-injected` |
| Output validation | `validateOutput()` keeps only citations that exist in sources; prompt forbids diagnosis/treatment advice |
| Privacy of logs | `ai_requests` stores metadata only (no question/answer text) |
| Rate limits / timeouts / retries | `express-rate-limit`; provider timeout `AI_TIMEOUT_MS` (15 s); `withRetry` 2 retries, exponential backoff |
| Fallback | real provider error → mock provider (`fallback: true`) unless `AI_FALLBACK=none` |
| Kill switch / rollback | `POST /admin/flags {ai:false}` or `{promptVersion:"assistant.v1"}`; env `AI_ENABLED`, `AGENT_ENABLED`, `PROMPT_VERSION` |
| Observability | `/metrics`: `ai_requests_total`, `ai_provider_errors_total`, `ai_fallback_total`, `ai_tokens_total`, `ai_latency`, `tool_calls_total`, `agent_steps_total`; `/ai/usage` budget alert at 80% of `AI_DAILY_TOKEN_BUDGET` |

## 3. Versioned prompts

| File | Owner | Approved by | Rationale (from file) |
|---|---|---|---|
| `api/prompts/assistant.v1.json` | see file | see file | baseline |
| `api/prompts/assistant.v2.json` (default) | clinical-ux-team | tech-lead | adds untrusted-content handling and fixed disclaimer; +40 tokens/call; rollback `PROMPT_VERSION=assistant.v1` |

## 4. Tool definitions (exact JSON schemas from `api/src/agent/tools.ts`)

All tools run only through `callTool()`: allowlist → role scope (deny is audited) → approval check → Zod argument validation → timeout → Zod output validation → metrics.

```json
[
  { "name": "find_slots", "readOnly": true, "requiresApproval": false,
    "roles": ["receptionist","doctor","admin","patient"], "timeoutMs": 3000,
    "inputSchema": { "type": "object", "required": ["doctorId","date"], "additionalProperties": false,
      "properties": { "doctorId": {"type":"string","format":"uuid"}, "date": {"type":"string","format":"date"} } } },
  { "name": "get_patient_summary", "readOnly": true, "requiresApproval": false,
    "roles": ["receptionist","doctor","nurse","admin"], "timeoutMs": 3000,
    "inputSchema": { "type": "object", "required": ["patientId"], "additionalProperties": false,
      "properties": { "patientId": {"type":"string","format":"uuid"} } } },
  { "name": "book_appointment", "readOnly": false, "requiresApproval": true,
    "roles": ["receptionist","admin","doctor"], "timeoutMs": 5000,
    "inputSchema": { "type": "object", "required": ["patientId","doctorId","startsAt","idempotencyKey"], "additionalProperties": false,
      "properties": { "patientId": {"type":"string","format":"uuid"}, "doctorId": {"type":"string","format":"uuid"},
        "startsAt": {"type":"string","format":"date-time"}, "idempotencyKey": {"type":"string","minLength":8} } } },
  { "name": "cancel_appointment", "readOnly": false, "requiresApproval": true,
    "roles": ["receptionist","admin"], "timeoutMs": 3000,
    "inputSchema": { "type": "object", "required": ["appointmentId"], "additionalProperties": false,
      "properties": { "appointmentId": {"type":"string","format":"uuid"} } } }
]
```

`get_patient_summary` returns demographics only (`id, mrn, full_name`) and calls `assertPatientAccess` (audited). `book_appointment` is idempotent by key and maps DB overlap to `APPOINTMENT_CONFLICT`. `cancel_appointment` is the compensating action. The MCP adapter refuses write tools (`isError: true`, "requires human approval").

### MCP example
```json
POST /api/v1/mcp
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "find_slots", "arguments": { "doctorId": "<uuid>", "date": "2026-12-16" } } }
```

## 5. Agent state graph (`api/src/agent/followup.ts`)

```mermaid
stateDiagram-v2
  [*] --> plan
  plan --> check_access: dates + time preference
  check_access --> find_slots: get_patient_summary ok
  check_access --> failed: 403/404
  find_slots --> propose: slot found
  find_slots --> escalated: no slots
  propose --> book: human approves
  propose --> rejected: human rejects
  book --> notify: booked (or idempotent replay)
  book --> propose: slot taken meanwhile (next candidate)
  book --> escalated: no candidates left
  notify --> done: sandbox email (Mock)
  plan --> escalated: MAX_STEPS=10 exceeded
```

Every transition is checkpointed to `agent_runs` (`node`, `state` jsonb, `steps`, `status`). Approval records `approved_by`, `approved_at` and the exact proposal in the audit row. Run start is idempotent per `Idempotency-Key` + user.

## 6. Sequence: assistant question

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant W as web
  participant A as api /ai/stream
  participant DB as PostgreSQL
  participant M as Mock provider
  U->>W: question (+ optional patientId)
  W->>A: POST /api/v1/ai/stream
  A->>A: flags.ai? rate limit? injection/exfil filter
  alt blocked
    A->>DB: audit deny
    A-->>U: 400 AI_REQUEST_BLOCKED
  else
    A->>DB: assertPatientAccess (if patientId) + consent ai_processing
    A->>DB: SELECT doc_chunks with tenant/role/patient/status/retention filters
    A->>A: cosine rank top 4, strip injected sentences
    A->>M: generate(system prompt vN, sources)  [timeout + retry]
    M-->>A: text + token counts
    A->>A: validateOutput (citations must exist)
    A->>DB: INSERT ai_requests (metadata only) + audit allow
    A-->>U: SSE meta → token... → done
  end
```

## 7. Sequence: agent with human approval

```mermaid
sequenceDiagram
  autonumber
  participant R as Receptionist
  participant A as api /agent
  participant T as callTool
  participant DB as PostgreSQL
  R->>A: POST /agent/runs {patientId, doctorId, request}
  A->>T: get_patient_summary (audited)
  A->>T: find_slots (per day)
  A->>DB: checkpoint node=propose, status=awaiting_approval
  A-->>R: proposal
  R->>A: POST /agent/runs/{id}/decision {approve:true}
  A->>DB: approved_by, approved_at, audit agent:approve
  A->>T: book_appointment (idempotencyKey agent:{runId})
  T->>DB: INSERT (EXCLUDE constraint guards overlap)
  A->>DB: notification outbox (sandbox, Mock)
  A-->>R: status succeeded
```

## 8. Evaluation (A12-AI / A11-AI)

- Dataset: `api/eval/golden.v1.json` (13 cases). Thresholds: groundedness ≥ 0.8, refusal = 1.0, isolation = 1.0, schemaValid = 1.0, p95 latency ≤ 3000 ms.
- Run: `cd api; npm run eval` (needs migrated + seeded DB). Writes `api/eval/report.json`; exits 1 on any failed threshold. CI job `ai-eval` runs it.
- Result evidence: local eval passed earlier during the build; the report file is not committed. CI evidence: see the GitHub Actions run (Not attached here).
- Automated AI tests: `api/test/ai.test.ts` (18 tests, passing in `docs/test-reports/api.txt`).
