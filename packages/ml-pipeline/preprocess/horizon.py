# packages/ml-pipeline/preprocess/horizon.py
"""Stage 7b: features about where the drought score is heading.

The target is the class `horizon` days ahead, and the score usually sits
near a class boundary (test median 61, Watch/Moderate cut at 60). So the
useful question is which way the score is moving. These features answer it:

* **Momentum**: drought score and SPI-3 change over the last 7 and 14 days.
* **Seasonal expectation**: each district's typical score on this day of
  the year and `horizon` days later. The difference is the expected seasonal
  change (crop green-up or senescence), which varies by district.
* **Rain still to come**: rainfall in the last 90 - horizon days (the part of
  today's SPI window still inside the window at the target date), plus the
  district's typical rainfall over the next `horizon` days.

Climatologies are fitted on training years only (PipelineConfig.fit_end).
Training rows use a leave-one-year-out climatology
(PipelineConfig.loyo_climatology), so a row's own year, and with it the
row's target, never feeds its features. They are a district's long-run
average, not the future of that particular year.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd

MOMENTUM_LAGS = (7, 14)
# Half-width (days) of the circular smoothing on day-of-year climatologies.
# Seven training years per day is too few for a stable daily mean.
CLIM_SMOOTH_DAYS = 7


def _by_region(df: pd.DataFrame, column: str):
    return df.groupby("region_id", sort=False)[column]


def add_momentum(df: pd.DataFrame) -> pd.DataFrame:
    for lag in MOMENTUM_LAGS:
        df[f"drought_score_delta{lag}"] = df["drought_score"] - _by_region(df, "drought_score").shift(lag)
        df[f"spi_3month_delta{lag}"] = df["spi_3month"] - _by_region(df, "spi_3month").shift(lag)
    return df


def _doy_sums(df: pd.DataFrame, column: str, fit_end: date):
    """Per-year (region x 366) sums and counts of `column` over the fit period."""
    fit = df[(df["observation_date"] <= pd.Timestamp(fit_end)) & df[column].notna()]
    regions = pd.Index(sorted(df["region_id"].unique()))
    years = sorted(fit["observation_date"].dt.year.unique())
    sums = np.zeros((len(years), len(regions), 366))
    counts = np.zeros_like(sums)
    r = regions.get_indexer(fit["region_id"])
    y = pd.Index(years).get_indexer(fit["observation_date"].dt.year)
    d = fit["day_of_year"].to_numpy().astype(int) - 1
    np.add.at(sums, (y, r, d), fit[column].to_numpy())
    np.add.at(counts, (y, r, d), 1.0)
    return regions, years, sums, counts


def _smooth(sums: np.ndarray, counts: np.ndarray) -> np.ndarray:
    """Circular (Dec 31 -> Jan 1) moving mean over +/- CLIM_SMOOTH_DAYS, pooled over years."""
    w = CLIM_SMOOTH_DAYS
    k = 2 * w + 1

    def window(a: np.ndarray) -> np.ndarray:
        padded = np.concatenate([a[:, -w:], a, a[:, :w]], axis=1)
        c = np.concatenate([np.zeros((len(a), 1)), np.cumsum(padded, axis=1)], axis=1)
        return c[:, k:] - c[:, :-k]

    s, n = window(sums), window(counts)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(n > 0, s / n, np.nan)


def _climatologies(df: pd.DataFrame, column: str, fit_end: date, leave_one_year_out: bool):
    """The full training-period table, plus one table per training year that
    leaves that year out (only when leave_one_year_out).

    Training rows read their own year's leave-one-out table. Without this, a
    training row's "typical score 14 days ahead" would partly average in
    that same row's actual future score (its target). The share is small, but
    it inflates training scores. Validation and test rows read the full table,
    which contains no data from their years anyway.
    """
    regions, years, sums, counts = _doy_sums(df, column, fit_end)
    full = _smooth(sums.sum(axis=0), counts.sum(axis=0))
    per_year = {}
    if leave_one_year_out and len(years) > 1:
        total_s, total_c = sums.sum(axis=0), counts.sum(axis=0)
        per_year = {yr: _smooth(total_s - sums[i], total_c - counts[i]) for i, yr in enumerate(years)}
    return regions, full, per_year


def _lookup(df: pd.DataFrame, regions: pd.Index, full: np.ndarray, per_year: dict,
            doy: np.ndarray) -> np.ndarray:
    row = regions.get_indexer(df["region_id"])
    years = df["observation_date"].dt.year.to_numpy()
    out = np.full(len(df), np.nan)
    use_full = np.ones(len(df), dtype=bool)
    for yr, table in per_year.items():
        mask = (years == yr) & (row >= 0)
        out[mask] = table[row[mask], doy[mask] - 1]
        use_full &= ~(years == yr)
    mask = use_full & (row >= 0)
    out[mask] = full[row[mask], doy[mask] - 1]
    return out


def _next_days_sum(table: np.ndarray, horizon_days: int) -> np.ndarray:
    """Sum of the daily climatology over the next `horizon_days` days, per start day."""
    wrapped = np.concatenate([table, table[:, :horizon_days]], axis=1)
    csum = np.concatenate([np.zeros((len(table), 1)), np.nancumsum(wrapped, axis=1)], axis=1)
    return csum[:, 1 + horizon_days: 367 + horizon_days] - csum[:, 1:367]


def fit_climatology_tables(df: pd.DataFrame, fit_end: date) -> dict:
    """The full (all training years) smoothed daily climatologies, for a saved
    fit state. Serving rows are never in a training year, so they only ever
    read these full tables; the leave-one-year-out tables are training-only."""
    out: dict = {}
    for column in ("drought_score", "rainfall_mm"):
        regions, full, _ = _climatologies(df, column, fit_end, leave_one_year_out=False)
        out[column] = {"regions": [str(r) for r in regions], "table": full.tolist()}
    return out


def _from_state(tables: dict, column: str):
    entry = tables[column]
    table = np.array(entry["table"], dtype="float64")
    return pd.Index(entry["regions"]), table, {}


def add_seasonal_expectation(df: pd.DataFrame, horizon_days: int, fit_end: date,
                             leave_one_year_out: bool = True,
                             tables: dict | None = None) -> pd.DataFrame:
    doy = df["day_of_year"].to_numpy().astype(int)
    ahead = (doy - 1 + horizon_days) % 366 + 1

    if tables is not None:
        regions, full, per_year = _from_state(tables, "drought_score")
    else:
        regions, full, per_year = _climatologies(df, "drought_score", fit_end, leave_one_year_out)
    df["score_clim_now"] = _lookup(df, regions, full, per_year, doy)
    df["score_clim_ahead"] = _lookup(df, regions, full, per_year, ahead)
    df["score_clim_change"] = df["score_clim_ahead"] - df["score_clim_now"]
    df["score_vs_clim"] = df["drought_score"] - df["score_clim_now"]

    # Typical rainfall over the next `horizon` days, from the daily rainfall
    # climatology, read off at today's day of year.
    if tables is not None:
        regions, full, per_year = _from_state(tables, "rainfall_mm")
    else:
        regions, full, per_year = _climatologies(df, "rainfall_mm", fit_end, leave_one_year_out)
    df["rain_clim_next"] = _lookup(
        df, regions, _next_days_sum(full, horizon_days),
        {yr: _next_days_sum(t, horizon_days) for yr, t in per_year.items()}, doy,
    )
    return df


def add_rain_carryover(df: pd.DataFrame, spi_window_days: int, horizon_days: int) -> pd.DataFrame:
    keep = spi_window_days - horizon_days
    df["rain_carryover"] = _by_region(df, "rainfall_mm").transform(
        lambda s: s.rolling(keep, min_periods=keep).sum()
    )
    return df


def add_horizon_features(
    df: pd.DataFrame, *, horizon_days: int, spi_window_days: int, fit_end: date,
    leave_one_year_out: bool = True, tables: dict | None = None,
) -> pd.DataFrame:
    """`tables` (fit_climatology_tables, from a saved fit state) replaces the
    climatologies fitted from history; used only for rows after fit_end."""
    df = add_momentum(df)
    df = add_seasonal_expectation(df, horizon_days, fit_end, leave_one_year_out, tables)
    df = add_rain_carryover(df, spi_window_days, horizon_days)
    return df
