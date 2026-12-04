"""The archived years (gv_history_observations) in baselines and SPI.

What must hold:

* the monthly baselines and the SPI rainfall windows read the archived days
  as well as the live table;
* an archived day is used only when the live table has no usable row for the
  same district, metric and day, so nothing is counted twice;
* rows are unioned before the first aggregation, so a month present in both
  sources is still one year of the climatology, not two;
* with 2016-2025 rainfall available, SPI has the ten reference years it needs
  and a district is scored instead of skipped.
"""
from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy.dialects import postgresql

from app.intelligence import baselines
from app.services.features import drought_job


def _sql(stmt) -> str:
    return str(stmt.compile(dialect=postgresql.dialect())).lower()


class _Capture:
    """Records statements and answers them with canned rows."""

    def __init__(self, rows=(), scalars=()):
        self.rows = list(rows)
        self.scalars = list(scalars)
        self.statements: list[str] = []

    async def execute(self, stmt):
        self.statements.append(_sql(stmt))
        rows = self.rows
        return SimpleNamespace(all=lambda: rows)

    async def scalar(self, stmt):
        self.statements.append(_sql(stmt))
        return self.scalars.pop(0)


# ---------------------------------------------------------------- baselines


async def test_baselines_read_archived_days_without_double_counting():
    db = _Capture()
    await baselines.compute_monthly_baselines(db, metric="rainfall_mm", dataset="chirps", aggregation="sum")
    [sql] = db.statements
    assert "gv_history_observations" in sql and "gee_satellite_observations" in sql
    assert "union all" in sql
    assert "not (exists" in sql  # archived day only where the live table has none
    # Raw rows are unioned, then aggregated once per (region, month, year) and
    # once across years: two GROUP BYs. Aggregating each source before the
    # union would add a third and could count one month as two years.
    assert sql.count("group by") == 2
    assert "sum(anon_2.value)" in sql


async def test_ten_archived_years_make_a_sufficient_baseline():
    row = SimpleNamespace(region_id="R1", month=7, mean_value=55.0, median_value=50.0, stddev_value=20.0,
                          min_value=10.0, max_value=110.0, p10_value=20.0, p25_value=35.0, p75_value=70.0,
                          p90_value=95.0, sample_count=11, sample_years=11, first_year=2016, last_year=2026)
    [b] = await baselines.compute_monthly_baselines(_Capture(rows=[row]), metric="rainfall_mm", dataset="chirps")
    assert b["is_sufficient"] and b["first_year"] == 2016 and b["sample_years"] == 11
    assert b["calculation_version"] == baselines.BASELINE_VERSION == "b2"


# ---------------------------------------------------------------------- SPI


def _daily(region: str, start: date, end: date, mm: float):
    day = start
    while day <= end:
        yield SimpleNamespace(region_id=region, day=day, mm=mm)
        day += timedelta(days=1)


async def test_spi_windows_span_archived_and_live_years():
    score_date, days = date(2026, 9, 27), 30
    rows = []
    for year in range(2016, 2027):  # 2016-2023 archived, 2024-2026 live: one union query returns both
        start, end = drought_job.calendar_window(score_date, year, days)
        rows += list(_daily("R1", start, end, 1.0 + year % 5))
    db = _Capture(rows=rows, scalars=[date(2024, 1, 1), date(2016, 1, 1)])  # live first, archived first

    rain, current = await drought_job._rainfall_windows(db, ["R1"], score_date, days)

    assert current == 2026
    assert sorted(rain["R1"]) == list(range(2016, 2027))
    assert all(count == days for count, _ in rain["R1"].values())
    window_sql = db.statements[-1]
    assert "gv_history_observations" in window_sql and "not (exists" in window_sql
    # The reference is every complete earlier year: ten, which is what SPI needs.
    reference = [y for y, (n, _) in rain["R1"].items() if y < current and n >= days]
    assert len(reference) == 10 >= drought_job.settings.DROUGHT_SPI_MIN_YEARS


async def test_without_live_rainfall_the_archive_alone_sets_the_first_year():
    db = _Capture(rows=[], scalars=[None, date(2016, 1, 1)])
    rain, _ = await drought_job._rainfall_windows(db, ["R1"], date(2026, 9, 27), 30)
    assert rain == {}
    # Both first dates were asked for and the window query still ran.
    assert db.scalars == [] and len(db.statements) == 3


async def test_no_rainfall_anywhere_returns_nothing():
    db = _Capture(scalars=[None, None])
    assert await drought_job._rainfall_windows(db, ["R1"], date(2026, 9, 27), 30) == ({}, 2026)


def test_a_district_with_ten_reference_years_is_scored():
    score_date, days = date(2026, 9, 27), 30
    rain = {year: (days, 40.0 + 7 * (year % 4)) for year in range(2016, 2027)}
    baseline = SimpleNamespace(is_sufficient=True, mean_value=30.0)
    out = drought_job._score_region(
        "R1", score_date, (0.30, date(2026, 9, 14)), (31.0, date(2026, 9, 22)),
        {("R1", 9): baseline}, rain, days, None,
    )
    assert not isinstance(out, drought_job._Skip), out
    assert out["spi_value"] is not None


def test_nine_reference_years_are_still_refused():
    score_date, days = date(2026, 9, 27), 30
    rain = {year: (days, 40.0 + 7 * (year % 4)) for year in range(2017, 2027)}
    out = drought_job._score_region(
        "R1", score_date, (0.30, date(2026, 9, 14)), (31.0, date(2026, 9, 22)),
        {("R1", 9): SimpleNamespace(is_sufficient=True, mean_value=30.0)}, rain, days, None,
    )
    assert isinstance(out, drought_job._Skip) and out.reason == drought_job.SKIP_SPI_HISTORY
