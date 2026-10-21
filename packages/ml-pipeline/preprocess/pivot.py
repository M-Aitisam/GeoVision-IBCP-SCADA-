# packages/ml-pipeline/preprocess/pivot.py
"""Stage 3: long -> wide, one row per (region_id, observation_date).

Two things happen before the pivot:

* **As-of dating.** A MODIS composite's value is moved to the last day of its
  window (MetricSpec.available_after_days), because that is the first day it
  could be known. `observation_date` in the output therefore means "the day
  this row describes, using only data available by then".
* **Same-day duplicates are averaged.** Several Sentinel-2 tiles or Sentinel-1
  passes can cover one district on one day; the mean is the district value.
"""
from __future__ import annotations

import pandas as pd

from preprocess.config import METRIC_COLUMNS, METRICS


def region_metadata(observations: pd.DataFrame) -> pd.DataFrame:
    """province/district per region_id (first non-null value seen)."""
    meta = (
        observations[["region_id", "province", "district"]]
        .astype({"province": "object", "district": "object"})
        .groupby("region_id", sort=True)
        .first()
    )
    return meta


def to_wide(observations: pd.DataFrame) -> pd.DataFrame:
    """Pivot to a wide frame indexed by (region_id, observation_date).

    Every column in METRIC_COLUMNS is present, even one with no data, so the
    downstream schema never depends on what happened to be ingested.
    """
    lag_days = observations["column"].astype(str).map(
        {c: spec.available_after_days for c, spec in METRICS.items()}
    )
    dated = observations.assign(
        observation_date=observations["observation_date"]
        + pd.to_timedelta(lag_days, unit="D")
    )

    wide = dated.pivot_table(
        index=["region_id", "observation_date"],
        columns="column",
        values="value",
        aggfunc="mean",
        observed=True,
    )
    wide.columns = wide.columns.astype(str)
    wide.columns.name = None
    wide = wide.reindex(columns=list(METRIC_COLUMNS))
    return wide.sort_index()
