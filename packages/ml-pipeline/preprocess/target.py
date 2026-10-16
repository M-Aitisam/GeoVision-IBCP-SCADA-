# packages/ml-pipeline/preprocess/target.py
"""Stage 7: the drought label, and the forecast target built from it.

The composite is the project's Module 9.2 Drought Score, with the weights and
bands of packages/backend/app/services/features/drought_service.py:

    score = 0.4 × NDVI_scaled + 0.4 × SPI_scaled + 0.2 × LST_scaled

Each component is scaled to 0-100 where HIGHER = HEALTHIER, so a low score is
severe drought. The class is then encoded 0 = Normal ... 4 = Extreme:

    score 80-100 → 0 Normal     60-79 → 1 Watch     40-59 → 2 Moderate
    score 20-39  → 3 Severe      0-19 → 4 Extreme

**NDVI scaling (PipelineConfig.use_vci_for_ndvi).**

* Backend (``False``, default): NDVI_scaled = (NDVI + 1) / 2 × 100. District NDVI in
  Pakistan sits around 0.06-0.67, so NDVI_scaled never drops below ~53. Its
  0.4 weight then adds at least ~21 points, the score can't fall under 20,
  and Extreme is unreachable. It also compares a desert district against
  an irrigated one on the same scale.
* VCI (``True``, `--vci`): Vegetation Condition Index (Kogan 1995, used in
  WMO/FAO drought monitoring), VCI = (NDVI - NDVI_min) / (NDVI_max - NDVI_min)
  × 100. Min and max are that district's values for the same calendar month
  over the training years. So 0 means "the worst this district has looked
  in this month" and 100 means "the best". Bounds are fitted on training
  years only, and later values outside them are clipped to 0-100.

**Why the training target is the class 14 days later, not today's class.**
Today's class is a fixed formula over today's NDVI, SPI and LST, which are all
features. A model trained to predict it would just rediscover the formula
and score near-perfectly while learning nothing useful. The target is
therefore `drought_class` shifted forward by the horizon (a two-week forecast),
and today's class stays available as a feature.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

import numpy as np
import pandas as pd

from preprocess.config import TARGET_COLUMN

# Mirrored from drought_service.py. Change them there first.
WEIGHT_NDVI, WEIGHT_SPI, WEIGHT_LST = 0.4, 0.4, 0.2
NDVI_MIN, NDVI_MAX = -1.0, 1.0
SPI_MIN, SPI_MAX = -3.0, 3.0
LST_ANOMALY_MIN_C, LST_ANOMALY_MAX_C = -5.0, 5.0  # settings.DROUGHT_LST_ANOMALY_*_C

CLASS_NAMES = ("Normal", "Watch", "Moderate", "Severe", "Extreme")
# Inclusive lower score bound for classes 0..3; anything below 20 is Extreme.
_CLASS_FLOORS = (80, 60, 40, 20)
# A district-month whose training NDVI range is narrower than this has no
# usable VCI. Its VCI is left NaN instead of amplifying noise.
VCI_MIN_RANGE = 0.02


def scale_ndvi(ndvi: pd.Series) -> pd.Series:
    return ((ndvi - NDVI_MIN) / (NDVI_MAX - NDVI_MIN) * 100.0).clip(0, 100)


def fit_vci_bounds(df: pd.DataFrame, fit_end: date) -> pd.DataFrame:
    """Per (region_id, month) NDVI min and max over rows up to fit_end."""
    fit = df[df["observation_date"] <= pd.Timestamp(fit_end)]
    bounds = fit.groupby(["region_id", fit["observation_date"].dt.month])["ndvi"].agg(["min", "max"])
    bounds.index = bounds.index.set_names(["region_id", "month"])
    return bounds


def compute_vci(df: pd.DataFrame, bounds: pd.DataFrame) -> pd.Series:
    """VCI on 0-100 for every row, using the fitted per-district monthly bounds."""
    keys = pd.MultiIndex.from_arrays(
        [df["region_id"], df["observation_date"].dt.month], names=["region_id", "month"]
    )
    b = bounds.reindex(keys)
    low, high = b["min"].to_numpy(), b["max"].to_numpy()
    span = high - low
    with np.errstate(invalid="ignore", divide="ignore"):
        vci = (df["ndvi"].to_numpy() - low) / span * 100.0
    vci[~(span >= VCI_MIN_RANGE)] = np.nan
    return pd.Series(np.clip(vci, 0, 100), index=df.index, name="vci")


def scale_spi(spi: pd.Series) -> pd.Series:
    return ((spi - SPI_MIN) / (SPI_MAX - SPI_MIN) * 100.0).clip(0, 100)


def scale_lst(anomaly: pd.Series) -> pd.Series:
    """Reverse-scaled: hotter than normal gives a lower (worse) value."""
    span = LST_ANOMALY_MAX_C - LST_ANOMALY_MIN_C
    return ((LST_ANOMALY_MAX_C - anomaly) / span * 100.0).clip(0, 100)


def drought_score(
    ndvi: pd.Series,
    spi: pd.Series,
    lst_anomaly: pd.Series,
    ndvi_scaled: Optional[pd.Series] = None,
) -> pd.Series:
    """Composite score, rounded like the backend. NaN if any input is missing:
    re-weighting the other two would produce a number that means something else.

    `ndvi_scaled` (already 0-100, e.g. VCI) replaces the backend NDVI scaling.
    """
    vegetation = scale_ndvi(ndvi) if ndvi_scaled is None else ndvi_scaled
    raw = (
        WEIGHT_NDVI * vegetation
        + WEIGHT_SPI * scale_spi(spi)
        + WEIGHT_LST * scale_lst(lst_anomaly)
    )
    return raw.clip(0, 100).round()


def classify(score: pd.Series) -> pd.Series:
    """0 Normal .. 4 Extreme; <NA> where the score is missing."""
    values = score.to_numpy(dtype="float64")
    classes = np.select(
        [values >= floor for floor in _CLASS_FLOORS], range(len(_CLASS_FLOORS)), default=4
    )
    out = pd.Series(classes, index=score.index, dtype="Int8")
    out[np.isnan(values)] = pd.NA
    return out


def add_target(
    df: pd.DataFrame,
    horizon_days: int,
    *,
    use_vci: bool = False,
    fit_end: Optional[date] = None,
) -> pd.DataFrame:
    ndvi_scaled = None
    if use_vci:
        if fit_end is None:
            raise ValueError("use_vci=True needs fit_end to fit the VCI bounds")
        df["vci"] = compute_vci(df, fit_vci_bounds(df, fit_end))
        ndvi_scaled = df["vci"]
    df["drought_score"] = drought_score(
        df["ndvi"], df["spi_3month"], df["lst_clim_anomaly"], ndvi_scaled=ndvi_scaled
    )
    df["drought_class"] = classify(df["drought_score"])
    df[TARGET_COLUMN] = df.groupby("region_id", sort=False)["drought_class"].shift(-horizon_days)
    return df
