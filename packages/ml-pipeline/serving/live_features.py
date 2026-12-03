# packages/ml-pipeline/serving/live_features.py
"""Feature rows for *today's* forecast, built with the training pipeline's own code.

preprocess.run.run_pipeline() drops every row without a known 14-day-ahead
label, which is exactly the rows a live forecast needs. This module runs the
same stages in the same order (preprocess/run.py, stages 3 to 7b) and stops
before the split:

    pivot.to_wide -> clean.fit_clip_bounds / apply_clip -> clean.reindex_daily
    -> clean.forward_fill -> features.build_features -> target.add_target
    -> horizon.add_horizon_features

Every fitted statistic (clip bounds, SPI gamma, climatologies) is fitted on
the same training years (PipelineConfig.fit_end = 2022-12-31), so a feature
row for a 2026 date is computed exactly as the model saw 2024-26 test rows.
tests/test_serving.py checks that this module and run_pipeline produce
identical features on every row they share.

The reference date for each district is its latest day with a computed
Drought Score. NDVI, SPI-3 and the LST anomaly are all present then, so the
model is never fed a day whose core inputs are still missing (CHIRPS
rainfall usually lags MODIS by a few weeks).
"""
from __future__ import annotations

import pandas as pd

from preprocess import clean, features, horizon, pivot, target
from preprocess.config import PipelineConfig


def build_feature_frame(
    observations: pd.DataFrame, config: PipelineConfig, state: dict | None = None
) -> pd.DataFrame:
    """Every region-day with every feature, labelled or not.

    With `state` (preprocess/fit_state.py, saved in the model artifact) the
    training-period statistics are read rather than fitted, so `observations`
    need only cover recent days; without it they are fitted from
    `observations`, which must then reach back into the training years.
    """
    if state is not None:
        from preprocess import fit_state

        fit_state.validate(state, config)
    meta = pivot.region_metadata(observations)
    wide = pivot.to_wide(observations)
    if state is None:
        bounds = clean.fit_clip_bounds(wide, config.fit_end, config.clip_quantiles)
    else:
        bounds = {k: (lo, hi) for k, (lo, hi) in state["clip_bounds"].items()}
    wide = clean.apply_clip(wide, bounds)
    daily = clean.forward_fill(clean.reindex_daily(wide))
    frame = features.build_features(daily, spi_window_days=config.spi_window_days, fit_end=config.fit_end,
                                    spi_fit_end=config.spi_fit_end,
                                    lst_drift_window_days=config.lst_drift_window_days,
                                    state=state)
    frame = frame.merge(meta, left_on="region_id", right_index=True, how="left")
    frame = target.add_target(frame, config.horizon_days, use_vci=config.use_vci_for_ndvi,
                              fit_end=config.fit_end)
    return horizon.add_horizon_features(
        frame, horizon_days=config.horizon_days, spi_window_days=config.spi_window_days,
        fit_end=config.fit_end, leave_one_year_out=config.loyo_climatology,
        tables=None if state is None else state["climatology"],
    )


def latest_rows(frame: pd.DataFrame) -> pd.DataFrame:
    """Per region, the latest day whose Drought Score could be computed."""
    usable = frame[frame["drought_score"].notna()]
    idx = usable.groupby("region_id")["observation_date"].idxmax()
    return usable.loc[idx].sort_values("region_id").reset_index(drop=True)


def observed_classes(frame: pd.DataFrame) -> pd.DataFrame:
    """(region_id, observation_date, drought_class) for every day with a class:
    the ground truth for scoring past forecasts once their target date arrives."""
    known = frame[frame["drought_class"].notna()]
    return known[["region_id", "observation_date", "drought_class", "drought_score"]].reset_index(drop=True)
