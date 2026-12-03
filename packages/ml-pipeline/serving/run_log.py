# packages/ml-pipeline/serving/run_log.py
"""Record ML job runs (daily forecast, retraining) in gv_pipeline_stage_runs.

The backend's pipeline page and GET /api/v1/ml/freshness read that table, so a
forecast or retrain run is visible in Supabase whether it ran in GitHub
Actions, from the Retrain button or by hand, not only in a CI log.

Statuses use the orchestrator's vocabulary: success, partial (ran but with a
caveat, e.g. stale inputs), failed, skipped (e.g. another run held the lock).
The job's own result (ok, stale_inputs, kept_production, ...) is kept in
details["result"]. Recording never fails the job: a run that could not be
logged prints a warning and still returns its real exit code.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

STAGE_FORECAST = "ml_forecast"
STAGE_RETRAIN = "ml_retrain"

#: job result -> stage status
STATUS_FOR = {
    "ok": "success",
    "promoted": "success",
    "approved": "success",
    "kept_production": "success",
    "stale_inputs": "partial",
    "locked": "skipped",
    "failed": "failed",
}


def new_run_id(stage: str, at: Optional[datetime] = None) -> str:
    at = at or datetime.now(timezone.utc)
    return f"{at:%Y%m%dT%H%M%SZ}-{stage}"


def record(engine, *, stage: str, run_id: str, result: str, started_at: datetime,
           details: dict[str, Any], records_out: int = 0, error: Optional[str] = None) -> bool:
    """Upsert one row for (run_id, stage). Returns whether it was stored."""
    if engine is None:
        return False
    from sqlalchemy import text

    finished = datetime.now(timezone.utc)
    try:
        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO gv_pipeline_stage_runs (run_id, stage, sequence, status, started_at, finished_at, "
                "duration_ms, records_in, records_out, records_rejected, error, details) VALUES (:run_id, "
                ":stage, 0, :status, :started_at, :finished_at, :duration_ms, 0, :records_out, 0, :error, "
                "CAST(:details AS jsonb)) ON CONFLICT (run_id, stage) DO UPDATE SET status = EXCLUDED.status, "
                "finished_at = EXCLUDED.finished_at, duration_ms = EXCLUDED.duration_ms, "
                "records_out = EXCLUDED.records_out, error = EXCLUDED.error, details = EXCLUDED.details"),
                {"run_id": run_id, "stage": stage, "status": STATUS_FOR.get(result, "failed"),
                 "started_at": started_at, "finished_at": finished,
                 "duration_ms": int((finished - started_at).total_seconds() * 1000),
                 "records_out": int(records_out or 0), "error": (error or None) and str(error)[:2000],
                 "details": json.dumps({"result": result, **details}, default=str)})
        return True
    except Exception as exc:  # noqa: BLE001 - logging must not change the job's outcome
        print(f"::warning::could not record the {stage} run in gv_pipeline_stage_runs: {type(exc).__name__}")
        return False
