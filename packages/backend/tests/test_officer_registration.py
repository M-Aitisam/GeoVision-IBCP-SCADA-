"""Field officer registration: POST /auth/users with a district.

What must hold:

* a field officer account cannot be created without a district, nor with one
  that is not in gv_region_geometry_stats;
* the account and its gv_officer_districts row are created in one commit;
* any other role refuses a district, and its creation is otherwise unchanged;
* only administrators can do any of it (the same require_admin as before);
* leaving the field officer role removes the account's district rows, so they
  cannot silently come back if it is made an officer again.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.field import OfficerDistrict
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import User
from app.main import app

PASSWORD = "A-Strong-Enough-Password1"
LAHORE = RegionGeometryStats(region_id="23666", district="Lahore District", province="Punjab")


def _user(role: str, name: str = "someone") -> User:
    return User(id=f"id-{name}", username=name, email=f"{name}@x.test", role=role,
                is_active=True, hashed_password="$2b$12$existing-hash",
                created_at=datetime(2026, 1, 1, tzinfo=timezone.utc))


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return self

    def all(self):
        return list(self._rows)


class _Session:
    def __init__(self, *, districts=(), get_user=None, assigned=()):
        self.districts = {d.region_id: d for d in districts}
        self.get_user = get_user
        self.assigned = list(assigned)
        self.added: list = []
        self.executed: list = []
        self.commits = 0
        self.flushes = 0

    async def scalar(self, _stmt):
        return None  # no duplicate username/email; no admin count needed

    async def get(self, model, pk):
        if model is RegionGeometryStats:
            return self.districts.get(pk)
        if model is User:
            return self.get_user
        return None

    async def execute(self, stmt):
        self.executed.append(str(stmt))
        return _Result(self.assigned)

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        self.flushes += 1

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        pass

    async def refresh(self, _obj):
        return None

    def of(self, kind):
        return [o for o in self.added if isinstance(o, kind)]


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def _as(actor: User, session: _Session) -> None:
    async def fake_db():
        yield session

    app.dependency_overrides[get_current_user] = lambda: actor
    app.dependency_overrides[get_db] = fake_db


def _payload(**overrides):
    body = {"username": "officer_one1", "email": "officer.one@example.org", "password": PASSWORD,
            "full_name": "Officer One", "role": "field_officer", "team": None, "region_id": "23666"}
    body.update(overrides)
    return body


@pytest.mark.parametrize("actor_role", ["admin", "super_admin"])
def test_admins_create_an_officer_with_its_district(client, actor_role):
    session = _Session(districts=[LAHORE])
    _as(_user(actor_role, "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload())
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["role"] == "field_officer"
    assert body["districts"] == [{"region_id": "23666", "district": "Lahore District", "province": "Punjab"}]

    [user] = session.of(User)
    [link] = session.of(OfficerDistrict)
    assert link.user_id == user.id and user.id  # id known before the flush
    assert link.region_id == "23666" and link.assigned_by == "boss"
    assert session.commits == 1  # account and assignment together
    [audit] = session.of(AuditLog)
    assert audit.entity_id == user.id and audit.detail["region_id"] == "23666"


@pytest.mark.parametrize("region", [None, "", "   "])
def test_officer_without_a_district_is_refused(client, region):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(region_id=region))
    assert response.status_code == 422
    assert "district" in response.json()["detail"].lower()
    assert session.added == [] and session.commits == 0


def test_officer_with_an_unknown_district_is_refused(client):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(region_id="NOT-A-DISTRICT"))
    assert response.status_code == 422
    assert session.added == [] and session.commits == 0


@pytest.mark.parametrize("role", ["user", "viewer"])
def test_other_roles_refuse_a_district(client, role):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(role=role))
    assert response.status_code == 422
    assert session.commits == 0


@pytest.mark.parametrize("role", ["user"])
def test_other_roles_are_created_as_before(client, role):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(role=role, region_id=None))
    assert response.status_code == 201
    assert "districts" not in response.json()
    assert session.of(OfficerDistrict) == [] and session.flushes == 0


@pytest.mark.parametrize("role", ["operator", "user", "viewer", "field_officer"])
def test_only_administrators_can_create_officers(client, role):
    session = _Session(districts=[LAHORE])
    _as(_user(role, "nobody"), session)
    assert client.post("/api/v1/auth/users", json=_payload()).status_code == 403
    assert session.added == []


def test_officers_cannot_change_their_own_assignment(client):
    officer = _user("field_officer", "fo")
    session = _Session(districts=[LAHORE], get_user=officer)
    _as(officer, session)
    assert client.put(f"/api/v1/officer/admin/assignments/{officer.id}",
                      json={"region_ids": ["23666"]}).status_code == 403
    assert client.put(f"/api/v1/auth/users/{officer.id}/role",
                      json={"role": "field_officer"}).status_code == 403


def test_leaving_the_officer_role_clears_its_districts(client):
    officer = _user("field_officer", "fo")
    session = _Session(get_user=officer, assigned=["23666"])
    _as(_user("admin", "boss"), session)
    response = client.put(f"/api/v1/auth/users/{officer.id}/role", json={"role": "viewer"})
    assert response.status_code == 200
    assert any("DELETE FROM gv_officer_districts" in s for s in session.executed)
    [audit] = session.of(AuditLog)
    assert audit.detail["cleared_districts"] == ["23666"]


def test_other_role_changes_do_not_touch_assignments(client):
    plain = _user("user", "pl")
    session = _Session(get_user=plain)
    _as(_user("admin", "boss"), session)
    assert client.put(f"/api/v1/auth/users/{plain.id}/role", json={"role": "viewer"}).status_code == 200
    assert session.executed == []
    assert "cleared_districts" not in session.of(AuditLog)[0].detail


def test_reassignment_cannot_leave_an_officer_without_a_district(client):
    officer = _user("field_officer", "fo")
    session = _Session(get_user=officer)
    _as(_user("admin", "boss"), session)
    response = client.put(f"/api/v1/officer/admin/assignments/{officer.id}", json={"region_ids": []})
    assert response.status_code == 422
    assert session.commits == 0


def test_an_operator_is_created_with_a_district(client):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(role="operator"))
    assert response.status_code == 201, response.text
    [row] = session.of(OfficerDistrict)
    assert row.region_id == LAHORE.region_id


def test_an_operator_needs_a_district(client):
    session = _Session(districts=[LAHORE])
    _as(_user("admin", "boss"), session)
    response = client.post("/api/v1/auth/users", json=_payload(role="operator", region_id=None))
    assert response.status_code == 422 and "operator" in response.json()["detail"]
    assert session.commits == 0


def test_leaving_the_operator_role_clears_its_district(client):
    operator = _user("operator", "op")
    session = _Session(get_user=operator, assigned=["23666"])
    _as(_user("admin", "boss"), session)
    assert client.put(f"/api/v1/auth/users/{operator.id}/role", json={"role": "viewer"}).status_code == 200
    assert any("DELETE FROM gv_officer_districts" in s for s in session.executed)
