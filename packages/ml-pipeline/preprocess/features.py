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

# Trailing window of the shared LST drift removed from lst_clim_anomaly.
# Mirrored in packages/backend/app/services/features/drought_job.py. Chosen
# from the physics (an orbit drift lasts years, weather lasts weeks) before
# any result was looked at, never tuned.
LST_DRIFT_WINDOW_DAYS = 365
# Fewer days than this and the mean is too noisy to call a drift; the row is
# left uncorrected instead. Only the first weeks of the record are affected,
# and those rows have no SPI-3 (90 days of rain) and so no label anyway.
LST_DRIFT_MIN_DAYS = 90

#: Drift-corrected copies of the raw day-LST inputs (`<name>_dc`): the value
#: minus the shared drift on the day it describes (a lag: the drift that many
#: days earlier; a rolling mean: the drift's mean over the same days). The
#: raw inputs carry the MOD11A2 drift (-2.5 C in 2024-25, -4.9 C in 2025-26 against
#: the 2016-2022 normal), so a model trained on earlier years reads a recent
#: normal day as unusually cool. Used by the score-regression model
#: (training/retrain.py, feature set "lst_corrected"), not by the classifier.
DRIFT_CORRECTED_LST = {
    "lst_day_c": "lst_day_c_dc",
    **{f"lst_day_c_lag{k}": f"lst_day_c_lag{k}_dc" for k in LAGS},
    **{f"lst_day_c_rolling{w}": f"lst_day_c_rolling{w}_dc" for w in ROLLING_WINDOWS},
}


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


def _rain_totals(df: pd.DataFrame, window_days: int) -> np.ndarray:
    return _by_region(df, "rainfall_mm").transform(
        lambda s: s.rolling(window_days, min_periods=window_days).sum()
    ).to_numpy()


def state_key(region_id, period) -> str:
    """Key of a per-(region, period) fitted statistic in a saved fit state."""
    return f"{region_id}|{int(period)}"


def fit_spi_params(df: pd.DataFrame, window_days: int, fit_end: date) -> dict[str, list[float]]:
    """Gamma parameters per (region, calendar month), from training-period totals.

    {state_key(region, month): [alpha, beta, n, n_zero]}. Groups that fail
    the SPI guards are absent, and absent groups score NaN, exactly as when
    they are fitted inline.
    """
    values = _rain_totals(df, window_days)
    in_fit = (df["observation_date"] <= pd.Timestamp(fit_end)).to_numpy()
    years = df["observation_date"].dt.year.to_numpy()
    months = df["observation_date"].dt.month

    params: dict[str, list[float]] = {}
    for (region_id, month), idx in df.groupby([df["region_id"], months], sort=False).indices.items():
        x = values[idx]
        ref_mask = in_fit[idx] & ~np.isnan(x)
        ref = x[ref_mask]
        if len(np.unique(years[idx][ref_mask])) < SPI_MIN_YEARS:
            continue
        nonzero = ref[ref > 0]
        if len(nonzero) < SPI_MIN_NONZERO:
            continue
        fitted = _thom_gamma(nonzero)
        if fitted is None:
            continue
        alpha, beta = fitted
        params[state_key(region_id, month)] = [alpha, beta, float(len(ref)), float(len(ref) - len(nonzero))]
    return params


def apply_spi(df: pd.DataFrame, window_days: int, params: dict[str, list[float]]) -> pd.Series:
    """Score every day against fitted (region, month) gamma parameters."""
    values = _rain_totals(df, window_days)
    months = df["observation_date"].dt.month

    spi = np.full(len(df), np.nan)
    for (region_id, month), idx in df.groupby([df["region_id"], months], sort=False).indices.items():
        fitted = params.get(state_key(region_id, month))
        if fitted is None:
            continue
        alpha, beta, n, n_zero = fitted
        q = n_zero / n

        current = values[idx]
        valid = ~np.isnan(current)
        prob = np.full(len(current), np.nan)
        wet = valid & (current > 0)
        prob[wet] = q + (1.0 - q) * gamma.cdf(current[wet], alpha, scale=beta)
        prob[valid & (current <= 0)] = (n_zero + 1) / (2.0 * (n + 1))
        prob = np.clip(prob, _SPI_PROB_EPS, 1.0 - _SPI_PROB_EPS)
        spi[idx] = norm.ppf(prob)
    return pd.Series(spi, index=df.index, name="spi_3month")


def compute_spi(df: pd.DataFrame, window_days: int, fit_end: date) -> pd.Series:
    """SPI on a rolling `window_days` rainfall total (McKee et al. 1993).

    The gamma distribution is fitted per region and calendar month on the
    training period's totals, then every day (train, val and test) is scored
    against that fixed climatology. A zero total uses the centre-of-mass
    probability (n_zero + 1) / (2(n + 1)), as in the backend, so a district
    that is always dry in May does not score as wet.
    """
    return apply_spi(df, window_days, fit_spi_params(df, window_days, fit_end))


def lst_shared_drift(dates: pd.Series, anomaly: pd.Series, window_days: int) -> pd.Series:
    """The slow part of the LST anomaly that every district shares, per row.

    Day t's shared anomaly is the mean over all districts that day; the drift
    is that series' trailing `window_days` mean. Both use only days up to t,
    so the value is known on the forecast date.

    Why it is removed: MOD11A2 day LST reads progressively colder from 2023
    (country mean anomaly -1.8 C in 2023, -5.2 C in 2026) while night LST
    from the same sensor does not, the pattern of Terra's drifting overpass
    time. See MODEL_IMPROVEMENT_REPORT.md. A sensor artefact is shared by
    every district and lasts years; a heat wave lasts weeks. A one-year
    window removes the first and keeps the second. What it also removes is a
    genuinely hot or cold year across the whole country, which is the price
    of this correction and is stated wherever it is reported.
    """
    drift = lst_shared_drift_daily(dates, anomaly, window_days)
    return pd.Series(drift.reindex(dates).to_numpy(), index=anomaly.index)


def lst_shared_drift_daily(dates: pd.Series, anomaly: pd.Series, window_days: int) -> pd.Series:
    """lst_shared_drift as one value per calendar day (every day, no gaps)."""
    daily = anomaly.groupby(dates).mean().sort_index()
    daily = daily.reindex(pd.date_range(daily.index.min(), daily.index.max(), freq="D"))
    return daily.rolling(window_days, min_periods=LST_DRIFT_MIN_DAYS).mean().fillna(0.0)


def add_drift_corrected_lst(df: pd.DataFrame, drift: pd.Series | None) -> pd.DataFrame:
    """The DRIFT_CORRECTED_LST columns. `drift` is lst_shared_drift_daily, None = no correction."""
    dates = df["observation_date"]
    for raw, corrected in DRIFT_CORRECTED_LST.items():
        if drift is None:
            df[corrected] = df[raw].to_numpy()
            continue
        if raw.startswith("lst_day_c_rolling"):
            w = int(raw.removeprefix("lst_day_c_rolling"))
            shift = drift.rolling(w, min_periods=1).mean().reindex(dates).to_numpy()
        else:
            k = int(raw.removeprefix("lst_day_c_lag")) if "_lag" in raw else 0
            shift = drift.reindex(dates - pd.Timedelta(days=k)).to_numpy()
        df[corrected] = df[raw].to_numpy() - shift
    return df


def fit_lst_climatology(df: pd.DataFrame, fit_end: date) -> dict[str, float]:
    """Training-period mean day LST per (region, calendar month)."""
    fit = df[df["observation_date"] <= pd.Timestamp(fit_end)]
    clim = fit.groupby(["region_id", fit["observation_date"].dt.month])["lst_day_c"].mean()
    return {state_key(r, m): float(v) for (r, m), v in clim.items() if pd.notna(v)}


def add_lst_climatology_anomaly(
    df: pd.DataFrame, fit_end: date, drift_window_days: int | None = None,
    climatology: dict[str, float] | None = None, corrected_inputs: bool = False,
) -> pd.DataFrame:
    """LST day minus that region's training-period mean for the same month,
    minus the shared drift (lst_shared_drift).

    This is the anomaly the drought label uses; the backend's drought job
    applies the same drift correction (drought_job.py). It differs from
    `lst_anomaly`, which is a 30-day trailing departure and is only a feature.
    `drift_window_days=0` disables the correction (the earlier behaviour).
    `corrected_inputs` also adds the DRIFT_CORRECTED_LST columns (needs the
    lag and rolling columns), with the same drift.
    """
    window = LST_DRIFT_WINDOW_DAYS if drift_window_days is None else drift_window_days
    month = df["observation_date"].dt.month
    if climatology is None:
        climatology = fit_lst_climatology(df, fit_end)
    keys = [state_key(r, m) for r, m in zip(df["region_id"].to_numpy(), month.to_numpy())]
    clim = np.array([climatology.get(k, np.nan) for k in keys], dtype="float64")
    raw = pd.Series(df["lst_day_c"].to_numpy() - clim, index=df.index)
    drift = None
    if window > 0:
        drift = lst_shared_drift_daily(df["observation_date"], raw, window)
        raw = raw - drift.reindex(df["observation_date"]).to_numpy()
    df["lst_clim_anomaly"] = raw.to_numpy()
    return add_drift_corrected_lst(df, drift) if corrected_inputs else df


def build_features(
    daily: pd.DataFrame, *, spi_window_days: int, fit_end: date, spi_fit_end: date | None = None,
    lst_drift_window_days: int = LST_DRIFT_WINDOW_DAYS, state: dict | None = None,
) -> pd.DataFrame:
    """`state` (preprocess/fit_state.py) supplies the fitted SPI parameters and
    LST climatology instead of refitting them, so serving needs no history."""
    df = daily.reset_index().sort_values(["region_id", "observation_date"], ignore_index=True)
    df = add_temporal(df)
    df = add_lags(df)
    df = add_rolling(df)
    df = add_anomalies(df)
    # SPI may be fitted on a longer record than the other statistics when the
    # training years alone are too short for its gamma fit (PipelineConfig.
    # spi_fit_end). Only the rainfall distribution is shared, never a label.
    if state is None:
        df["spi_3month"] = compute_spi(df, spi_window_days, spi_fit_end or fit_end)
        df = add_lst_climatology_anomaly(df, fit_end, lst_drift_window_days, corrected_inputs=True)
    else:
        df["spi_3month"] = apply_spi(df, spi_window_days, state["spi"])
        df = add_lst_climatology_anomaly(df, fit_end, lst_drift_window_days,
                                         state["lst_climatology"], corrected_inputs=True)
    return df
