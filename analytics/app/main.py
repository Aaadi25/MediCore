"""MediCore analytics + AI classification service (FastAPI). Operational reporting only: no diagnosis or treatment advice."""
from __future__ import annotations
import asyncio, logging, os, time, json
from collections import defaultdict, deque
from datetime import datetime
from typing import Literal, Protocol
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from . import processing

logging.basicConfig(level=logging.INFO, format="%(message)s"); log = logging.getLogger("analytics")
app = FastAPI(title="MediCore Analytics", version="1.0.0")
SEM = asyncio.Semaphore(int(os.getenv("MAX_CONCURRENCY", "8")))
METRICS: dict[str, float] = defaultdict(float)

class Repo(Protocol):
    def appointments(self, tenant_id: str, days: int) -> list[dict]: ...
    def labs(self, tenant_id: str, days: int) -> list[dict]: ...
    def patients(self, tenant_id: str) -> list[dict]: ...

class PgRepo:
    """Read-only queries against the system of record (API owns writes)."""
    def _q(self, sql: str, p: tuple) -> list[dict]:
        import psycopg
        from psycopg.rows import dict_row
        url = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/medicore")
        with psycopg.connect(url, row_factory=dict_row, connect_timeout=5, options="-c default_transaction_read_only=on -c statement_timeout=5000") as c:
            return list(c.execute(sql, p).fetchall())
    def appointments(self, t, d): return self._q("SELECT status, starts_at, created_at, doctor_id::text FROM appointments WHERE tenant_id=%s AND starts_at > now() - make_interval(days => %s)", (t, d))
    def labs(self, t, d): return self._q("SELECT o.id::text AS order_id, o.test_code, COALESCE(r.unit, '') AS unit, r.value::float AS value, o.ordered_at, o.resulted_at FROM lab_orders o JOIN patients p ON p.id=o.patient_id LEFT JOIN lab_results r ON r.lab_order_id=o.id WHERE p.tenant_id=%s AND o.ordered_at > now() - make_interval(days => %s)", (t, d))
    def patients(self, t): return self._q("SELECT dob, sex FROM patients WHERE tenant_id=%s AND deleted_at IS NULL", (t,))

def get_repo() -> Repo: return PgRepo()
def auth(x_service_token: str = Header(default="")):
    if x_service_token != os.getenv("SERVICE_TOKEN", "dev-service-token"): raise HTTPException(401, "invalid service token")

@app.middleware("http")
async def observe(request: Request, call_next):
    t0 = time.perf_counter(); rid = request.headers.get("x-request-id", "-")
    async with SEM:
        try: resp = await asyncio.wait_for(call_next(request), timeout=float(os.getenv("REQUEST_TIMEOUT", "10")))
        except asyncio.TimeoutError: resp = JSONResponse({"error": {"code": "TIMEOUT", "message": "analytics timed out"}}, 504)
    ms = (time.perf_counter() - t0) * 1000; METRICS["requests_total"] += 1; METRICS["latency_ms_sum"] += ms
    log.info(json.dumps({"requestId": rid, "path": request.url.path, "status": resp.status_code, "ms": round(ms, 1)}))
    return resp

@app.exception_handler(Exception)
async def safe_error(_req, exc):  # never leak stack traces
    log.error(json.dumps({"error": type(exc).__name__})); return JSONResponse({"error": {"code": "INTERNAL", "message": "analytics error"}}, 500)

@app.get("/health")
def health(): return {"status": "ok", "service": "medicore-analytics"}
@app.get("/ready")
def ready(repo: Repo = Depends(get_repo)):
    try: repo.patients("00000000-0000-0000-0000-000000000000"); return {"status": "ready"}
    except Exception: raise HTTPException(503, "db unavailable")
@app.get("/metrics")
def metrics(): return METRICS

Tenant = Query(..., pattern=r"^[0-9a-f-]{36}$"); Days = Query(14, ge=1, le=90)
NOTE = "Operational statistics on synthetic data. Not medical advice."

@app.get("/v1/utilization", dependencies=[Depends(auth)])
def utilization(tenant_id: str = Tenant, days: int = Days, repo: Repo = Depends(get_repo)):
    rows = repo.appointments(tenant_id, days)
    per_day: dict[str, dict] = defaultdict(lambda: defaultdict(int))
    for a in rows: per_day[a["starts_at"].date().isoformat()][a["status"]] += 1
    return {"summary": processing.utilization(rows), "by_day": [{"date": d, **v} for d, v in sorted(per_day.items())], "note": NOTE}

@app.get("/v1/wait-times", dependencies=[Depends(auth)])
def wait_times(tenant_id: str = Tenant, days: int = Days, repo: Repo = Depends(get_repo)):
    lead = [(a["starts_at"] - a["created_at"]).total_seconds() / 86400 for a in repo.appointments(tenant_id, days) if a["starts_at"] >= a["created_at"]]
    lead.sort()
    return {"count": len(lead), "mean_days_booking_to_visit": round(sum(lead) / len(lead), 2) if lead else None, "p90_days": round(lead[int(len(lead) * 0.9) - 1], 2) if lead else None, "note": NOTE}

@app.get("/v1/lab-turnaround", dependencies=[Depends(auth)])
def lab_turnaround(tenant_id: str = Tenant, days: int = Days, repo: Repo = Depends(get_repo)):
    rows = [r for r in repo.labs(tenant_id, days)]
    for r in rows: r["unit"] = r["unit"] or processing.UNITS.get(r["test_code"], "")
    v = processing.validate_labs(rows)
    return {**processing.turnaround_report(v["valid"]), "invalid_rows": len(v["errors"]), "note": NOTE}

@app.get("/v1/population", dependencies=[Depends(auth)])
def population(tenant_id: str = Tenant, repo: Repo = Depends(get_repo)):
    bands: dict[str, int] = defaultdict(int); sex: dict[str, int] = defaultdict(int); today = datetime.now().date()
    for p in repo.patients(tenant_id):
        age = (today - p["dob"]).days // 365; bands[f"{min(age // 20 * 20, 80)}+" if age >= 80 else f"{age // 20 * 20}-{age // 20 * 20 + 19}"] += 1; sex[p["sex"]] += 1
    # small-cell suppression for privacy
    return {"age_bands": {k: (v if v >= 3 else "<3") for k, v in sorted(bands.items())}, "sex": {k: (v if v >= 3 else "<3") for k, v in sex.items()}, "note": NOTE}

class LabBatch(BaseModel):
    rows: list[dict] = Field(max_length=5000)
@app.post("/v1/process/labs", dependencies=[Depends(auth)])
def process_labs(batch: LabBatch):
    v = processing.validate_labs(batch.rows)
    return {"valid": len(v["valid"]), "errors": v["errors"], "turnaround": processing.turnaround_report(v["valid"])}

# --- AI: message triage classifier (admin routing only, never clinical) ---
class TriageIn(BaseModel):
    text: str = Field(min_length=3, max_length=1000)
class TriageOut(BaseModel):
    category: Literal["appointment", "billing", "lab_result_status", "records_access", "other"]
    confidence: float = Field(ge=0, le=1)
    evidence: list[str]
    generated: bool = True
    disclaimer: str = "Automated routing suggestion; staff verify. Not clinical advice."

RULES = {"appointment": ["appointment", "reschedule", "book", "cancel", "slot"], "billing": ["invoice", "bill", "payment", "refund", "charge"],
         "lab_result_status": ["lab", "result", "report", "sample", "test"], "records_access": ["record", "consent", "access", "privacy"]}
class Classifier(Protocol):
    def classify(self, text: str) -> TriageOut: ...
class MockClassifier:
    def classify(self, text: str) -> TriageOut:
        if os.getenv("MOCK_AI_FAIL") == "true": raise RuntimeError("provider down")
        t = text.lower(); scores = {c: [w for w in ws if w in t] for c, ws in RULES.items()}
        best = max(scores, key=lambda c: len(scores[c]))
        if not scores[best]: return TriageOut(category="other", confidence=0.2, evidence=[])
        return TriageOut(category=best, confidence=round(min(0.5 + 0.15 * len(scores[best]), 0.95), 2), evidence=scores[best])
def get_classifier() -> Classifier: return MockClassifier()
_rate: dict[str, deque] = defaultdict(deque)

@app.post("/v1/ai/triage", response_model=TriageOut, dependencies=[Depends(auth)])
def triage(body: TriageIn, request: Request, clf: Classifier = Depends(get_classifier)):
    if os.getenv("AI_ENABLED", "true") != "true": raise HTTPException(503, "AI disabled")
    key = request.headers.get("x-user-id", "anon"); q = _rate[key]; now = time.time()
    while q and now - q[0] > 60: q.popleft()
    if len(q) >= int(os.getenv("AI_RATE_LIMIT", "30")): raise HTTPException(429, "rate limited")
    q.append(now)
    try: out = clf.classify(body.text); METRICS["ai_ok"] += 1; return out
    except Exception:
        METRICS["ai_fallback"] += 1  # graceful degradation: route to human queue
        return TriageOut(category="other", confidence=0.0, evidence=[], disclaimer="AI unavailable; routed to staff queue.")
