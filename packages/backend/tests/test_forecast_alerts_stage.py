# packages/backend/tests/test_forecast_alerts_stage.py
"""Module 9.7 / 7: predictive alerts come from the served model's stored forecasts.

The stage used to call the legacy XGBoost predictor, whose artifact no
deployment had, so it never raised a forecast alert. It now reads what the
daily forecast job stored for the active CatBoost model.
"""
from __future__ import annotations

import asyncio
from datetime import date
from types import SimpleNamespace

from app.services.ml import forecast as stage

REF = date(2026, 8, 20)


class _Session:
    def __init__(self):
        self.committed = False

    async def execute(self, _stmt):
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))

    async def commit(self):
        self.committed = True


def _forecast(region, ref, cls="Severe", conf=0.8):
    return SimpleNamespace(region_id=region, reference_date=ref, horizon_days=7, predicted_class=cls,
                           confidence=conf, forecast_target_date=date(2026, 8, 27))


def _run(monkeypatch, version, forecasts, current="NORMAL", seen_as_of=None):
    async def fake_active(db, as_of=None):
        if seen_as_of is not None:
            seen_as_of.append(("forecasts", as_of))
        return version, forecasts

    async def fake_droughts(db, as_of=None):
        if seen_as_of is not None:
            seen_as_of.append(("droughts", as_of))
        return {r: SimpleNamespace(level=current) for r in forecasts}

    async def fake_geo(db):
        return {}

    applied = []
    monkeypatch.setattr(stage, "active_forecasts", fake_active)
    monkeypatch.setattr(stage, "_latest_drought_scores", fake_droughts)
    monkeypatch.setattr(stage, "_region_geography", fake_geo)
    monkeypatch.setattr(stage, "apply_decision", lambda db, d, **kw: applied.append(d) or "raise")
    return asyncio.run(stage.evaluate_forecast_alerts(_Session(), reference_date=REF)), applied


def test_fresh_escalating_forecast_raises_an_alert(monkeypatch):
    result, applied = _run(monkeypatch, "drought-catboost-v2-x", {"1": _forecast("1", date(2026, 8, 15))})
    assert result.details["raised"] == 1 and len(applied) == 1
    assert result.details["model_version"] == "drought-catboost-v2-x"
    assert result.status != "partial"


def test_a_cycle_for_a_past_date_reads_nothing_after_that_date(monkeypatch):
    seen = []
    _run(monkeypatch, "drought-catboost-v2-x", {"1": _forecast("1", date(2026, 8, 15))}, seen_as_of=seen)
    assert sorted(seen) == [("droughts", REF), ("forecasts", REF)]


def test_stale_forecasts_do_not_alert_and_say_why(monkeypatch):
    result, applied = _run(monkeypatch, "v", {"1": _forecast("1", date(2026, 5, 1))})
    assert applied == []
    assert result.details["stale_forecasts"] == 1
    assert result.status == "partial" and "older than" in result.details["note"]


def test_no_active_model_is_reported(monkeypatch):
    result, _ = _run(monkeypatch, None, {})
    assert result.status == "partial"
    assert "no active forecast model" in result.details["note"]
