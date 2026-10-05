# packages/ml-pipeline/tests/test_preprocess.py
"""Preprocessing pipeline tests on a small synthetic export.

The sample mimics the real long format (one row per metric per region per
source image) for 2 districts over 4 years, which is the smallest span that
lets SPI fit 3 training years and still leaves validation and test periods.
"""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pandas as pd
import pytest

from preprocess import clean, pivot, target
from preprocess.config import TARGET_COLUMN, PipelineConfig
from preprocess.load import filter_observations
from preprocess.run import NON_FEATURE_COLUMNS, run_pipeline

CONFIG = PipelineConfig(
    train_end=date(2018, 12, 31),
    val_end=date(2019, 6, 30),
    horizon_days=14,
)


def _rows(region, dates, dataset, metric, values, quality=None):
    return pd.DataFrame(
        {
            "region_id": region,
            "province": "Sindh",
            "district": f"District {region}",
            "observation_date": [d.strftime("%Y-%m-%d") for d in dates],
            "dataset": dataset,
            "metric": metric,
            "value": values,
            "quality_status": quality,
        }
    )


def make_sample(seed: int = 7, start="2016-01-01", end="2019-12-31") -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    parts = []
    for region in ("101", "102"):
        daily = pd.date_range(start, end, freq="D")
        season = np.sin(2 * np.pi * (daily.dayofyear - 150) / 365)
        # Monsoon-shaped rain with dry days.
        rain = np.where(rng.random(len(daily)) < 0.3 + 0.2 * season, rng.gamma(1.5, 4.0, len(daily)), 0.0)
        parts.append(_rows(region, daily, "chirps", "rainfall_mm", rain))

        ndvi_dates = pd.date_range(start, end, freq="16D")
        ndvi = 0.3 + 0.15 * np.sin(2 * np.pi * ndvi_dates.dayofyear / 365) + rng.normal(0, 0.02, len(ndvi_dates))
        parts.append(_rows(region, ndvi_dates, "mod13q1", "ndvi", ndvi))
        parts.append(_rows(region, ndvi_dates, "mod13q1", "evi", ndvi * 0.7))
        parts.append(_rows(region, ndvi_dates, "mod13q1", "detailed_qa", 2062.0))  # unmapped

        lst_dates = pd.date_range(start, end, freq="8D")
        lst = 30 + 10 * np.sin(2 * np.pi * (lst_dates.dayofyear - 100) / 365) + rng.normal(0, 1.5, len(lst_dates))
        parts.append(_rows(region, lst_dates, "mod11a2", "lst_day_c", lst))

        s1_dates = pd.date_range(start, end, freq="12D")
        parts.append(_rows(region, s1_dates, "sentinel1", "backscatter_vv", -12.0))
        # Null-valued rows, as Sentinel produces for districts outside a scene.
        parts.append(_rows(region, s1_dates[:5], "sentinel1", "water_fraction", np.nan))
    sample = pd.concat(parts, ignore_index=True)
    # One flagged-unusable row that must not survive.
    bad = _rows("101", [pd.Timestamp("2016-03-01")], "mod11a2", "lst_night_c", 99.0, "UNUSABLE")
    return pd.concat([sample, bad], ignore_index=True)


@pytest.fixture(scope="module")
def result():
    observations = filter_observations(make_sample())
    return run_pipeline(observations, CONFIG, log=lambda _msg: None)


# --- load --------------------------------------------------------------------


def test_filter_drops_unmapped_null_and_unusable_rows():
    raw = make_sample()
    obs = filter_observations(raw)
    assert "detailed_qa" not in set(obs["column"])
    assert obs["value"].notna().all()
    assert not ((obs["column"] == "lst_night_c") & (obs["value"] == 99.0)).any()
    assert set(obs["column"]) == {"rainfall_mm", "ndvi", "evi", "lst_day_c", "backscatter_vv"}


# --- pivot / clean -----------------------------------------------------------


def test_modis_composite_is_dated_at_end_of_its_window():
    obs = filter_observations(
        _rows("1", [pd.Timestamp("2020-01-01")], "mod13q1", "ndvi", [0.4])
    )
    wide = pivot.to_wide(obs)
    assert wide.index.get_level_values("observation_date")[0] == pd.Timestamp("2020-01-16")


def test_same_day_duplicates_are_averaged():
    day = pd.Timestamp("2020-05-05")
    obs = filter_observations(_rows("1", [day, day], "sentinel2", "ndvi", [0.2, 0.4]))
    assert pivot.to_wide(obs).loc[("1", day), "s2_ndvi"] == pytest.approx(0.3)


def test_forward_fill_stops_at_metric_cadence():
    days = pd.date_range("2020-01-01", periods=40, freq="D")
    idx = pd.MultiIndex.from_product([["1"], days], names=["region_id", "observation_date"])
    wide = pd.DataFrame(index=idx, columns=list(pivot.METRIC_COLUMNS), dtype="float64")
    wide.loc[("1", days[0]), "ndvi"] = 0.5
    wide.loc[("1", days[0]), "rainfall_mm"] = 3.0
    filled = clean.forward_fill(wide)
    ndvi = filled["ndvi"].to_numpy()
    assert not np.isnan(ndvi[16])  # 16 days carried
    assert np.isnan(ndvi[17])  # but not 17
    assert np.isnan(filled["rainfall_mm"].to_numpy()[1])  # rain never carried


def test_clip_bounds_ignore_post_training_values():
    obs = filter_observations(make_sample())
    wide = pivot.to_wide(obs)
    base = clean.fit_clip_bounds(wide, CONFIG.fit_end, CONFIG.clip_quantiles)
    spiked = wide.copy()
    test_rows = spiked.index.get_level_values("observation_date") > pd.Timestamp(CONFIG.val_end)
    spiked.loc[test_rows, "lst_day_c"] = 500.0
    assert clean.fit_clip_bounds(spiked, CONFIG.fit_end, CONFIG.clip_quantiles) == base


# --- target ------------------------------------------------------------------


def test_classes_match_backend_severity_bands():
    scores = pd.Series([100, 80, 79, 60, 59, 40, 39, 20, 19, 0, np.nan])
    classes = target.classify(scores).tolist()
    assert classes == [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, pd.NA]


def test_drought_score_matches_backend_formula():
    # NDVI 0.2 -> 60, SPI -1 -> 33.33, LST anomaly +2 C -> 30
    # 0.4*60 + 0.4*33.33 + 0.2*30 = 43.33 -> 43
    score = target.drought_score(pd.Series([0.2]), pd.Series([-1.0]), pd.Series([2.0]))
    assert score.iloc[0] == 43
    assert np.isnan(target.drought_score(pd.Series([0.2]), pd.Series([np.nan]), pd.Series([2.0])).iloc[0])


# --- end to end --------------------------------------------------------------


def test_pipeline_produces_three_nonempty_chronological_splits(result):
    splits, metadata = result
    train, val, test = splits["training"], splits["validation"], splits["test"]
    for frame in (train, val, test):
        assert len(frame) > 0
        assert frame[TARGET_COLUMN].notna().all()
        assert frame[TARGET_COLUMN].between(0, 4).all()
    assert train["observation_date"].max() <= pd.Timestamp(CONFIG.train_end)
    assert val["observation_date"].min() > pd.Timestamp(CONFIG.train_end)
    assert val["observation_date"].max() <= pd.Timestamp(CONFIG.val_end)
    assert test["observation_date"].min() > pd.Timestamp(CONFIG.val_end)
    assert metadata["splits"]["training"]["rows"] == len(train)


def test_no_label_crosses_a_split_boundary(result):
    splits, _ = result
    horizon = pd.Timedelta(days=CONFIG.horizon_days)
    assert (splits["training"]["observation_date"] + horizon).max() <= pd.Timestamp(CONFIG.train_end)
    assert (splits["validation"]["observation_date"] + horizon).max() <= pd.Timestamp(CONFIG.val_end)


def test_target_is_drought_class_horizon_days_later(result):
    splits, _ = result
    frame = pd.concat(splits.values()).set_index(["region_id", "observation_date"]).sort_index()
    row = frame.dropna(subset=["drought_class"]).iloc[100]
    region, day = row.name
    later = (region, day + pd.Timedelta(days=CONFIG.horizon_days))
    if later in frame.index:
        assert frame.loc[later, "drought_class"] == row[TARGET_COLUMN]


def test_feature_list_excludes_ids_and_target(result):
    splits, metadata = result
    features = metadata["features"]
    assert not set(features) & NON_FEATURE_COLUMNS
    for expected in (
        "ndvi", "lst_day_c", "rainfall_mm", "ndvi_lag1", "ndvi_lag7", "ndvi_lag14",
        "rainfall_mm_rolling30", "spi_3month", "month", "season", "year",
        "ndvi_anomaly", "lst_anomaly", "drought_class",
    ):
        assert expected in features
    assert splits["training"].columns[-1] == TARGET_COLUMN


def test_spi_for_training_rows_ignores_later_rainfall():
    base = filter_observations(make_sample())
    wetter = base.copy()
    late = (wetter["column"] == "rainfall_mm") & (wetter["observation_date"] > pd.Timestamp("2019-07-01"))
    wetter.loc[late, "value"] *= 5
    quiet = lambda _msg: None
    a, _ = run_pipeline(base, CONFIG, log=quiet)
    b, _ = run_pipeline(wetter, CONFIG, log=quiet)
    pd.testing.assert_series_equal(a["training"]["spi_3month"], b["training"]["spi_3month"])
