"""The 10-year history: quality report, SQL expansion, rolling window, walk-forward folds.

What must hold:

* the rolling window ends on the run date and starts the same day N years
  earlier (29 February falls back to the 28th);
* completeness is measured against what each product publishes, per
  district, and a duplicate day cannot raise it above 100%;
* a year inside the window with no rows is listed, not averaged away;
* the SQL expansion writes one row per (dataset, metric, district, day) with
  the day's mean and how many archive rows it came from, and refuses a column
  it cannot map;
* retraining keeps only labelled rows inside the window, after features are
  built;
* walk-forward folds are consecutive, end where validation ends, and never
  let a training row reach into its own validation window.
"""
from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd
import pytest

from history import expand, quality
from training import compare_retrain
from training.retrain import rolling_window_start, within_window


def _obs(rows):
    frame = pd.DataFrame(rows, columns=["region_id", "observation_date", "column", "value"])
    frame["observation_date"] = pd.to_datetime(frame["observation_date"])
    frame["province"] = "P"
    frame["district"] = frame["region_id"] + " District"
    return frame


def test_rolling_window_is_counted_back_from_the_run_date():
    assert quality.rolling_window(date(2026, 12, 4), 10) == (date(2016, 12, 4), date(2026, 12, 4))
    assert quality.rolling_window(date(2028, 2, 29), 10) == (date(2018, 2, 28), date(2028, 2, 29))
    assert rolling_window_start(date(2026, 12, 4), 10) == pd.Timestamp("2016-12-04")


def test_completeness_is_against_the_products_publication_schedule():
    days = pd.date_range("2024-01-01", "2024-12-31")
    rows = [("A", d, "rainfall_mm", 1.0) for d in days]  # complete
    rows += [("B", d, "rainfall_mm", 1.0) for d in days[::2]]  # every other day
    rows += [("A", days[0], "rainfall_mm", 2.0)]  # a duplicate day
    obs = _obs(rows)
    report = quality.column_report(obs, "rainfall_mm", date(2024, 1, 1), date(2024, 12, 31), 2)
    assert report["completeness"]["2024"] == pytest.approx((1.0 + 183 / 366) / 2, abs=1e-3)
    assert report["duplicates"] == 1
    assert report["district_years_below_floor"] == 1  # B, named rather than averaged away
    assert report["district_years_below_floor_sample"][0]["region_id"] == "B"


def test_a_year_with_no_rows_is_listed_as_missing():
    obs = _obs([("A", "2016-06-01", "backscatter_vv", -12.0), ("A", "2026-06-01", "backscatter_vv", -11.0)])
    report = quality.column_report(obs, "backscatter_vv", date(2016, 1, 1), date(2026, 12, 31), 1)
    assert report["missing_years"] == list(range(2017, 2026))
    assert report["completeness"] is None  # scene product: counts only, no invented schedule


def test_expansion_writes_one_row_per_district_day():
    archive = pd.DataFrame({
        "region_id": ["A", "A", "A", "B"],
        "observation_date": pd.to_datetime(["2018-03-01", "2018-03-01", "2018-03-02", "2018-03-01"]),
        "column": ["backscatter_vv", "backscatter_vv", "rainfall_mm", "rainfall_mm"],
        "value": [-10.0, -12.0, 4.5, 0.0],
    })
    out = expand.daily_rows(archive, 2018).sort_values(["dataset", "region_id"]).reset_index(drop=True)
    vv = out[out["metric"] == "backscatter_vv"].iloc[0]
    assert (vv["dataset"], vv["value"], vv["source_rows"]) == ("sentinel1", -11.0, 2)
    rain = out[out["dataset"] == "chirps"]
    assert list(rain["value"]) == [4.5, 0.0]  # a dry day is a real 0 mm, kept
    assert set(out["archive_year"]) == {2018}


def test_expansion_refuses_an_unmapped_column():
    archive = pd.DataFrame({"region_id": ["A"], "observation_date": pd.to_datetime(["2018-03-01"]),
                            "column": ["mystery"], "value": [1.0]})
    with pytest.raises(ValueError, match="mystery"):
        expand.daily_rows(archive, 2018)


def test_retraining_keeps_only_rows_inside_the_window():
    frame = pd.DataFrame({"observation_date": pd.to_datetime(["2016-01-05", "2016-12-03", "2016-12-04", "2026-11-30"])})
    kept = within_window(frame, date(2026, 12, 4), 10)
    assert list(kept["observation_date"].dt.strftime("%Y-%m-%d")) == ["2016-12-04", "2026-11-30"]
    assert len(within_window(frame, date(2026, 12, 4), 0)) == 4  # 0 = all history


def test_walk_forward_folds_are_consecutive_and_embargoed():
    dates = pd.date_range("2016-01-01", "2025-09-30")
    frame = pd.DataFrame({"observation_date": dates, "target_drought_class": np.zeros(len(dates), int)})
    val_start = pd.Timestamp("2024-09-24")
    folds = compare_retrain.walk_forward_folds(frame, val_start, 3, 365, 7)
    starts = [f["validation"]["observation_date"].min() for f in folds]
    assert starts == [val_start - pd.Timedelta(days=730), val_start - pd.Timedelta(days=365), val_start]
    for fold, start in zip(folds, starts):
        # Embargo: no training row within one horizon of its validation window.
        assert fold["training"]["observation_date"].max() < start - pd.Timedelta(days=7)
        assert fold["validation"]["observation_date"].max() < start + pd.Timedelta(days=365 - 7)
