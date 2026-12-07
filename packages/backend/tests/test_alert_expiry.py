# packages/backend/tests/test_alert_expiry.py
"""Alerts past their validity window stop reading as live warnings.

`expires_at` was written on every alert but nothing acted on it, so an alert
stayed 'active' (and on the dashboard) forever after its window ended.
"""
from __future__ import annotations

import asyncio
from datetime import date, datetime, timezone
from types import SimpleNamespace

from sqlalchemy.dialects import postgresql

from app.databases.timestampdb.events import AlertHistory
from app.intelligence import alerts as alert_rules
from app.intelligence import analytics_service as svc

AS_OF = datetime(2026, 12, 7, tzinfo=timezone.utc)


class _Session:
    def __init__(self, rows):
        self.rows = rows
        self.added = []
        self.flushed = False
        self.statements = []

    async def execute(self, stmt):
        self.statements.append(stmt)
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: list(self.rows)))

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        self.flushed = True


def _alert(expires):
    return SimpleNamespace(alert_id="a1", status=alert_rules.STATUS_ACTIVE, severity="WARNING",
                           expires_at=expires, updated_at=None)


def _sql(clause) -> str:
    return str(clause.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


def test_expired_alert_moves_to_expired_with_history():
    alert = _alert(datetime(2026, 10, 7, tzinfo=timezone.utc))
    db = _Session([alert])
    n = asyncio.run(svc.expire_alerts(db, as_of=AS_OF))
    assert n == 1
    assert alert.status == alert_rules.STATUS_EXPIRED
    [history] = db.added
    assert isinstance(history, AlertHistory)
    assert (history.from_status, history.to_status) == ("active", "expired")
    assert "2026-10-07" in history.note
    assert db.flushed


def test_expire_query_selects_only_active_alerts_at_or_before_the_cut():
    db = _Session([])
    assert asyncio.run(svc.expire_alerts(db, as_of=AS_OF)) == 0
    sql = _sql(db.statements[0].whereclause)
    assert "gv_alerts.status = 'active'" in sql
    assert "gv_alerts.expires_at IS NOT NULL" in sql
    assert "gv_alerts.expires_at <= '2026-12-07" in sql
    assert db.added == [] and not db.flushed


def test_live_clause_excludes_past_window_and_keeps_undated():
    sql = _sql(svc.live_alert_clause(AS_OF))
    assert "gv_alerts.status = 'active'" in sql
    assert "gv_alerts.expires_at IS NULL OR gv_alerts.expires_at > '2026-12-07" in sql


def test_day_start_is_midnight_utc():
    assert svc.day_start(date(2026, 9, 30)) == datetime(2026, 9, 30, tzinfo=timezone.utc)
