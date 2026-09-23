"""Region names for the hazard and event endpoints.

`_region_geography` used to run DISTINCT ON over the whole observation table
(~1M rows, ~100 s against the Tokyo database), which made every
/intelligence/hazards request time out in the dashboard. It now reads the
119-row region registry and only falls back to the observations while the
registry is empty. These tests pin that order and the returned shape.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from sqlalchemy.dialects import postgresql

from app.api.v1.endpoints import intelligence
from app.intelligence import event_service


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows


class _Session:
    """Answers each execute() with the next canned row list, recording calls."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.statements = []

    async def execute(self, stmt):
        # Compiled as production compiles it: DISTINCT ON is Postgres-only.
        self.statements.append(str(stmt.compile(dialect=postgresql.dialect())))
        return _Result(self.answers.pop(0))


def _row(region_id, province, district, tehsil=None):
    return SimpleNamespace(region_id=region_id, province=province, district=district, tehsil=tehsil)


def test_endpoint_reads_the_registry_and_skips_the_observation_scan():
    db = _Session([_row("40334", "North-West Frontier", "Chitral District")])
    geo = asyncio.run(intelligence._region_geography(db))

    assert geo == {
        "40334": {
            "province": "North-West Frontier",
            "district": "Chitral District",
            "tehsil": None,
            "name": "Chitral District",
        }
    }
    assert len(db.statements) == 1
    assert "gv_region_geometry_stats" in db.statements[0]


def test_endpoint_falls_back_to_observations_while_the_registry_is_empty():
    db = _Session([], [_row("1", "Sindh", "Karachi", None)])
    geo = asyncio.run(intelligence._region_geography(db))

    assert geo["1"]["name"] == "Karachi"
    assert len(db.statements) == 2
    assert "gee_satellite_observations" in db.statements[1]


def test_event_service_reads_the_registry_first():
    db = _Session([_row("7", "Punjab", "Lahore")])
    assert asyncio.run(event_service._region_geography(db)) == {"7": ("Punjab", "Lahore")}
    assert len(db.statements) == 1


def test_event_service_falls_back_to_observations():
    db = _Session([], [_row("7", "Punjab", "Lahore")])
    assert asyncio.run(event_service._region_geography(db)) == {"7": ("Punjab", "Lahore")}
    assert "gee_satellite_observations" in db.statements[1]
