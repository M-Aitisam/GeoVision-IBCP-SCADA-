"""Queries that must not read or rewrite more of the observation table than needed.

Unit tests (no database): they inspect the SQL that would be sent.
"""
from __future__ import annotations

from datetime import date, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy.dialects import postgresql

from app.databases.timestampdb.repository import TimestampRepository
from app.intelligence import analytics_service, event_service
from app.services import geovision_service as g


def sql(stmt) -> str:
    return str(stmt.compile(dialect=postgresql.dialect()))


class _Session:
    """Records statements; answers every query with the given rows."""

    def __init__(self, rows=()):
        self.statements = []
        self.rows = list(rows)
        self.committed = False

    async def execute(self, stmt):
        self.statements.append(stmt)
        return SimpleNamespace(all=lambda: self.rows)

    async def scalar(self, stmt):
        self.statements.append(stmt)
        return 0

    async def commit(self):
        self.committed = True


# --- ingestion upsert: identical rows are not rewritten -----------------------


async def test_upsert_skips_rows_whose_content_is_unchanged(base_record):
    session = _Session()
    result = await TimestampRepository(session).upsert_observations([base_record])
    upsert = sql(session.statements[-1])
    on_conflict = upsert.split("ON CONFLICT", 1)[1]
    assert "DO UPDATE SET" in on_conflict
    where = on_conflict.split("WHERE", 1)[1]
    # The two columns the database team named, and every other content column.
    for column in ("value", "quality_flags", "pixel_count", "acquisition_metadata", "district"):
        assert f"gee_satellite_observations.{column} IS DISTINCT FROM excluded.{column}" in where
    # The write time alone never counts as a change, nor do the key columns.
    assert "ingested_at IS DISTINCT FROM" not in where
    assert "observation_key IS DISTINCT FROM" not in where
    assert result.inserted == 1 and session.committed


# --- seasonal baselines: an index-usable date range, same rows ------------------


@pytest.mark.parametrize(
    "start_doy, end_doy",
    [(1, 90), (60, 60), (59, 61), (300, 365), (335, 366), (366, 366), (350, 20), (1, 366), (200, 199)],
)
def test_season_ranges_contain_every_day_the_doy_test_selects(start_doy, end_doy):
    before = date(2026, 12, 6)
    ranges = g.season_date_ranges(start_doy, end_doy, before)
    wraps = start_doy > end_doy
    day = date(2014, 1, 1)
    while day < before:
        doy = day.timetuple().tm_yday
        in_season = (start_doy <= doy <= end_doy) if not wraps else (doy >= start_doy or doy <= end_doy)
        if in_season:
            assert any(lo <= day <= hi for lo, hi in ranges), day
        day += timedelta(days=1)


def test_season_ranges_skip_the_off_season():
    # A 90-day season reads about a quarter of each year, not all of it.
    ranges = g.season_date_ranges(1, 90, date(2026, 12, 6))
    assert ranges[0] == (date(1981, 1, 1), date(1981, 3, 31))
    assert ranges[-1] == (date(2026, 1, 1), date(2026, 3, 31))
    assert all((hi - lo).days < 91 for lo, hi in ranges)


def test_season_ranges_stop_before_the_window():
    ranges = g.season_date_ranges(300, 20, date(2026, 3, 1))
    assert all(lo < date(2026, 3, 1) for lo, _ in ranges)
    assert ranges[-1] == (date(2025, 10, 27), date(2026, 1, 20))


def test_the_seasonal_filter_compares_observation_date_directly():
    text = sql(g.season_on_dates(g.Observation.observation_date, 1, 90, date(2026, 12, 6)))
    assert "gee_satellite_observations.observation_date >=" in text
    assert "extract" not in text.lower()


# --- region names come from the registry, not the observation table --------------


async def test_region_names_read_the_registry_only_when_it_is_populated():
    session = _Session(rows=[SimpleNamespace(region_id="PK-1", province="Sindh", district="Karachi")])
    names = await analytics_service.region_names(session)
    assert names == {"PK-1": ("Sindh", "Karachi")}
    assert len(session.statements) == 1
    assert "gv_region_geometry_stats" in sql(session.statements[0])
    assert "gee_satellite_observations" not in sql(session.statements[0])


def test_hazard_and_forecast_naming_share_the_registry_lookup():
    assert event_service._region_geography is analytics_service.region_names


async def test_event_numbering_counts_a_year_by_date_range():
    session = _Session()
    await event_service._next_sequence(session, 2026)
    text = sql(session.statements[0])
    assert "extract" not in text.lower()
    assert "first_detected_at >=" in text and "first_detected_at <" in text
