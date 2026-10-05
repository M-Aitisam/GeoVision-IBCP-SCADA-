"""Features compare a value with the climatology of the month it was observed in.

Regression: compute_features used the run date's month, so an NDVI composite
from 13 August scored on 5 September was judged against September's normal —
and against no baseline at all when September's had not been built yet, which
silently dropped crop stress, drought and the multi-hazard index.
"""
from __future__ import annotations

from datetime import date
from types import SimpleNamespace

from app.intelligence import analytics_service as svc


async def test_feature_uses_the_observation_month_baseline(monkeypatch):
    async def current(db, metric, dataset, aggregation, window):
        if window[1] == date(2026, 9, 5) and window[0] == date(2026, 8, 4):
            return {"R1": {"value": 0.10, "observation_date": date(2026, 8, 13), "observations": 1, "quality": 90.0}}
        return {}

    requested: list[tuple[str, int]] = []

    async def baselines(db, *, metric, period_key, period_type="month"):
        requested.append((metric, period_key))
        if period_key == 8:
            return {"R1": SimpleNamespace(mean_value=0.15, stddev_value=0.02, sample_years=10, is_sufficient=True,
                                          p10_value=None, p25_value=None, median_value=None, p75_value=None, p90_value=None,
                                          min_value=None, max_value=None)}
        return {}

    written: list[dict] = []

    async def upsert(db, model, rows, constraint):
        written.extend(rows)

    monkeypatch.setattr(svc, "_current_values", current)
    monkeypatch.setattr(svc.baseline_engine, "load_baselines_bulk", baselines)
    monkeypatch.setattr(svc, "_upsert", upsert)

    await svc.compute_features(None, reference_date=date(2026, 9, 5))

    assert ("ndvi", 8) in requested
    assert all(month != 9 for _, month in requested)
    row = next(r for r in written if r["metric"] == "ndvi")
    assert row["baseline_years"] == 10
    assert row["z_score"] is not None and row["z_score"] < 0
    assert row["status"] == "ok"
