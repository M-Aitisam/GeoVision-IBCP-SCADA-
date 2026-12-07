"""5-/10-year historical views: honest coverage and comparisons.

Unit tests (no database). They pin the rules that decide whether a long window
is covered, and that a comparison never silently treats a few months of data
as a whole period.
"""
from __future__ import annotations

from datetime import date
from types import SimpleNamespace

import pytest

from app.services import geovision_service as g

TODAY = date(2026, 12, 6)
NDVI = g.get_metric("ndvi")
RAIN = g.get_metric("rainfall_mm")


def month_row(year, month, n=10, regions=119, first_day=1, last_day=20):
    return SimpleNamespace(
        year=year, month=month, observations=n, regions=regions,
        first=date(year, month, first_day), last=date(year, month, last_day),
    )


def every_month(window, skip_years=(), **kw):
    return [month_row(y, m, **kw) for y, m in g.window_months(window) if y not in skip_years]


# --- window arithmetic -------------------------------------------------------


@pytest.mark.parametrize("key, months", [("5y", 61), ("10y", 121)])
def test_window_months_touch_every_calendar_month_once(key, months):
    window = g.resolve_window(key, today=TODAY)
    got = g.window_months(window)
    assert len(got) == months == len(set(got))
    assert got[0] == (window.start.year, window.start.month)
    assert got[-1] == (2026, 12)


def test_ten_year_comparison_period_reaches_before_the_record():
    window = g.resolve_window("10y", today=TODAY)
    assert window.previous.start < date(2016, 1, 1) <= window.previous.end


# --- coverage of a window ---------------------------------------------------


def test_a_fully_stored_window_is_complete():
    window = g.resolve_window("5y", today=TODAY)
    out = g.summarise_coverage(NDVI, window, every_month(window), (date(2016, 1, 1), date(2026, 11, 30)))
    assert out["status"] == "complete"
    assert out["missing_years"] == []
    assert out["years_available"] == list(range(2021, 2027))
    assert out["completeness"] == 1.0
    assert out["stored_earliest"] == "2016-01-01"


def test_missing_years_are_listed_not_filled():
    window = g.resolve_window("10y", today=TODAY)
    out = g.summarise_coverage(NDVI, window, every_month(window, skip_years=(2018, 2019, 2020)))
    assert out["status"] == "partial"
    assert out["missing_years"] == [2018, 2019, 2020]
    assert "2018" not in out["months_by_year"]
    assert out["completeness"] < g.COMPLETE_MONTH_SHARE


def test_a_record_that_starts_inside_the_window_is_partial():
    # What the database held after the schema reset: NDVI from 2025 only.
    window = g.resolve_window("5y", today=TODAY)
    rows = [r for r in every_month(window) if r.year >= 2025]
    out = g.summarise_coverage(NDVI, window, rows)
    assert out["status"] == "partial"
    assert out["first_observation"] == "2025-01-01"
    assert out["start_gap_days"] > g.COVERAGE_TOLERANCE_DAYS
    assert out["missing_years"] == [2021, 2022, 2023, 2024]


def test_an_empty_dataset_is_no_data():
    window = g.resolve_window("10y", today=TODAY)
    out = g.summarise_coverage(NDVI, window, [])
    assert out["status"] == "no_data"
    assert out["observations"] == 0
    assert out["first_observation"] is None
    assert out["years_available"] == []


def test_a_lagging_latest_month_does_not_make_a_window_partial():
    # MOD13Q1 publishes weeks late: the newest month is routinely empty.
    window = g.resolve_window("5y", today=TODAY)
    rows = [r for r in every_month(window) if (r.year, r.month) != (2026, 12)]
    assert g.summarise_coverage(NDVI, window, rows)["status"] == "complete"


def test_observation_and_district_counts_come_from_the_rows():
    window = g.resolve_window("5y", today=TODAY)
    rows = every_month(window, n=3, regions=40)
    out = g.summarise_coverage(RAIN, window, rows)
    assert out["observations"] == 3 * len(rows)
    assert out["regions"] == 40
    assert out["aggregation"] == "sum"


# --- comparisons never cover a partial period silently ----------------------


def agg(value, first):
    return {"value": value, "unit": "mm", "observations": 100, "regions": 119,
            "first_observation": first, "last_observation": None,
            "aggregation": "sum", "dataset": "chirps"}


def test_ten_year_rainfall_is_not_compared_with_one_year():
    window = g.resolve_window("10y", today=TODAY)
    out = g.build_trend("rainfall_mm", window, agg(2400.0, "2016-12-07"), agg(240.0, "2016-01-01"))
    assert out["status"] == "insufficient_data"
    assert out["change_pct"] is None
    assert out["partial_period"] == "comparison"
    assert "2016-01-01" in out["reason"]


def test_five_year_comparison_works_when_both_periods_are_stored():
    window = g.resolve_window("5y", today=TODAY)
    out = g.build_trend(
        "rainfall_mm", window,
        agg(1100.0, window.start.isoformat()), agg(1000.0, window.previous.start.isoformat()),
    )
    assert out["status"] == "ok"
    assert out["change_pct"] == 10.0


def test_a_current_period_missing_its_early_years_is_refused():
    window = g.resolve_window("5y", today=TODAY)
    out = g.build_trend("ndvi", window, agg(0.3, "2025-01-01"), agg(0.3, window.previous.start.isoformat()))
    assert out["status"] == "insufficient_data"
    assert out["partial_period"] == "current"


def test_a_composite_cadence_gap_is_tolerated():
    window = g.resolve_window("5y", today=TODAY)
    late_first = date.fromordinal(window.previous.start.toordinal() + 16).isoformat()
    out = g.build_trend("ndvi", window, agg(0.3, window.start.isoformat()), agg(0.25, late_first))
    assert out["status"] == "ok"


def test_aggregates_without_dates_keep_the_previous_behaviour():
    window = g.resolve_window("3m", today=TODAY)
    out = g.build_trend("ndvi", window, {"value": 0.3}, {"value": 0.25})
    assert out["status"] == "ok"


# --- the query itself ---------------------------------------------------------


class _RecordingDB:
    def __init__(self):
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return SimpleNamespace(all=lambda: [])


async def test_the_coverage_query_reads_live_and_archive_and_skips_nulls():
    db = _RecordingDB()
    window = g.resolve_window("10y", today=TODAY)
    out = await g.history_coverage(db, window, filters=g.RegionFilter(province="Sindh"), metrics=["ndvi", "rainfall_mm"])
    sql = str(db.statements[0])
    assert "gv_all_observations" in sql
    assert "value IS NOT NULL" in sql
    assert "gv_all_observations.province" in sql
    # Aggregated in the database by month, never raw rows to the client.
    assert "GROUP BY" in sql and "count(" in sql
    assert [layer["metric"] for layer in out["layers"]] == ["ndvi", "rainfall_mm"]
    assert all(layer["status"] == "no_data" for layer in out["layers"])


async def test_an_unknown_layer_is_refused():
    with pytest.raises(ValueError):
        await g.history_coverage(_RecordingDB(), g.resolve_window("5y", today=TODAY), metrics=["ndwi"])


# --- long windows whose preceding period is not stored: compare halves --------


def test_window_halves_are_equal_adjacent_and_end_on_the_window_end():
    for key in ("1y", "5y", "10y"):
        window = g.resolve_window(key, today=TODAY)
        first, second = window.halves
        assert first.days == second.days
        assert (second.start - first.end).days == 1
        assert second.end == window.end and first.start >= window.start


def test_ten_year_window_compares_its_halves_when_the_previous_decade_is_not_stored():
    window = g.resolve_window("10y", today=TODAY)
    first, second = window.halves
    out = g.build_trend(
        "rainfall_mm", window, agg(2400.0, window.start.isoformat()), None,
        (agg(1000.0, first.start.isoformat()), agg(1100.0, second.start.isoformat())),
    )
    assert out["status"] == "ok" and out["comparison"] == "halves"
    assert out["change_pct"] == 10.0
    assert out["period"] == {"start": second.start.isoformat(), "end": window.end.isoformat()}
    assert out["previous_period"] == {"start": first.start.isoformat(), "end": first.end.isoformat()}
    assert out["current_window_total"]["value"] == 2400.0
    assert window.previous.start.isoformat() in out["note"]


def test_the_preceding_period_is_preferred_when_it_is_stored():
    window = g.resolve_window("5y", today=TODAY)
    first, second = window.halves
    out = g.build_trend(
        "rainfall_mm", window,
        agg(1100.0, window.start.isoformat()), agg(1000.0, window.previous.start.isoformat()),
        (agg(1.0, first.start.isoformat()), agg(5.0, second.start.isoformat())),
    )
    assert out["comparison"] == "previous_period" and out["change_pct"] == 10.0


def test_a_half_that_is_only_partly_stored_is_still_refused():
    # LST over 10 years: stored from 2021, so the first half (from Dec 2016) is mostly empty.
    window = g.resolve_window("10y", today=TODAY)
    first, second = window.halves
    out = g.build_trend(
        "lst_day_c", window, agg(30.0, "2021-01-01"), None,
        (agg(29.0, "2021-01-01"), agg(30.0, second.start.isoformat())),
    )
    assert out["status"] == "insufficient_data"
    assert "halves comparison also unavailable" in out["reason"]
    assert "2021-01-01" in out["reason"]


def test_short_windows_never_fall_back_to_halves():
    window = g.resolve_window("3m", today=TODAY)
    first, second = window.halves
    out = g.build_trend("ndvi", window, agg(0.3, window.start.isoformat()), None,
                        (agg(0.2, first.start.isoformat()), agg(0.3, second.start.isoformat())))
    assert out["status"] == "insufficient_data" and out["comparison"] == "previous_period"
