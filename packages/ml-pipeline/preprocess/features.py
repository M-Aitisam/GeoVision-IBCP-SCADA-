# packages/ml-pipeline/preprocess/features.py
"""Stage 6: feature engineering on the daily grid.

Input is the flat daily frame (one row per region per day, sorted by region
then date, no gaps), so a shift of k rows within a region is exactly k days.

Everything here looks only backwards in time. The two fitted quantities (SPI
gamma parameters, LST monthly climatology) are fitted on the training period
only; see PipelineConfig.fit_end.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd
from scipy.stats import gamma, norm

LAG_METRICS = ("ndvi", "lst_day_c", "rainfall_mm")
LAGS = (1, 7, 14)
ROLLING_METRICS = ("ndvi", "lst_day_c", "rainfall_mm")
ROLLING_WINDOWS = (7, 14, 30)

# Meteorological seasons: 0 winter (DJF), 1 spring (MAM), 2 summer (JJA),
# 3 autumn (SON). Summer here is also Pakistan's monsoon onset.
_SEASON_BY_MONTH = {12: 0, 1: 0, 2: 0, 3: 1, 4: 1, 5: 1, 6: 2, 7: 2, 8: 2, 9: 3, 10: 3, 11: 3}

# SPI fit guards, mirroring the backend's drought_service: with too few
# years, or too few rainy samples, the gamma shape is not identifiable.
SPI_MIN_YEARS = 3
SPI_MIN_NONZERO = 30
_SPI_PROB_EPS = 1e-6


def _by_region(df: pd.DataFrame, column: str):
    return df.groupby("region_id", sort=False)[column]


def add_lags(df: pd.DataFrame) -> pd.DataFrame:
    for metric in LAG_METRICS:
        grouped = _by_region(df, metric)
        for lag in LAGS:
            df[f"{metric}_lag{lag}"] = grouped.shift(lag)
    return df


def add_rolling(df: pd.DataFrame) -> pd.DataFrame:
    for metric in ROLLING_METRICS:
        grouped = _by_region(df, metric)
        for window in ROLLING_WINDOWS:
            # Rainfall needs a complete record: a 30-day mean over 12 days is
            # not a 30-day mean. Composites are already forward-filled, so
            # half a window is enough.
            min_periods = window if metric == "rainfall_mm" else max(1, window // 2)
            df[f"{metric}_rolling{window}"] = grouped.transform(
                lambda s, w=window, m=min_periods: s.rolling(w, min_periods=m).mean()
            )
    return df


def add_anomalies(df: pd.DataFrame) -> pd.DataFrame:
    """Short-term departure: current value minus its trailing 30-day mean."""
    df["ndvi_anomaly"] = df["ndvi"] - df["ndvi_rolling30"]
    df["lst_anomaly"] = df["lst_day_c"] - df["lst_day_c_rolling30"]
    return df


def add_temporal(df: pd.DataFrame) -> pd.DataFrame:
    dates = df["observation_date"]
    df["year"] = dates.dt.year.astype("int16")
    df["month"] = dates.dt.month.astype("int8")
    df["day_of_year"] = dates.dt.dayofyear.astype("int16")
    df["season"] = df["month"].map(_SEASON_BY_MONTH).astype("int8")
    return df


def _thom_gamma(nonzero: np.ndarray) -> tuple[float, float] | None:
    """Thom (1958) maximum-likelihood gamma estimate, same as the backend."""
    mean = float(nonzero.mean())
    a_stat = np.log(mean) - float(np.log(nonzero).mean())
    if a_stat <= 1e-12:
        return None
    alpha = (1.0 + np.sqrt(1.0 + 4.0 * a_stat / 3.0)) / (4.0 * a_stat)
    return float(alpha), mean / float(alpha)


def compute_spi(df: pd.DataFrame, window_days: int, fit_end: date) -> pd.Series:
    """SPI on a rolling `window_days` rainfall total (McKee et al. 1993).

    The gamma distribution is fitted per region and calendar month on the
    training period's totals, then every day (train, val and test) is scored
    against that fixed climatology. A zero total uses the centre-of-mass
    probability (n_zero + 1) / (2(n + 1)), as in the backend, so a district
    that is always dry in May does not score as wet.
    """
    totals = _by_region(df, "rainfall_mm").transform(
        lambda s: s.rolling(window_days, min_periods=window_days).sum()
    )
    values = totals.to_numpy()
    in_fit = (df["observation_date"] <= pd.Timestamp(fit_end)).to_numpy()
    years = df["observation_date"].dt.year.to_numpy()
    months = df["observation_date"].dt.month

    spi = np.full(len(df), np.nan)
    for _, idx in df.groupby([df["region_id"], months], sort=False).indices.items():
        x = values[idx]
        ref_mask = in_fit[idx] & ~np.isnan(x)
        ref = x[ref_mask]
        if len(np.unique(years[idx][ref_mask])) < SPI_MIN_YEARS:
            continue
        nonzero = ref[ref > 0]
        if len(nonzero) < SPI_MIN_NONZERO:
            continue
        params = _thom_gamma(nonzero)
        if params is None:
            continue
        alpha, beta = params
        n, n_zero = len(ref), len(ref) - len(nonzero)
        q = n_zero / n

        current = x
        valid = ~np.isnan(current)
        prob = np.full(len(current), np.nan)
        wet = valid & (current > 0)
        prob[wet] = q + (1.0 - q) * gamma.cdf(current[wet], alpha, scale=beta)
        prob[valid & (current <= 0)] = (n_zero + 1) / (2.0 * (n + 1))
        prob = np.clip(prob, _SPI_PROB_EPS, 1.0 - _SPI_PROB_EPS)
        spi[idx] = norm.ppf(prob)
    return pd.Series(spi, index=df.index, name="spi_3month")


def add_lst_climatology_anomaly(df: pd.DataFrame, fit_end: date) -> pd.DataFrame:
    """LST day minus that region's training-period mean for the same month.

    This is the anomaly the drought label uses (the backend computes it
    against gv_metric_baselines the same way). It differs from `lst_anomaly`,
    which is a 30-day trailing departure and is only a feature.
    """
    month = df["observation_date"].dt.month
    fit = df[df["observation_date"] <= pd.Timestamp(fit_end)]
    clim = fit.groupby(["region_id", fit["observation_date"].dt.month])["lst_day_c"].mean()
    clim.index = clim.index.set_names(["region_id", "month"])
    keys = pd.MultiIndex.from_arrays([df["region_id"], month], names=["region_id", "month"])
    df["lst_clim_anomaly"] = df["lst_day_c"].to_numpy() - clim.reindex(keys).to_numpy()
    return df


def build_features(
    daily: pd.DataFrame, *, spi_window_days: int, fit_end: date, spi_fit_end: date | None = None
) -> pd.DataFrame:
    df = daily.reset_index().sort_values(["region_id", "observation_date"], ignore_index=True)
    df = add_temporal(df)
    df = add_lags(df)
    df = add_rolling(df)
    df = add_anomalies(df)
    # SPI may be fitted on a longer record than the other statistics when the
    # training years alone are too short for its gamma fit (PipelineConfig.
    # spi_fit_end). Only the rainfall distribution is shared, never a label.
    df["spi_3month"] = compute_spi(df, spi_window_days, spi_fit_end or fit_end)
    df = add_lst_climatology_anomaly(df, fit_end)
    return df
