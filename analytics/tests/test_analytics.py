import json, time
from datetime import date, datetime, timedelta
from pathlib import Path
import pytest
from fastapi.testclient import TestClient
from app import main, pipeline, processing

T = "11111111-1111-1111-1111-111111111111"; H = {"x-service-token": "dev-service-token"}
now = datetime(2026, 12, 1, 10, 0)
class FakeRepo:
    def appointments(self, t, d): return [{"status": s, "starts_at": now + timedelta(days=i % 3), "created_at": now - timedelta(days=2), "doctor_id": "d"} for i, s in enumerate(["completed"] * 6 + ["no_show", "cancelled"])]
    def labs(self, t, d): return [{"order_id": "1", "test_code": "CBC", "unit": "g/dL", "value": 13, "ordered_at": now, "resulted_at": now + timedelta(hours=6)},
                                  {"order_id": "2", "test_code": "VITD", "unit": "", "value": None, "ordered_at": now, "resulted_at": None},
                                  {"order_id": "3", "test_code": "XXX", "unit": "?", "value": 1, "ordered_at": now, "resulted_at": None}]
    def patients(self, t): return [{"dob": date(1990, 1, 1), "sex": "female"}] * 4 + [{"dob": date(1950, 1, 1), "sex": "male"}]
main.app.dependency_overrides[main.get_repo] = lambda: FakeRepo()
c = TestClient(main.app)

def test_health(): assert c.get("/health").json()["status"] == "ok"
def test_requires_service_token(): assert c.get(f"/v1/utilization?tenant_id={T}").status_code == 401
def test_invalid_tenant_rejected(): assert c.get("/v1/utilization?tenant_id=1;drop", headers=H).status_code == 422
def test_utilization():
    r = c.get(f"/v1/utilization?tenant_id={T}", headers=H).json()
    assert r["summary"]["total"] == 8 and r["summary"]["completion_rate"] == 0.75 and "Not medical advice" in r["note"]
def test_wait_times(): assert c.get(f"/v1/wait-times?tenant_id={T}", headers=H).json()["count"] == 8
def test_lab_turnaround_handles_missing_and_malformed():
    r = c.get(f"/v1/lab-turnaround?tenant_id={T}", headers=H).json()
    assert r["median_hours"] == 6.0 and r["pending"] == 1 and r["invalid_rows"] == 1
def test_population_small_cell_suppression():
    r = c.get(f"/v1/population?tenant_id={T}", headers=H).json()
    assert r["sex"]["female"] == 4 and r["sex"]["male"] == "<3"
def test_no_diagnosis_fields_in_any_report():
    for p in ["utilization", "wait-times", "lab-turnaround", "population"]:
        body = json.dumps(c.get(f"/v1/{p}?tenant_id={T}", headers=H).json()).lower()
        assert "diagnos" not in body.replace("not medical advice", "") and "treatment" not in body
def test_process_labs_unit_validation():
    r = c.post("/v1/process/labs", headers=H, json={"rows": [{"order_id": "a", "test_code": "HBA1C", "unit": "mmol/L", "value": 6, "ordered_at": "2026-01-01T00:00:00"}, {"order_id": "b"}]}).json()
    assert r["valid"] == 0 and len(r["errors"]) == 2 and "unit" in r["errors"][0]["error"]
def test_triage_classifies_with_evidence():
    r = c.post("/v1/ai/triage", headers=H, json={"text": "I need to reschedule my appointment"}).json()
    assert r["category"] == "appointment" and r["confidence"] > 0.5 and r["evidence"]
def test_triage_degrades_when_provider_down(monkeypatch):
    monkeypatch.setenv("MOCK_AI_FAIL", "true")
    assert c.post("/v1/ai/triage", headers=H, json={"text": "billing question"}).json()["confidence"] == 0.0
def test_triage_validation(): assert c.post("/v1/ai/triage", headers=H, json={"text": ""}).status_code == 422

def test_pipeline_dedupe_invalid_and_resume(tmp_path: Path):
    src = Path(__file__).parent.parent / "data" / "sample_docs_v1.jsonl"; out = tmp_path / "out.jsonl"
    s1 = pipeline.run(src, out)
    assert s1 == {"read": 5, "invalid": 2, "duplicate": 1, "skipped_done": 0, "written": 2, "chunks": 2}
    s2 = pipeline.run(src, out)  # idempotent resume: nothing re-written
    assert s2["written"] == 0 and s2["skipped_done"] == 2 and len(out.read_text().splitlines()) == 2
def test_pipeline_retries_throttling(tmp_path: Path):
    calls = {"n": 0}
    def flaky(t):
        calls["n"] += 1
        if calls["n"] == 1: raise TimeoutError()
        return pipeline.embed(t)
    assert pipeline.run(Path(__file__).parent.parent / "data" / "sample_docs_v1.jsonl", tmp_path / "o.jsonl", embedder=flaky)["written"] == 2
def test_embedding_deterministic_and_normalised():
    a = pipeline.embed("Clinic hours appointments"); assert a == pipeline.embed("Clinic hours appointments")
    assert abs(sum(x * x for x in a) - 1) < 1e-9
def test_benchmark_validate_10k_rows_under_2s():
    rows = [{"order_id": str(i), "test_code": "CBC", "unit": "g/dL", "value": 13, "ordered_at": "2026-01-01T00:00:00", "resulted_at": "2026-01-01T05:00:00"} for i in range(10000)]
    t = time.perf_counter(); v = processing.validate_labs(rows); el = time.perf_counter() - t
    print(f"\nBENCH validate 10k rows: {el:.3f}s"); assert len(v["valid"]) == 10000 and el < 2
