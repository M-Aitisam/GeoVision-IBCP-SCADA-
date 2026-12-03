# packages/ml-pipeline/tests/test_run_log.py
"""ML job runs are recorded in gv_pipeline_stage_runs, and logging never breaks a job."""
from __future__ import annotations

import json
from contextlib import contextmanager
from datetime import datetime, timezone

from serving import run_log


class _Engine:
    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    @contextmanager
    def begin(self):
        if self.fail:
            raise ConnectionError("db down")
        engine = self

        class _Conn:
            def execute(self, stmt, params):
                engine.calls.append((str(stmt), params))

        yield _Conn()


START = datetime(2026, 12, 3, 6, 0, tzinfo=timezone.utc)


def test_stale_forecast_is_recorded_as_partial_with_its_details():
    engine = _Engine()
    ok = run_log.record(engine, stage=run_log.STAGE_FORECAST, run_id="r1", result="stale_inputs",
                        started_at=START, details={"data_as_of": "2026-08-31", "input_age_days": 94},
                        records_out=119)
    assert ok
    sql, params = engine.calls[0]
    assert "gv_pipeline_stage_runs" in sql and "ON CONFLICT (run_id, stage)" in sql
    assert params["status"] == "partial" and params["records_out"] == 119 and params["error"] is None
    details = json.loads(params["details"])
    assert details["result"] == "stale_inputs" and details["input_age_days"] == 94


def test_statuses_map_to_the_orchestrator_vocabulary():
    assert run_log.STATUS_FOR["ok"] == "success"
    assert run_log.STATUS_FOR["kept_production"] == "success"
    assert run_log.STATUS_FOR["locked"] == "skipped"
    engine = _Engine()
    run_log.record(engine, stage="ml_forecast", run_id="r", result="something_new", started_at=START, details={})
    assert engine.calls[0][1]["status"] == "failed"     # unknown results are never shown as success


def test_a_failed_write_does_not_raise():
    assert run_log.record(_Engine(fail=True), stage="ml_forecast", run_id="r", result="ok",
                          started_at=START, details={}) is False
    assert run_log.record(None, stage="ml_forecast", run_id="r", result="ok", started_at=START,
                          details={}) is False


def test_run_ids_sort_by_time():
    a = run_log.new_run_id("ml_forecast", START)
    assert a == "20261203T060000Z-ml_forecast"
