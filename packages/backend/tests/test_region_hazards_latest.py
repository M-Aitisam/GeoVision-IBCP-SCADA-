# packages/backend/tests/test_region_hazards_latest.py
"""Without a date, a region's hazards come from the newest FULLY scored cycle.

A cycle with fresh heat inputs but stale rainfall used to be picked (it was
the newest that scored any hazard), so every district's drought, crop and
combined level read INSUFFICIENT_DATA although the cycle before had scored
them all.
"""
from __future__ import annotations

import asyncio
from datetime import date
from types import SimpleNamespace

from sqlalchemy.dialects import postgresql

from app.api.v1.endpoints import intelligence as api


class _Session:
    def __init__(self, scalars):
        self.scalars_queue = list(scalars)
        self.scalar_sql = []

    async def scalar(self, stmt):
        self.scalar_sql.append(str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})))
        return self.scalars_queue.pop(0)

    async def execute(self, stmt):
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: []))


def _run(monkeypatch, scalars):
    async def geography(db):
        return {}

    async def national(db, hazard):
        return None

    monkeypatch.setattr(api, "_region_geography", geography)
    monkeypatch.setattr(api, "_latest_scored_date", national)
    db = _Session(scalars)
    return asyncio.run(api.region_hazards("1", None, db, None)), db


def test_uses_the_newest_cycle_with_a_combined_score(monkeypatch):
    out, db = _run(monkeypatch, [date(2026, 9, 30)])
    assert out["reference_date"] == "2026-09-30"
    assert "gv_hazard_scores.hazard = 'multi_hazard'" in db.scalar_sql[0]
    assert "gv_hazard_scores.score IS NOT NULL" in db.scalar_sql[0]


def test_falls_back_to_any_scored_cycle(monkeypatch):
    out, db = _run(monkeypatch, [None, date(2026, 12, 6)])
    assert out["reference_date"] == "2026-12-06"


def test_no_scores_at_all_is_no_data(monkeypatch):
    out, _ = _run(monkeypatch, [None, None])
    assert out["data_source"] == "no_data"
