"""POST /auth/users and PUT /auth/users/{id}/status — F7 account provisioning.

Three things matter here and nothing else:

* both endpoints are admin-only, because either one is a privilege grant;
* a created account is hashed, never stored or echoed in plaintext, and gets
  the role the administrator asked for (which self-signup cannot do);
* an administrator cannot disable their own account or the last remaining
  administrator, because neither is recoverable through an API whose every
  route back in is require_admin.
"""
from __future__ import annotations

from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import User
from app.main import app

PASSWORD = "A-Strong-Enough-Password1"


def _user(role: str, name: str = "someone", *, active: bool = True) -> User:
    return User(
        id=f"id-{name}",
        username=name,
        email=f"{name}@x.test",
        role=role,
        is_active=active,
        hashed_password="$2b$12$existing-hash",
        created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )


class _Session:
    """Enough of AsyncSession for these two handlers.

    `scalars` is the queue of answers for successive `db.scalar(...)` calls, in
    the order the handler makes them: the username lookup, then the email
    lookup (create), or the surviving-admin count (status).
    """

    def __init__(self, *, scalars=(), get_result=None):
        self._scalars = list(scalars)
        self._get_result = get_result
        self.added: list = []
        self.commits = 0

    async def scalar(self, _stmt):
        return self._scalars.pop(0) if self._scalars else None

    async def get(self, _model, _pk):
        return self._get_result

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def refresh(self, _obj):
        return None

    @property
    def audits(self) -> list[AuditLog]:
        return [o for o in self.added if isinstance(o, AuditLog)]

    @property
    def users(self) -> list[User]:
        return [o for o in self.added if isinstance(o, User)]


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def _as(admin: User, session: _Session) -> None:
    async def fake_db():
        yield session

    app.dependency_overrides[get_current_user] = lambda: admin
    app.dependency_overrides[get_db] = fake_db


def _payload(**overrides):
    body = {
        "username": "newcomer",
        "email": "newcomer@example.org",
        "password": PASSWORD,
        "full_name": "New Comer",
        "role": "operator",
        "team": "geovision",
    }
    body.update(overrides)
    return body


# --- create -----------------------------------------------------------------


def test_create_requires_authentication(client):
    assert client.post("/api/v1/auth/users", json=_payload()).status_code == 401


@pytest.mark.parametrize("role", ["user", "viewer", "operator"])
def test_create_is_admin_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.post("/api/v1/auth/users", json=_payload()).status_code == 403


def test_create_hashes_the_password_and_never_returns_it(client):
    session = _Session()
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 201
    assert PASSWORD not in response.text
    assert "hashed_password" not in response.text
    created = session.users[0]
    assert created.hashed_password and created.hashed_password != PASSWORD
    assert created.hashed_password.startswith("$2")


def test_create_applies_the_requested_role_and_team(client):
    session = _Session()
    _as(_user("admin", "boss"), session)

    body = client.post("/api/v1/auth/users", json=_payload()).json()

    assert body["role"] == "operator"
    assert body["team"] == "geovision"
    assert body["is_active"] is True


def test_create_is_audited(client):
    session = _Session()
    _as(_user("admin", "boss"), session)

    client.post("/api/v1/auth/users", json=_payload())

    (entry,) = session.audits
    assert entry.action == "user.created"
    assert entry.actor == "boss"
    assert entry.detail["role"] == "operator"
    # The audit detail is read back on /admin/audit-logs; a password in it
    # would put the credential in front of every administrator.
    assert PASSWORD not in str(entry.detail)


def test_create_rejects_an_unknown_role(client):
    session = _Session()
    _as(_user("admin", "boss"), session)
    assert client.post("/api/v1/auth/users", json=_payload(role="superuser")).status_code == 422


def test_create_rejects_a_duplicate_username(client):
    session = _Session(scalars=[_user("user", "newcomer")])
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 400
    assert session.users == []


def test_create_rejects_a_duplicate_email(client):
    # First lookup (username) finds nothing, second (email) finds a row.
    session = _Session(scalars=[None, _user("user", "other")])
    _as(_user("admin", "boss"), session)

    assert client.post("/api/v1/auth/users", json=_payload()).status_code == 400


def test_create_enforces_the_minimum_password_length(client):
    session = _Session()
    _as(_user("admin", "boss"), session)
    assert client.post("/api/v1/auth/users", json=_payload(password="short")).status_code == 422


# --- enable / disable --------------------------------------------------------


def _status(client, user_id: str, is_active: bool):
    return client.put(f"/api/v1/auth/users/{user_id}/status", json={"is_active": is_active})


def test_status_requires_authentication(client):
    assert _status(client, "id-x", False).status_code == 401


@pytest.mark.parametrize("role", ["user", "viewer", "operator"])
def test_status_is_admin_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert _status(client, "id-x", False).status_code == 403


def test_disabling_an_account_flips_the_flag_and_audits_it(client):
    target = _user("user", "chand")
    session = _Session(get_result=target)
    _as(_user("admin", "boss"), session)

    response = _status(client, target.id, False)

    assert response.status_code == 200
    assert response.json()["is_active"] is False
    assert target.is_active is False
    (entry,) = session.audits
    assert entry.action == "user.status_change"
    assert entry.detail == {
        "username": "chand",
        "from_active": True,
        "to_active": False,
    }


def test_enabling_an_account_works_the_same_way(client):
    target = _user("user", "chand", active=False)
    session = _Session(get_result=target)
    _as(_user("admin", "boss"), session)

    assert _status(client, target.id, True).json()["is_active"] is True
    assert target.is_active is True


def test_unknown_user_is_404(client):
    session = _Session(get_result=None)
    _as(_user("admin", "boss"), session)
    assert _status(client, "id-missing", False).status_code == 404


def test_an_admin_cannot_disable_themselves(client):
    boss = _user("admin", "boss")
    session = _Session(get_result=boss)
    _as(boss, session)

    response = _status(client, boss.id, False)

    assert response.status_code == 400
    assert boss.is_active is True
    assert session.audits == []


def test_the_last_active_admin_cannot_be_disabled(client):
    other_admin = _user("admin", "deputy")
    # No other active administrator survives the change.
    session = _Session(get_result=other_admin, scalars=[0])
    _as(_user("super_admin", "boss"), session)

    response = _status(client, other_admin.id, False)

    assert response.status_code == 400
    assert "last active administrator" in response.json()["detail"]
    assert other_admin.is_active is True


def test_an_admin_can_be_disabled_while_another_remains(client):
    other_admin = _user("admin", "deputy")
    session = _Session(get_result=other_admin, scalars=[1])
    _as(_user("super_admin", "boss"), session)

    assert _status(client, other_admin.id, False).status_code == 200
    assert other_admin.is_active is False


# --- role hierarchy ---------------------------------------------------------
#
# A flat "admin" role is not a hierarchy. Every admin could mint, demote and
# disable every other admin, and demoting the last one locked the whole team
# out of the admin API with no way back that did not involve a shell.


def _role(client, user_id: str, role: str, team=None):
    return client.put(
        f"/api/v1/auth/users/{user_id}/role", json={"role": role, "team": team}
    )


def test_a_plain_admin_cannot_grant_the_admin_role(client):
    target = _user("operator", "colleague")
    _as(_user("admin", "boss"), _Session(get_result=target))

    response = _role(client, target.id, "admin")

    assert response.status_code == 403
    assert "super administrator" in response.json()["detail"]
    assert target.role == "operator"


def test_a_plain_admin_cannot_change_another_admins_role(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    response = _role(client, target.id, "viewer")

    assert response.status_code == 403
    assert target.role == "admin"


def test_a_super_admin_may_grant_the_admin_role(client):
    target = _user("operator", "colleague")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    assert _role(client, target.id, "admin").status_code == 200
    assert target.role == "admin"


def test_super_admin_cannot_be_assigned_over_the_api(client):
    target = _user("operator", "colleague")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    # Rejected by the schema: the tier is seeded, never granted.
    assert _role(client, target.id, "super_admin").status_code == 422
    assert target.role == "operator"


def test_an_admin_cannot_demote_themselves(client):
    boss = _user("admin", "boss")
    _as(boss, _Session(get_result=boss))

    response = _role(client, boss.id, "viewer")

    assert response.status_code == 400
    assert "your own administrator role" in response.json()["detail"]
    assert boss.role == "admin"


def test_the_last_administrator_cannot_be_demoted(client):
    """The lockout that set_user_status guarded against and assign_role did not.

    Demoting the final administrator left every route back in behind
    require_admin, recoverable only by re-running scripts/create_admin.py.
    """
    target = _user("admin", "deputy")
    # No other active administrator survives the change.
    _as(_user("super_admin", "root"), _Session(get_result=target, scalars=[0]))

    response = _role(client, target.id, "viewer")

    assert response.status_code == 400
    assert "last administrator" in response.json()["detail"]
    assert target.role == "admin"


def test_an_admin_can_be_demoted_while_another_remains(client):
    target = _user("admin", "deputy")
    _as(_user("super_admin", "root"), _Session(get_result=target, scalars=[1]))

    assert _role(client, target.id, "viewer").status_code == 200
    assert target.role == "viewer"


def test_a_plain_admin_cannot_create_an_administrator(client):
    """Otherwise the assign_role guard is bypassable by creating a new account."""
    _as(_user("admin", "boss"), _Session())

    response = client.post("/api/v1/auth/users", json=_payload(role="admin"))

    assert response.status_code == 403
    assert "super administrator" in response.json()["detail"]


def test_a_plain_admin_cannot_disable_an_administrator(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    response = _status(client, target.id, False)

    assert response.status_code == 403
    assert target.is_active is True
