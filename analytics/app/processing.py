"""Synthetic lab/appointment dataset processing: validation, unit checks, operational reports. No diagnosis or advice."""
from __future__ import annotations
from datetime import datetime
from statistics import mean, median
from pydantic import BaseModel, field_validator

UNITS = {"CBC": "g/dL", "LIPID": "mg/dL", "HBA1C": "%", "VITD": "ng/mL", "TSH": "mIU/L"}

class LabRow(BaseModel):
    order_id: str
    test_code: str
    unit: str
    value: float | None = None
    ordered_at: datetime
    resulted_at: datetime | None = None

    @field_validator("test_code")
    @classmethod
    def known_test(cls, v: str) -> str:
        if v not in UNITS: raise ValueError(f"unknown test {v}")
        return v

def validate_labs(rows: list[dict]) -> dict:
    """Return valid rows + per-row errors. Malformed/missing values are reported, never guessed."""
    ok, errors = [], []
    for i, r in enumerate(rows):
        try:
            m = LabRow(**r)
            if m.unit != UNITS[m.test_code]: raise ValueError(f"unit {m.unit} != expected {UNITS[m.test_code]}")
            if m.resulted_at and m.resulted_at < m.ordered_at: raise ValueError("resulted before ordered")
            ok.append(m)
        except Exception as e:  # noqa: BLE001 - collect, never crash on one bad row
            errors.append({"row": i, "error": str(e).splitlines()[0][:200]})
    return {"valid": ok, "errors": errors}

def turnaround_report(rows: list[LabRow]) -> dict:
    hrs = [(r.resulted_at - r.ordered_at).total_seconds() / 3600 for r in rows if r.resulted_at]
    pending = sum(1 for r in rows if not r.resulted_at)
    return {"resulted": len(hrs), "pending": pending, "mean_hours": round(mean(hrs), 2) if hrs else None, "median_hours": round(median(hrs), 2) if hrs else None}

def utilization(appts: list[dict]) -> dict:
    total = len(appts)
    by = {s: sum(1 for a in appts if a["status"] == s) for s in ("completed", "cancelled", "no_show", "booked", "checked_in")}
    return {"total": total, **by, "completion_rate": round(by["completed"] / total, 3) if total else None, "no_show_rate": round(by["no_show"] / total, 3) if total else None}
