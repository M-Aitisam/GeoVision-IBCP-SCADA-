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

    async def no_drift(db, metric, dataset, reference_date):
        return None

    monkeypatch.setattr(svc, "_drift_for", no_drift)

    await svc.compute_features(None, reference_date=date(2026, 9, 5))

    assert ("ndvi", 8) in requested
    assert all(month != 9 for _, month in requested)
    row = next(r for r in written if r["metric"] == "ndvi")
    assert row["baseline_years"] == 10
    assert row["z_score"] is not None and row["z_score"] < 0
    assert row["status"] == "ok"


async def test_lst_anomaly_has_the_country_wide_drift_removed(monkeypatch):
    """MOD11A2 night LST reading 3 C warm everywhere is the sensor, not the weather."""
    async def current(db, metric, dataset, aggregation, window):
        if metric == "lst_night_c" and window == (date(2026, 11, 1), date(2026, 12, 3)):
            return {"R1": {"value": 15.0, "observation_date": date(2026, 11, 17), "observations": 1, "quality": 90.0}}
        return {}

    async def baselines(db, *, metric, period_key, period_type="month"):
        return {"R1": SimpleNamespace(mean_value=12.0, stddev_value=1.5, sample_years=11, is_sufficient=True,
                                      p10_value=None, p25_value=None, median_value=None, p75_value=None,
                                      p90_value=None, min_value=None, max_value=None)}

    async def drift(db, metric, dataset, reference_date):
        return 3.0 if metric == "lst_night_c" else None

    written: list[dict] = []

    async def upsert(db, model, rows, constraint):
        written.extend(rows)

    monkeypatch.setattr(svc, "_current_values", current)
    monkeypatch.setattr(svc.baseline_engine, "load_baselines_bulk", baselines)
    monkeypatch.setattr(svc, "_drift_for", drift)
    monkeypatch.setattr(svc, "_upsert", upsert)

    result = await svc.compute_features(None, reference_date=date(2026, 12, 3))

    [row] = [r for r in written if r["metric"] == "lst_night_c"]
    assert row["current_value"] == 15.0  # what the satellite reported, untouched
    assert row["seasonal_anomaly"] == 0.0 and row["z_score"] == 0.0  # 15 - 3 drift vs 12 normal
    assert result.details["drift_removed"] == {"lst_night_c": 3.0}


def test_shared_drift_is_the_mean_anomaly_over_a_long_enough_window():
    from app.intelligence.baselines import shared_drift

    normal = SimpleNamespace(is_sufficient=True, mean_value=12.0)
    composites = [("R1", 15.0, date(2026, 1, 9)), ("R2", 14.0, date(2026, 6, 2)), ("R3", 16.0, date(2026, 11, 17))]
    baselines = {(r, m): normal for r in ("R1", "R2", "R3") for m in range(1, 13)}
    assert shared_drift(composites, baselines) == 3.0
    # Too short a span to call anything a drift: no correction.
    assert shared_drift(composites[-1:], baselines) == 0.0
    # A composite without a sufficient baseline is left out, not guessed.
    weak = {**baselines, ("R3", 11): SimpleNamespace(is_sufficient=False, mean_value=0.0)}
    assert shared_drift(composites, weak) == 2.5
