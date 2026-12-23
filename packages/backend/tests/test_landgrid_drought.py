"""Land-level drought API: district scoping, officer path access, payloads.

No database: the repo functions are replaced and the auth / DB / scope
dependencies overridden, as in test_drought.py.
"""
from __future__ import annotations

from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.core.deps import field_officer_may_call, get_current_user
from app.db.database import get_db
from app.main import app
from app.services import landgrid_drought as repo
from app.services.district_scope import NO_DISTRICT, district_scope

BASE = "/api/v1/features/landgrid-drought"
OFFICER = "/api/v1/officer/landgrid-drought"


def _wheat_row(region_id: str) -> dict:
    return {"region_id": region_id, "province": "Sindh", "district": f"D{region_id}",
            "harvest_year": 2001, "issued_on": date(2001, 2, 28), "held_out": True,
            "p_drought": 0.8, "risk_level": "severe", "share_severe": 0.6, "share_warning": 0.2,
            "share_watch": 0.1, "main_driver": "dry soil", "farmland_squares": 100,
            "yield_anomaly": -0.3, "drought_impact": True, "loss_cause": "none"}


class _User:
    id = "u1"
    role = "operator"


@pytest.fixture
def client(monkeypatch):
    calls: dict = {}

    async def fake_latest(db):
        return 2001

    async def fake_districts(db, year, scope):
        calls["scope"] = scope
        rows = [_wheat_row("40295"), _wheat_row("40400")]
        return rows if scope is None else [r for r in rows if r["region_id"] in scope]

    async def fake_history(db, region_id):
        return [{k: v for k, v in _wheat_row(region_id).items()
                 if k not in ("region_id", "province", "district", "farmland_squares")}]

    async def fake_squares(db, region_id, year):
        return [{"cell_id": "365,3113", "lon": 68.1, "lat": 28.3, "p_drought": 0.7,
                 "risk_level": "warning", "main_driver": "dry soil"}]

    async def fake_kharif(db, year, scope):
        return [{"region_id": "40295", "year": 2018, "condition_pct": 12.0}]

    monkeypatch.setattr(repo, "latest_wheat_year", fake_latest)
    monkeypatch.setattr(repo, "latest_square_year", fake_latest)
    monkeypatch.setattr(repo, "latest_kharif_year", fake_latest)
    monkeypatch.setattr(repo, "wheat_districts", fake_districts)
    monkeypatch.setattr(repo, "wheat_history", fake_history)
    monkeypatch.setattr(repo, "wheat_squares", fake_squares)
    monkeypatch.setattr(repo, "kharif_districts", fake_kharif)

    async def no_db():
        yield None

    app.dependency_overrides[get_db] = no_db
    app.dependency_overrides[get_current_user] = lambda: _User()
    state = {"scope": None}
    app.dependency_overrides[district_scope] = lambda: state["scope"]
    try:
        yield TestClient(app), state, calls
    finally:
        app.dependency_overrides.clear()


def test_national_user_sees_all_districts(client):
    c, state, calls = client
    state["scope"] = None
    r = c.get(f"{BASE}/wheat/districts")
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 2 and body["harvest_year"] == 2001
    assert body["model_version"] == repo.WHEAT_MODEL
    assert calls["scope"] is None


def test_operator_only_gets_own_district(client):
    c, state, calls = client
    state["scope"] = ("40295",)
    r = c.get(f"{BASE}/wheat/districts")
    assert [i["region_id"] for i in r.json()["items"]] == ["40295"]
    assert calls["scope"] == ("40295",)


@pytest.mark.parametrize("path", ["/wheat/districts/40400/history", "/wheat/districts/40400/squares"])
def test_other_district_is_404_not_403(client, path):
    c, state, _ = client
    state["scope"] = ("40295",)
    r = c.get(BASE + path)
    assert r.status_code == 404


def test_own_district_history_and_squares(client):
    c, state, _ = client
    state["scope"] = ("40295",)
    h = c.get(f"{BASE}/wheat/districts/40295/history")
    assert h.status_code == 200 and h.json()["items"][0]["risk_level"] == "severe"
    s = c.get(f"{BASE}/wheat/districts/40295/squares")
    assert s.status_code == 200 and s.json()["count"] == 1


def test_unassigned_district_bound_user_sees_nothing(client):
    c, state, _ = client
    state["scope"] = ()
    assert c.get(f"{BASE}/wheat/districts").json()["count"] == 0
    assert c.get(f"{BASE}/wheat/districts/40295/history").status_code == 404


def test_officer_mount_works_and_is_allowed_for_officer_tokens(client):
    c, state, _ = client
    state["scope"] = ("40295",)
    assert c.get(f"{OFFICER}/wheat/districts").status_code == 200
    assert field_officer_may_call(f"{OFFICER}/wheat/districts")
    assert not field_officer_may_call(f"{BASE}/wheat/districts")


def test_kharif_is_condition_only(client):
    c, state, _ = client
    body = c.get(f"{BASE}/kharif/districts").json()
    assert "Not a crop-loss forecast" in body["note"]
    assert body["count"] == 1


def test_bad_region_id_rejected(client):
    c, _, _ = client
    assert c.get(f"{BASE}/wheat/districts/bad%20id;drop/history").status_code == 422


def test_empty_scope_filters_to_no_district():
    params: dict = {}
    sql = repo._scope_sql((), "w.region_id", params)
    assert "ANY(:scope)" in sql and params["scope"] == [NO_DISTRICT]
    assert repo._scope_sql(None, "w.region_id", {}) == ""
