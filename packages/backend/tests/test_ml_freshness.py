# packages/backend/tests/test_ml_freshness.py
"""GET /ml/freshness: stale forecasts are never reported as current."""
from __future__ import annotations

import copy
from datetime import datetime, timezone

from app.services.ml import freshness

NOW = datetime(2026, 12, 3, 8, 0, tzinfo=timezone.utc)


def _facts(**over):
    facts = {
        "ingestion": {
            "last_success": {"run_id": "d1", "finished_at": "2026-12-03T06:30:00+00:00"},
            "last_run": None,
            "datasets": {"chirps": {"latest_observation": "2026-11-30"},
                         "sentinel1": {"latest_observation": None}},
        },
        "forecast": {
            "model_version": "drought-catboost-v2-9c6edeab", "districts": 119, "expected_districts": 119,
            "reference_date_newest": "2026-11-30", "reference_date_oldest": "2026-11-29",
            "generated_at": "2026-12-03T07:00:00+00:00",
            "last_run": {"status": "success", "started_at": "2026-12-03T07:00:00+00:00", "error": None},
        },
        "retraining": {"last_run": None, "recent_models": []},
    }
    for path, value in over.items():
        section, key = path.split("__")
        facts[section][key] = value
    return facts


def test_fresh_everything_is_ok():
    out = freshness.assess(_facts(), NOW)
    assert out["status"] == "ok" and out["problems"] == []
    assert out["forecast"]["current"] is True and out["forecast"]["input_age_days"] == 3
    assert out["ingestion"]["hours_since_success"] == 1.5
    assert out["ingestion"]["datasets"]["chirps"]["age_days"] == 3
    assert out["ingestion"]["datasets"]["sentinel1"]["age_days"] is None


def test_old_inputs_make_the_forecast_not_current():
    out = freshness.assess(_facts(forecast__reference_date_newest="2026-08-31"), NOW)
    assert out["forecast"]["current"] is False and out["forecast"]["input_age_days"] == 94
    assert out["status"] == "degraded"
    assert any("94 days old" in p for p in out["problems"])


def test_stalled_ingestion_and_missing_districts_are_reported():
    out = freshness.assess(_facts(
        ingestion__last_success={"run_id": "d0", "finished_at": "2026-10-06T06:00:00+00:00"},
        forecast__districts=100), NOW)
    text = " | ".join(out["problems"])
    assert "no successful ingestion for" in text
    assert "19 district(s) have no forecast" in text


def test_failed_and_missing_runs_are_reported():
    failed = copy.deepcopy(_facts())
    failed["forecast"]["last_run"] = {"status": "failed", "started_at": "2026-12-03T07:00:00+00:00",
                                      "error": "ValueError: boom"}
    failed["retraining"]["last_run"] = {"status": "failed", "error": "holdout too small"}
    text = " | ".join(freshness.assess(failed, NOW)["problems"])
    assert "last daily forecast run failed: ValueError: boom" in text
    assert "last retraining run failed: holdout too small" in text

    out = freshness.assess(_facts(forecast__last_run=None), NOW)
    assert any("no daily forecast run is recorded" in p for p in out["problems"])


def test_no_model_or_no_forecasts():
    out = freshness.assess(_facts(forecast__model_version=None, forecast__districts=0,
                                  forecast__reference_date_newest=None), NOW)
    assert out["forecast"]["current"] is False
    assert "no active forecast model is registered" in out["problems"]
