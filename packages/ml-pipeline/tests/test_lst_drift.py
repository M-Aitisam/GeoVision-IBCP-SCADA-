# packages/ml-pipeline/tests/test_lst_drift.py
"""The country-wide MOD11A2 drift correction (features.lst_shared_drift).

Synthetic tests pin what the estimator removes and what it keeps. The last
test runs the real pipeline on the real export, with and without the
correction, and checks the fix's signature: it barely touches the training
years and moves a large share of the test years' labels, because the drift
only exists from 2023 on. It is skipped when the export is not present.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pandas as pd
import pytest

from preprocess import features
from preprocess.config import DEFAULT_INPUT, TARGET_COLUMN, PipelineConfig

FIT_END = date(2018, 12, 31)


def _daily(days: int, regions: int = 6, start: str = "2016-01-01") -> pd.DataFrame:
    """A daily grid where every district sits exactly on its own climatology."""
    dates = pd.date_range(start, periods=days, freq="D")
    rows = []
    for r in range(regions):
        base = 25.0 + 3 * r + 8 * np.sin(2 * np.pi * dates.dayofyear / 365.25)
        rows.append(pd.DataFrame({"region_id": f"R{r}", "observation_date": dates, "lst_day_c": base}))
    return pd.concat(rows, ignore_index=True)


def _anomaly(df: pd.DataFrame, window: int) -> pd.Series:
    out = features.add_lst_climatology_anomaly(df.copy(), FIT_END, drift_window_days=window)
    return out["lst_clim_anomaly"]


def test_a_long_shared_shift_is_removed():
    """Every district 4 C colder from 2020 on, as the sensor drift looks."""
    clean = _daily(6 * 365)
    df = clean.copy()
    df.loc[df.observation_date >= "2020-01-01", "lst_day_c"] -= 4.0
    raw, fixed, truth = _anomaly(df, 0), _anomaly(df, 365), _anomaly(clean, 0)
    year_later = df.observation_date >= "2021-01-01"
    assert (raw - truth)[year_later].mean() == pytest.approx(-4.0, abs=0.1)
    # A full window into the shift, the correction has caught all of it: what
    # is left is the anomaly as it would have been without the shift.
    assert (fixed - truth)[year_later].abs().mean() < 0.2


def test_a_short_nationwide_heat_wave_survives():
    """Three weeks of +5 C everywhere is weather, and drought signal."""
    clean = _daily(6 * 365)
    df = clean.copy()
    wave = (df.observation_date >= "2020-06-01") & (df.observation_date < "2020-06-22")
    df.loc[wave, "lst_day_c"] += 5.0
    kept = (_anomaly(df, 365) - _anomaly(clean, 365))[wave].mean()
    # 21 days of +5 moves a 365-day mean by at most ~0.3 C, so ~95% remains.
    assert kept > 4.7


def test_a_single_district_anomaly_is_untouched():
    """The correction removes only what districts share."""
    df = _daily(6 * 365)
    hot = (df.region_id == "R0") & (df.observation_date >= "2020-01-01")
    df.loc[hot, "lst_day_c"] += 3.0
    fixed = _anomaly(df, 365)
    late = df.observation_date >= "2021-01-01"
    others = late & (df.region_id != "R0")
    # R0's own anomaly stays; with 6 districts, a sixth of it is shared.
    assert fixed[late & (df.region_id == "R0")].mean() == pytest.approx(3.0 * 5 / 6, abs=0.1)
    assert fixed[others].mean() == pytest.approx(-3.0 / 6, abs=0.1)


def test_the_drift_never_reads_the_future():
    df = _daily(6 * 365)
    df.loc[df.observation_date >= "2020-01-01", "lst_day_c"] -= 4.0
    cut = pd.Timestamp("2020-06-30")
    full = _anomaly(df, 365)[df.observation_date <= cut].to_numpy()
    truncated_frame = df[df.observation_date <= cut].reset_index(drop=True)
    truncated = _anomaly(truncated_frame, 365).to_numpy()
    np.testing.assert_allclose(full, truncated)


def test_window_zero_is_the_uncorrected_anomaly():
    df = _daily(4 * 365)
    df.loc[df.observation_date >= "2018-01-01", "lst_day_c"] -= 4.0
    month = df.observation_date.dt.month
    fit = df[df.observation_date <= pd.Timestamp(FIT_END)]
    clim = fit.groupby(["region_id", fit.observation_date.dt.month])["lst_day_c"].mean()
    expected = df.lst_day_c.to_numpy() - clim.reindex(pd.MultiIndex.from_arrays([df.region_id, month])).to_numpy()
    np.testing.assert_allclose(_anomaly(df, 0).to_numpy(), expected)


def _corrected_inputs(df: pd.DataFrame) -> pd.DataFrame:
    df = df.assign(ndvi=0.3, rainfall_mm=1.0)  # the other lagged / rolled inputs, constant
    df = features.add_rolling(features.add_lags(df.sort_values(["region_id", "observation_date"],
                                                               ignore_index=True)))
    return features.add_lst_climatology_anomaly(df, FIT_END, drift_window_days=365, corrected_inputs=True)


def test_drift_corrected_inputs_remove_the_shift_and_never_read_the_future():
    """The *_dc inputs: raw day LST minus the drift of the day(s) each describes."""
    clean = _daily(6 * 365)
    df = clean.copy()
    df.loc[df.observation_date >= "2020-01-01", "lst_day_c"] -= 4.0
    out, ref = _corrected_inputs(df), _corrected_inputs(clean)
    assert set(features.DRIFT_CORRECTED_LST.values()) <= set(out.columns)
    later = out.observation_date >= "2021-02-01"
    for raw, dc in features.DRIFT_CORRECTED_LST.items():
        # A year into the shift, the corrected input is back where it was without it.
        assert (out[dc] - ref[dc])[later].abs().mean() < 0.2, dc
        assert (out[raw] - ref[raw])[later].mean() == pytest.approx(-4.0, abs=0.01), raw
    # A lag is the same district's corrected value that many days earlier.
    by = out.set_index(["region_id", "observation_date"])
    for k in features.LAGS:
        back = by["lst_day_c_dc"].groupby(level=0).shift(k)
        np.testing.assert_allclose(by[f"lst_day_c_lag{k}_dc"].dropna(), back.dropna().loc[by[f"lst_day_c_lag{k}_dc"].dropna().index])
    cut = pd.Timestamp("2020-06-30")
    full = out[out.observation_date <= cut].set_index(["region_id", "observation_date"]).sort_index()
    part = _corrected_inputs(df[df.observation_date <= cut].reset_index(drop=True))
    part = part.set_index(["region_id", "observation_date"]).sort_index()
    for dc in features.DRIFT_CORRECTED_LST.values():
        np.testing.assert_allclose(full[dc].to_numpy(), part[dc].to_numpy(), err_msg=dc)


def test_too_little_history_is_left_uncorrected():
    df = _daily(60)
    df["lst_day_c"] -= 4.0
    assert (features.lst_shared_drift(df.observation_date, pd.Series(-4.0, index=df.index), 365) == 0).all()


# ------------------------------------------------------------- real export


@pytest.fixture(scope="module")
def labels_with_and_without_fix():
    if not DEFAULT_INPUT.exists():
        pytest.skip(f"real export not present at {DEFAULT_INPUT}")
    from preprocess.load import load_observations
    from preprocess.run import run_pipeline

    observations, _ = load_observations(DEFAULT_INPUT, log=lambda _m: None)
    out = {}
    for window in (0, PipelineConfig().lst_drift_window_days):
        splits, _ = run_pipeline(observations, replace(PipelineConfig(), lst_drift_window_days=window),
                                 log=lambda _m: None)
        out[window] = splits
    return out


def _changed_share(before: pd.DataFrame, after: pd.DataFrame) -> float:
    key = ["region_id", "observation_date"]
    joined = after[key + [TARGET_COLUMN]].merge(before[key + [TARGET_COLUMN]], on=key, suffixes=("", "_raw"))
    known = joined[TARGET_COLUMN].notna() & joined[f"{TARGET_COLUMN}_raw"].notna()
    return float((joined[TARGET_COLUMN][known] != joined[f"{TARGET_COLUMN}_raw"][known]).mean())


def test_fix_signature_on_the_real_export(labels_with_and_without_fix):
    """Under 5% of training labels move, over 20% of test labels do.

    The drift starts in 2023, so a correction that rewrote the training
    years would be removing weather, not the artefact. The window was fixed
    at 365 days before this was measured; it is a check, not a target.
    """
    raw = labels_with_and_without_fix[0]
    fixed = labels_with_and_without_fix[PipelineConfig().lst_drift_window_days]
    assert _changed_share(raw["training"], fixed["training"]) < 0.05
    assert _changed_share(raw["test"], fixed["test"]) > 0.20
