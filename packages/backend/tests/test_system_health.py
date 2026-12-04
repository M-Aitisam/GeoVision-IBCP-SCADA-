"""Administrator health checks: GET /ingestion/health and what feeds it.

What must hold:

* a stale dataset stays NO NEW DATA; the cause only says which side the delay
  is on (no run, the source, or a gap between the two);
* a database that does not answer, or a missing table, is reported as FAILED
  and the dataset checks say they could not run, rather than passing;
* errors carry the type and first line only, never the rest of a driver
  message;
* only administrators can call the endpoint.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.ingestion.registry import Cadence
from app.main import app
from app.services import geovision_service as gv
from app.services import system_health

TODAY = date(2026, 12, 4)


def _health(latest: date, cadence: Cadence = Cadence.DAILY, status: str = "success"):
    return gv.dataset_health(cadence=cadence, latest_observation=latest, last_status=status,
                             last_error=None, today=TODAY)


def _at(d: date) -> datetime:
    return datetime(d.year, d.month, d.day, 7, tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# staleness_cause
# ---------------------------------------------------------------------------


def test_no_cause_for_a_healthy_dataset():
    health = _health(date(2026, 12, 2))
    assert health["state"] == "HEALTHY"
    assert gv.staleness_cause(health=health, latest_observation=date(2026, 12, 2),
                              latest_available_at_source=date(2026, 12, 2),
                              last_run_at=_at(TODAY), today=TODAY) is None


def test_a_dataset_no_run_has_touched_is_named_as_not_ingested():
    # Sentinel-1 as stored: newest scene 2026-08-16, last run 2026-10-03.
    latest = date(2026, 8, 16)
    health = _health(latest)
    cause = gv.staleness_cause(health=health, latest_observation=latest,
                               latest_available_at_source=date(2016, 10, 13),
                               last_run_at=_at(date(2026, 10, 3)), today=TODAY)
    assert health["state"] == "NO NEW DATA"
    assert cause["cause"] == "not_ingested"
    assert "since 2026-10-03" in cause["detail"] and "2026-08-16" in cause["detail"]


def test_a_source_with_nothing_newer_is_named_as_source_lag():
    # CHIRPS: yesterday's run found 2026-09-30 at the source, which is stored.
    latest = date(2026, 9, 30)
    cause = gv.staleness_cause(health=_health(latest), latest_observation=latest,
                               latest_available_at_source=latest,
                               last_run_at=_at(date(2026, 12, 3)), today=TODAY)
    assert cause["cause"] == "source_lag"
    assert "not a pipeline fault" in cause["detail"]


def test_newer_data_at_the_source_is_named_as_a_gap():
    latest = date(2026, 9, 30)
    cause = gv.staleness_cause(health=_health(latest), latest_observation=latest,
                               latest_available_at_source=date(2026, 11, 30),
                               last_run_at=_at(date(2026, 12, 3)), today=TODAY)
    assert cause["cause"] == "ingestion_gap"
    assert "2026-11-30" in cause["detail"]


def test_never_run_is_not_ingested():
    latest = date(2026, 8, 1)
    cause = gv.staleness_cause(health=_health(latest), latest_observation=latest,
                               latest_available_at_source=None, last_run_at=None, today=TODAY)
    assert cause["cause"] == "not_ingested" and "yet" in cause["detail"]


# ---------------------------------------------------------------------------
# database_check / health_checks against a fake session
# ---------------------------------------------------------------------------


class _Scalar:
    def __init__(self, value):
        self.value = value

    def scalar(self):
        return self.value


class _Session:
    def __init__(self, *, fail_on_connect=None, missing=()):
        self.fail_on_connect = fail_on_connect
        self.missing = set(missing)
        self.statements: list[str] = []

    async def execute(self, stmt, params=None):
        self.statements.append(str(stmt))
        if self.fail_on_connect is not None:
            raise self.fail_on_connect
        if params and "name" in params:
            table = params["name"].removeprefix("public.")
            return _Scalar(None if table in self.missing else table)
        return _Scalar(1)


def _catalog(*states):
    async def fake(db, today=None):
        return [
            {
                "dataset": name,
                "health": {"state": state, "detail": f"{name} detail", "age_days": 1,
                           "staleness_threshold_days": 10},
                "coverage": {"latest_observation": "2026-12-01"},
                "latest_available_at_source": "2026-12-01",
                "last_run_at": "2026-12-03T07:00:00+00:00",
                "last_status": "success",
            }
            for name, state in states
        ]
    return fake


async def test_a_reachable_database_with_its_tables_is_healthy():
    result = await system_health.database_check(_Session())
    assert result["status"] == "HEALTHY"
    assert result["missing_tables"] == [] and result["latency_ms"] is not None


async def test_a_missing_table_fails_the_database_check():
    result = await system_health.database_check(_Session(missing=["gee_ingestion_runs"]))
    assert result["status"] == "FAILED"
    assert result["missing_tables"] == ["gee_ingestion_runs"]


async def test_an_unreachable_database_fails_and_skips_the_dataset_checks(monkeypatch):
    called = []
    monkeypatch.setattr(gv, "dataset_catalog", lambda *a, **k: called.append(1))
    error = ConnectionRefusedError("connect failed\npostgresql://postgres:secret@db.example:5432/postgres")
    result = await system_health.health_checks(_Session(fail_on_connect=error), today=TODAY)

    assert result["database"]["status"] == "FAILED"
    assert "ConnectionRefusedError: connect failed" in result["database"]["detail"]
    assert "secret" not in str(result)  # only the first line is reported
    assert result["datasets"]["checks"] is None and result["datasets"]["healthy"] is None
    assert "could not be reached" in result["datasets"]["error"]
    assert called == []


async def test_dataset_checks_count_only_what_is_healthy(monkeypatch):
    monkeypatch.setattr(gv, "dataset_catalog", _catalog(
        ("chirps", "NO NEW DATA"), ("mod11a2", "HEALTHY"), ("mod13q1", "HEALTHY"),
        ("sentinel1", "NO NEW DATA"), ("sentinel2", "FAILED"),
    ))
    result = await system_health.health_checks(_Session(), today=TODAY)
    assert result["database"]["status"] == "HEALTHY"
    assert result["datasets"]["total"] == 5 and result["datasets"]["healthy"] == 2
    assert [c["state"] for c in result["datasets"]["checks"]][-1] == "FAILED"
    assert result["checked_at"].endswith("+00:00")


async def test_a_catalogue_failure_is_reported_not_hidden(monkeypatch):
    async def broken(db, today=None):
        raise RuntimeError("relation gee_ingestion_checkpoints does not exist")
    monkeypatch.setattr(gv, "dataset_catalog", broken)
    result = await system_health.health_checks(_Session(), today=TODAY)
    assert result["datasets"]["checks"] is None
    assert "gee_ingestion_checkpoints" in result["datasets"]["error"]


# ---------------------------------------------------------------------------
# GET /ingestion/health
# ---------------------------------------------------------------------------


def _user(role: str) -> User:
    return User(id=f"id-{role}", username=role, email=f"{role}@x.test", role=role, is_active=True,
                hashed_password="x", created_at=datetime(2026, 1, 1, tzinfo=timezone.utc))


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(gv, "dataset_catalog", _catalog(("mod11a2", "HEALTHY")))

    async def fake_db():
        yield _Session()

    app.dependency_overrides[get_db] = fake_db
    yield TestClient(app)
    app.dependency_overrides.clear()


@pytest.mark.parametrize("role", ["admin", "super_admin"])
def test_administrators_can_read_the_checks(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    response = client.get("/api/v1/ingestion/health")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["database"]["status"] == "HEALTHY"
    assert body["datasets"]["checks"][0]["dataset"] == "mod11a2"


@pytest.mark.parametrize("role", ["operator", "user", "viewer", "field_officer"])
def test_everyone_else_is_refused(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.get("/api/v1/ingestion/health").status_code == 403


def test_signed_out_callers_are_refused(client):
    assert client.get("/api/v1/ingestion/health").status_code in (401, 403)
