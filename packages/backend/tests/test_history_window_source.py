"""5- and 10-year windows read the archive as well as the live table."""
from __future__ import annotations

from datetime import date

import pytest

from app.databases.timestampdb.models import SatelliteObservation
from app.services import geovision_service as g


class _DB:
    def __init__(self, live_start):
        self.live_start = live_start

    async def scalar(self, _stmt):
        return self.live_start


@pytest.fixture(autouse=True)
def _no_cache():
    g._LIVE_START.clear()
    yield
    g._LIVE_START.clear()


TODAY = date(2026, 12, 6)


@pytest.mark.parametrize("key, combined", [("30d", False), ("1y", False), ("5y", True), ("10y", True)])
async def test_windows_reaching_before_the_live_table_use_the_combined_view(key, combined):
    window = g.resolve_window(key, today=TODAY)
    src = await g.observation_source(_DB(date(2024, 1, 1)), window)
    assert (src is g.ALL_OBSERVATIONS.c) is combined
    if not combined:
        assert src is SatelliteObservation


async def test_baselines_always_read_the_archive():
    window = g.resolve_window("30d", today=TODAY)
    assert await g.observation_source(_DB(date(2024, 1, 1)), window, history=True) is g.ALL_OBSERVATIONS.c


async def test_an_empty_live_table_still_reads_the_archive():
    window = g.resolve_window("30d", today=TODAY)
    assert await g.observation_source(_DB(None), window) is g.ALL_OBSERVATIONS.c


def test_window_lengths_are_exact():
    assert g.resolve_window("5y", today=TODAY).start == date(2021, 12, 7)
    assert g.resolve_window("10y", today=TODAY).start == date(2016, 12, 7)
    assert g.resolve_window("10y", today=TODAY).bucket == "month"


def test_region_filter_applies_to_the_view_columns():
    from sqlalchemy import select

    stmt = g.RegionFilter(province="Sindh").apply(select(g.ALL_OBSERVATIONS.c.value), g.ALL_OBSERVATIONS.c)
    assert "gv_all_observations.province" in str(stmt)
