"""Land-level flood nowcast API: district scoping, officer path access, payloads.

No database: the repo functions are replaced and the auth / DB / scope
dependencies overridden, as in test_landgrid_drought.py.
"""
from __future__ import annotations

from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.core.deps import field_officer_may_call, get_current_user
from app.db.database import get_db
from app.main import app
from app.services import landgrid_flood as repo
from app.services.district_scope import NO_DISTRICT, district_scope

BASE = "/api/v1/features/landgrid-flood"
OFFICER = "/api/v1/officer/landgrid-flood"
ISSUE = date(2022, 8, 21)


def _row(region_id: str) -> dict:
    return {"region_id": region_id, "province": "Sindh", "district": f"D{region_id}",
            "issued_on": ISSUE, "window_end": date(2022, 8, 28), "held_out": True,
            "p_mean": 0.2, "p_max": 0.9, "risk_level": "severe", "share_severe": 0.3,
            "share_warning": 0.1, "share_watch": 0.1, "flooded_now_share": 0.25,
            "main_driver": "water already present (radar)", "rain_forecast_mm": 98.0,
            "farmland_squares": 2500, "observed_flood_share": 0.31, "observed_squares": 2400}


class _User:
    id = "u1"
    role = "operator"


@pytest.fixture
def client(monkeypatch):
    calls: dict = {}

    async def fake_latest(db):
        return ISSUE

    async def fake_districts(db, issued_on, scope):
        calls["scope"] = scope
        calls["issued_on"] = issued_on
        rows = [_row("40295"), _row("40400")]
        return rows if scope is None else [r for r in rows if r["region_id"] in scope]

    async def fake_history(db, region_id, since):
        calls["since"] = since
        return [{k: v for k, v in _row(region_id).items()
                 if k not in ("region_id", "province", "district", "farmland_squares")}]

    async def fake_squares(db, region_id, issued_on):
        return [{"cell_id": "365,3113", "lon": 68.1, "lat": 28.3, "p_flood": 0.7,
                 "risk_level": "warning", "main_driver": "rain forecast", "wet_now": False,
                 "rain_forecast_mm": 98.0}]

    monkeypatch.setattr(repo, "latest_issue", fake_latest)
    monkeypatch.setattr(repo, "latest_square_issue", fake_latest)
    monkeypatch.setattr(repo, "districts", fake_districts)
    monkeypatch.setattr(repo, "history", fake_history)
    monkeypatch.setattr(repo, "squares", fake_squares)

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


def test_national_user_sees_all_districts_latest_issue(client):
    c, state, calls = client
    r = c.get(f"{BASE}/districts")
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 2 and body["issued_on"] == ISSUE.isoformat()
    assert body["model_version"] == repo.FLOOD_MODEL
    assert calls["scope"] is None and calls["issued_on"] == ISSUE


def test_issue_date_can_be_chosen(client):
    c, _, calls = client
    assert c.get(f"{BASE}/districts?issued_on=2022-08-13").status_code == 200
    assert calls["issued_on"] == date(2022, 8, 13)


def test_operator_only_gets_own_district(client):
    c, state, calls = client
    state["scope"] = ("40295",)
    r = c.get(f"{BASE}/districts")
    assert [i["region_id"] for i in r.json()["items"]] == ["40295"]
    assert calls["scope"] == ("40295",)


@pytest.mark.parametrize("path", ["/districts/40400/history", "/districts/40400/squares"])
def test_other_district_is_404_not_403(client, path):
    c, state, _ = client
    state["scope"] = ("40295",)
    assert c.get(BASE + path).status_code == 404


def test_own_district_history_and_squares(client):
    c, state, calls = client
    state["scope"] = ("40295",)
    h = c.get(f"{BASE}/districts/40295/history?since=2022-01-01")
    assert h.status_code == 200 and h.json()["items"][0]["observed_flood_share"] == 0.31
    assert calls["since"] == date(2022, 1, 1)
    s = c.get(f"{BASE}/districts/40295/squares")
    assert s.status_code == 200 and s.json()["items"][0]["wet_now"] is False


def test_unassigned_district_bound_user_sees_nothing(client):
    c, state, _ = client
    state["scope"] = ()
    assert c.get(f"{BASE}/districts").json()["count"] == 0
    assert c.get(f"{BASE}/districts/40295/history").status_code == 404


def test_officer_mount_works_and_is_allowed_for_officer_tokens(client):
    c, state, _ = client
    state["scope"] = ("40295",)
    assert c.get(f"{OFFICER}/districts").status_code == 200
    assert field_officer_may_call(f"{OFFICER}/districts")
    assert not field_officer_may_call(f"{BASE}/districts")


def test_bad_inputs_rejected(client):
    c, _, _ = client
    assert c.get(f"{BASE}/districts/bad%20id;drop/history").status_code == 422
    assert c.get(f"{BASE}/districts?issued_on=not-a-date").status_code == 422


def test_empty_scope_filters_to_no_district():
    params: dict = {}
    sql = repo._scope_sql((), "f.region_id", params)
    assert "ANY(:scope)" in sql and params["scope"] == [NO_DISTRICT]
    assert repo._scope_sql(None, "f.region_id", {}) == ""
