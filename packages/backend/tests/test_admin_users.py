"""GET /auth/users — the admin panel's user list.

Only the gating and the projection matter: the list must be admin-only and
must never carry a password hash.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.main import app


def _user(role: str, name: str = "someone") -> User:
    return User(
        id=f"id-{name}", username=name, email=f"{name}@x.test", role=role,
        is_active=True, hashed_password="$2b$12$secret-hash",
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )


class _Scalars:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows


class _Result:
    def __init__(self, rows):
        self._rows = rows

    def scalars(self):
        return _Scalars(self._rows)


class _Session:
    def __init__(self, rows):
        self.rows = rows

    async def execute(self, _stmt):
        return _Result(self.rows)


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def test_requires_authentication(client):
    assert client.get("/api/v1/auth/users").status_code == 401


@pytest.mark.parametrize("role", ["user", "viewer", "operator"])
def test_is_admin_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.get("/api/v1/auth/users").status_code == 403


def test_admin_gets_public_projection_only(client):
    rows = [_user("admin", "alice"), _user("user", "bob")]

    async def fake_db():
        yield _Session(rows)

    app.dependency_overrides[get_current_user] = lambda: rows[0]
    app.dependency_overrides[get_db] = fake_db
    response = client.get("/api/v1/auth/users")
    assert response.status_code == 200
    body = response.json()
    assert body["count"] == 2
    # Only what this caller may actually grant. rows[0] is a plain admin, so
    # "admin" is absent: promoting someone to your own tier is a super_admin
    # decision, and offering it here would only produce a 403.
    # field_officer is grantable by a plain admin (Phase 3: admins provision
    # officers for their districts); admin and super_admin still are not.
    assert {"operator", "user", "viewer", "field_officer"} == set(body["roles"])
    assert body["actor_role"] == rows[0].role
    assert "hashed_password" not in response.text
    assert "secret-hash" not in response.text
    assert body["users"][1]["username"] == "bob"
