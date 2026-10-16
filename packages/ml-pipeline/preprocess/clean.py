# packages/ml-pipeline/preprocess/clean.py
"""Stage 4-5: outlier clipping, daily timeline, bounded forward-fill.

Order matters and is deliberate:

1. Clip bounds are FITTED on the training period only, then applied to every
   row. Fitting on the whole series would let 2024 values shape how 2018 is
   cleaned, which leaks the test set into training.
2. Clipping runs on real observations, before any value is carried forward,
   so a filled day can never be counted twice in a percentile.
3. The daily grid is built next, then each metric is forward-filled only as
   far as its own cadence allows (MetricSpec.ffill_days). Anything older stays
   NaN. XGBoost handles NaN natively, and an honest gap beats a stale value.
"""
from __future__ import annotations

from datetime import date

import pandas as pd

from preprocess.config import METRICS


def fit_clip_bounds(
    wide: pd.DataFrame, fit_end: date, quantiles: tuple[float, float]
) -> dict[str, tuple[float, float]]:
    """Per-metric (low, high) percentile bounds from rows up to fit_end."""
    dates = wide.index.get_level_values("observation_date")
    fit_rows = wide[dates <= pd.Timestamp(fit_end)]
    bounds: dict[str, tuple[float, float]] = {}
    for column, spec in METRICS.items():
        if not spec.clip:
            continue
        values = fit_rows[column].dropna()
        if values.empty:
            continue
        low, high = values.quantile(list(quantiles)).tolist()
        bounds[column] = (float(low), float(high))
    return bounds


def apply_clip(wide: pd.DataFrame, bounds: dict[str, tuple[float, float]]) -> pd.DataFrame:
    out = wide.copy()
    for column, (low, high) in bounds.items():
        out[column] = out[column].clip(lower=low, upper=high)
    return out


def reindex_daily(wide: pd.DataFrame) -> pd.DataFrame:
    """Every region gets every day from the global first to last date.

    A shared calendar is what makes a lag of 7 rows mean 7 days.
    """
    regions = wide.index.get_level_values("region_id").unique().sort_values()
    dates = wide.index.get_level_values("observation_date")
    calendar = pd.date_range(dates.min(), dates.max(), freq="D")
    full = pd.MultiIndex.from_product(
        [regions, calendar], names=["region_id", "observation_date"]
    )
    return wide.reindex(full)


def forward_fill(daily: pd.DataFrame) -> pd.DataFrame:
    """Carry each metric forward per region, at most its cadence in days."""
    out = daily.copy()
    by_limit: dict[int, list[str]] = {}
    for column, spec in METRICS.items():
        if spec.ffill_days > 0:
            by_limit.setdefault(spec.ffill_days, []).append(column)
    grouped = out.groupby(level="region_id", sort=False)
    for limit, columns in by_limit.items():
        out[columns] = grouped[columns].ffill(limit=limit)
    return out


def null_fractions(frame: pd.DataFrame) -> dict[str, float]:
    return {c: float(frame[c].isna().mean()) for c in METRICS}
