"""Modules 3, 5 and 6 — the endpoints added for flood extent, damage and risk.

What matters here is what the API promises when it has nothing: an empty
result must say why, and must never present an unassessed district as safe or
invent a building count.
"""
from __future__ import annotations

from datetime import date

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.intelligence import damage as damage_engine
from app.intelligence import hazards as hazard_engine
from app.main import app


def _user(role: str = "admin") -> User:
    return User(
        id=f"id-{role}", username=role, email=f"{role}@example.org",
        role=role, is_active=True, hashed_password="$2b$12$x",
    )


class _Empty:
    """A session that finds nothing, for the no-data paths."""

    def __init__(self):
        self.added: list = []

    async def execute(self, _stmt):
        return self

    def scalars(self):
        return self

    def all(self):
        return []

    async def scalar(self, _stmt=None):
        return None

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        return None


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def _as(user: User, session=None):
    session = session or _Empty()

    async def fake_db():
        yield session

    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = fake_db
    return session


# --- Module 6: risk classification -------------------------------------------


def test_the_specified_risk_boundaries_are_what_the_engine_uses():
    assert hazard_engine.RISK_BANDS == (
        (80.0, "CRITICAL"),
        (60.0, "HIGH"),
        (40.0, "MEDIUM"),
        (0.0, "LOW"),
    )


@pytest.mark.parametrize(
    "score,level,action",
    [
        (92.0, "CRITICAL", "Immediate intervention required"),
        (80.0, "CRITICAL", "Immediate intervention required"),
        (79.9, "HIGH", "Priority monitoring and pre-positioning"),
        (60.0, "HIGH", "Priority monitoring and pre-positioning"),
        (59.9, "MEDIUM", "Regular monitoring; standby readiness"),
        (40.0, "MEDIUM", "Regular monitoring; standby readiness"),
        (39.9, "LOW", "Standard monitoring protocols"),
        (0.0, "LOW", "Standard monitoring protocols"),
    ],
)
def test_each_band_carries_its_action(score, level, action):
    assert hazard_engine.classify(score, hazard_engine.RISK_BANDS) == level
    assert hazard_engine.recommended_action(level) == action


def test_an_unassessed_district_gets_no_action():
    # "Standard monitoring protocols" for a district nobody assessed would
    # present a gap in coverage as an all-clear.
    assert hazard_engine.recommended_action("INSUFFICIENT_DATA") is None


def test_the_fused_result_carries_its_action():
    components = {
        hazard_engine.HAZARD_DROUGHT: hazard_engine.HazardResult(
            hazard="drought", score=90.0, level="EXTREME", confidence=0.8
        ),
        hazard_engine.HAZARD_FLOOD: hazard_engine.HazardResult(
            hazard="flood", score=85.0, level="SEVERE", confidence=0.8
        ),
    }
    payload = hazard_engine.multi_hazard(components).to_json()
    assert payload["level"] == "CRITICAL"
    assert payload["recommended_action"] == "Immediate intervention required"


def test_a_hazard_level_that_is_not_a_risk_band_carries_no_action():
    drought = hazard_engine.HazardResult(
        hazard="drought", score=70.0, level="SEVERE", confidence=0.8
    )
    assert drought.to_json()["recommended_action"] is None


def test_the_damage_weighting_is_offered_and_sums_to_one():
    weights = hazard_engine.MULTI_HAZARD_WEIGHTS_WITH_DAMAGE
    assert hazard_engine.HAZARD_DAMAGE in weights
    assert sum(weights.values()) == pytest.approx(1.0)


def test_damage_can_be_fused_when_the_caller_asks_for_it():
    components = {
        hazard_engine.HAZARD_FLOOD: hazard_engine.HazardResult(
            hazard="flood", score=60.0, level="MAJOR", confidence=0.7
        ),
        hazard_engine.HAZARD_DAMAGE: hazard_engine.HazardResult(
            hazard="building_damage", score=80.0, level="DESTROYED", confidence=0.6
        ),
    }
    result = hazard_engine.multi_hazard(
        components, weights=hazard_engine.MULTI_HAZARD_WEIGHTS_WITH_DAMAGE
    )
    assert result.score is not None
    assert {c.component for c in result.contributors} == {"flood", "building_damage"}


# --- Module 3: flood extent ---------------------------------------------------


def test_flood_extent_requires_authentication(client):
    assert client.get("/api/v1/intelligence/flood/extent").status_code == 401


def test_flood_extent_says_why_it_is_empty(client):
    _as(_user("user"))
    body = client.get("/api/v1/intelligence/flood/extent").json()
    assert body["data_source"] == "no_data"
    assert body["count"] == 0
    assert body["features"] == []
    assert body["mode"] == "current"
    # Says why, and how to produce one — including for chosen districts.
    assert "no flood extent has been computed" in body["detail"]
    assert "region_id" in body["detail"]


def test_vectorising_is_restricted_to_operators(client):
    _as(_user("viewer"))
    assert client.post("/api/v1/intelligence/flood/extent").status_code == 403


def test_vectorising_without_a_cycle_screens_by_rainfall_not_a_crash(client):
    # Before fx3 this was a 409 ("run a cycle first"), which meant no flood map
    # could ever be produced while the flood engine lacked a Sentinel-1
    # baseline. Now rainfall screening picks districts; with no rainfall data
    # it says so and assesses nothing rather than guessing.
    _as(_user("operator"))
    response = client.post("/api/v1/intelligence/flood/extent")
    assert response.status_code == 202
    body = response.json()
    assert body["regions_requested"] == 0
    assert body["selection"]["method"] == "rainfall_screen"
    assert "rainfall data unavailable" in body["detail"]


def test_the_extent_mask_matches_the_severity_mask():
    # One definition of "water", used by both paths, so an extent polygon can
    # never disagree with the score drawn over it.
    from app.services import flood_extent

    spec = flood_extent.water_spec()
    assert spec.threshold == -15.0
    assert spec.max_slope_degrees == 5.0


# --- Module 5: damage ---------------------------------------------------------


def test_damage_requires_authentication(client):
    assert client.get("/api/v1/intelligence/damage").status_code == 401


def test_damage_says_why_it_is_empty_rather_than_showing_zero(client):
    _as(_user("user"))
    body = client.get("/api/v1/intelligence/damage").json()
    assert body["data_source"] == "no_data"
    assert body["count"] == 0
    assert body["regions"] == []
    assert "built-up fraction" in body["detail"]


def test_built_up_sync_is_restricted_to_operators(client):
    _as(_user("user"))
    assert client.post("/api/v1/intelligence/built-up/sync").status_code == 403


def test_the_damage_vocabulary_is_the_briefs_three_classes():
    assert damage_engine.DAMAGE_LEVELS == ("DESTROYED", "PARTIAL", "SAFE")


# --- Risk history (per-region stored cycles) ---------------------------------


class _Rows:
    """A session whose one query returns fixed rows, newest first like the SQL."""

    def __init__(self, rows):
        self._rows = rows

    async def execute(self, _stmt):
        return self

    def all(self):
        return self._rows


def _point(day: int, score, level: str):
    from types import SimpleNamespace

    return SimpleNamespace(
        reference_date=date(2026, 9, day), score=score, level=level, confidence=0.8
    )


def test_risk_history_reports_direction_from_the_last_two_scored_cycles(client):
    _as(_user("viewer"), _Rows([
        _point(27, None, "INSUFFICIENT_DATA"),
        _point(20, 71.0, "HIGH"),
        _point(13, 58.0, "MEDIUM"),
    ]))
    body = client.get("/api/v1/intelligence/hazards/PK-1/history").json()
    assert [p["reference_date"] for p in body["points"]] == [
        "2026-09-13", "2026-09-20", "2026-09-27",
    ]
    # The unscored cycle stays null; it is not dropped or filled in.
    assert body["points"][-1]["score"] is None
    assert body["direction"] == "increasing"
    assert body["delta"] == 13.0


def test_risk_history_has_no_direction_without_two_scored_cycles(client):
    _as(_user("viewer"), _Rows([_point(27, None, "INSUFFICIENT_DATA")]))
    body = client.get("/api/v1/intelligence/hazards/PK-1/history").json()
    assert body["direction"] is None
    assert body["scored_count"] == 0
    assert body["detail"]


# --- Hazard coverage ------------------------------------------------------------


class _Coverage:
    """Empty store: no cycles, no observations, no ingestion runs."""

    async def execute(self, _stmt):
        return self

    def all(self):
        return []

    async def scalar(self, _stmt=None):
        return None


def test_hazard_coverage_reports_gaps_without_inventing_scores(client):
    _as(_user("viewer"), _Coverage())
    body = client.get("/api/v1/intelligence/hazard-coverage").json()
    assert body["latest_cycle"] is None
    names = [h["hazard"] for h in body["hazards"]]
    assert names == ["multi_hazard", "drought", "crop_stress", "heat_stress", "flood"]
    for h in body["hazards"]:
        assert h["scored_in_latest_cycle"] == 0
        assert h["latest_scored_cycle"] is None
        assert all(i["latest_observation"] is None for i in h["inputs"])
    assert body["ingestion"]["last_daily_success"] is None


# --- Module 9.7: test send goes to the caller only ---------------------------


def test_test_notification_goes_only_to_the_caller(client, monkeypatch):
    from app.services.notifications import channels

    sent_to: list = []

    async def fake_email(*, to_email, subject, text_body, html_body=None):
        sent_to.append(to_email)
        return channels.DeliveryResult(status="sent", detail={"tries": 1})

    monkeypatch.setattr(channels, "send_email", fake_email)
    _as(_user("user"))
    r = client.post("/api/v1/notifications/test", json={"to": "someone-else@example.org"})
    assert r.status_code == 200, r.text
    assert sent_to == ["user@example.org"]
    body = r.json()
    assert body["status"] == "success"
    assert body["channels"]["push"][0]["status"] == "skipped"


def test_test_notification_reports_an_unconfigured_channel(client, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "SENDGRID_API_KEY", None, raising=False)
    _as(_user("user"))
    r = client.post("/api/v1/notifications/test")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "not_delivered"
    assert body["channels"]["email"]["status"] == "skipped"
    assert "SENDGRID_API_KEY" in body["channels"]["email"]["error"]
