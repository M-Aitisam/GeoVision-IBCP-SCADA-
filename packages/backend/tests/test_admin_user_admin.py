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

from app.api.v1.endpoints.auth import validate_password_strength
from app.core.deps import get_current_user
from app.core.security import verify_password
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.field import OfficerDistrict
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
        self.deleted: list = []
        self.commits = 0

    async def scalar(self, _stmt):
        return self._scalars.pop(0) if self._scalars else None

    async def get(self, _model, _pk):
        return self._get_result

    def add(self, obj):
        self.added.append(obj)

    async def execute(self, _stmt):
        # District lookups and the exchange-code cleanup on delete.
        class _Result:
            def scalars(self):
                return self

            def all(self):
                return []

        return _Result()

    async def delete(self, obj):
        self.deleted.append(obj)

    async def commit(self):
        self.commits += 1

    async def flush(self):
        return None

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


DISTRICT = RegionGeometryStats(region_id="PK-A", district="Lahore", province="Punjab")


def _payload(**overrides):
    body = {
        "username": "newcomer7",
        "email": "newcomer@example.org",
        "password": PASSWORD,
        "full_name": "New Comer",
        "role": "operator",
        "team": "geovision",
        # Operators are district-bound: created with their one district.
        "region_id": "PK-A",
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
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 201
    assert PASSWORD not in response.text
    assert "hashed_password" not in response.text
    created = session.users[0]
    assert created.hashed_password and created.hashed_password != PASSWORD
    assert created.hashed_password.startswith("$2")


def test_create_applies_the_requested_role_and_team(client):
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)

    body = client.post("/api/v1/auth/users", json=_payload()).json()

    assert body["role"] == "operator"
    assert body["team"] == "geovision"
    assert body["is_active"] is True


def test_create_is_audited(client):
    session = _Session(get_result=DISTRICT)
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
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)
    assert client.post("/api/v1/auth/users", json=_payload(role="superuser")).status_code == 422


def test_create_rejects_a_duplicate_username(client):
    # _payload() uses username "newcomer7", so this row collides on username.
    session = _Session(get_result=DISTRICT, scalars=[_user("user", "newcomer7")])
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 400
    assert session.users == []


def test_create_rejects_a_duplicate_email(client):
    # Username and email are now checked in one OR query rather than two
    # lookups, so the clash arrives as a single answer.
    clash = _user("user", "other")
    clash.email = _payload()["email"]
    session = _Session(get_result=DISTRICT, scalars=[clash])
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 400
    assert "Email already exists" in response.json()["detail"]


def test_a_duplicate_from_a_deleted_account_says_so(client):
    """Username and email are retained on a soft delete so Restore works.

    Without this message the administrator sees "already exists" for an
    account that is nowhere in the list they are looking at.
    """
    clash = _user("user", "newcomer7")
    clash.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    session = _Session(get_result=DISTRICT, scalars=[clash])
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 400
    assert "deleted earlier" in response.json()["detail"]
    assert "permanently" in response.json()["detail"]


def test_create_enforces_the_minimum_password_length(client):
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)
    assert client.post("/api/v1/auth/users", json=_payload(password="short")).status_code == 422


def test_an_operator_is_created_with_its_district(client):
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload())

    assert response.status_code == 201, response.text
    (assignment,) = [o for o in session.added if isinstance(o, OfficerDistrict)]
    assert assignment.region_id == "PK-A" and assignment.user_id == session.users[0].id
    assert response.json()["districts"][0]["district"] == "Lahore"


def test_an_operator_without_a_district_is_refused(client):
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload(region_id=None))

    assert response.status_code == 422
    assert "operator" in response.json()["detail"]
    assert session.users == []


def test_a_national_role_cannot_be_given_a_district(client):
    session = _Session(get_result=DISTRICT)
    _as(_user("admin", "boss"), session)
    assert client.post("/api/v1/auth/users", json=_payload(role="user")).status_code == 422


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
    session = _Session()
    _as(_user("admin", "boss"), session)

    response = client.post("/api/v1/auth/users", json=_payload(role="super_admin"))

    assert response.status_code == 422
    assert session.users == []


def test_not_even_the_super_admin_can_create_another_super_admin(client):
    """There is exactly one super administrator: the seeded account."""
    session = _Session()
    _as(_user("super_admin", "root"), session)

    response = client.post("/api/v1/auth/users", json=_payload(role="super_admin"))

    assert response.status_code == 422
    assert "only one super administrator" in response.text
    assert session.users == []


def test_the_create_form_is_never_offered_super_admin(client):
    _as(_user("super_admin", "root"), _Session())
    body = client.get("/api/v1/auth/users").json()
    assert body["create_roles"] == ["field_officer", "operator", "user"]


@pytest.mark.parametrize("role", ["admin", "viewer"])
def test_admin_and_viewer_are_not_offered_for_new_accounts(client, role):
    """Both still exist for accounts that hold them; new accounts get neither."""
    session = _Session()
    _as(_user("super_admin", "root"), session)

    response = client.post("/api/v1/auth/users", json=_payload(role=role))

    assert response.status_code == 422
    assert session.users == []


def test_a_plain_admin_cannot_disable_an_administrator(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    response = _status(client, target.id, False)

    assert response.status_code == 403
    assert target.is_active is True

# --- full CRUD: edit, delete, restore, reset password -----------------------
#
# The hierarchy guards are shared with assign_role via _assert_may_manage, so
# these cover the paths that are specific to each verb: what a soft delete
# actually does, what Restore hands back, and the one-time password.


def _edit(client, user_id: str, **fields):
    return client.put(f"/api/v1/auth/users/{user_id}", json=fields)


def _delete(client, user_id: str, reason: str | None = None):
    params = {"reason": reason} if reason else None
    return client.delete(f"/api/v1/auth/users/{user_id}", params=params)


def _restore(client, user_id: str):
    return client.post(f"/api/v1/auth/users/{user_id}/restore")


def _reset(client, user_id: str):
    return client.post(f"/api/v1/auth/users/{user_id}/reset-password")


# --- edit -------------------------------------------------------------------


def test_super_admin_can_edit_every_field(client):
    target = _user("operator", "colleague")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    response = _edit(
        client,
        target.id,
        username="renamed2",
        email="renamed@ndma.gov.pk",
        full_name="Renamed Person",
        team="flood",
    )

    assert response.status_code == 200
    assert target.username == "renamed2"
    assert target.email == "renamed@ndma.gov.pk"
    assert target.full_name == "Renamed Person"
    assert target.team == "flood"


def test_an_omitted_field_is_left_alone(client):
    """exclude_unset: sending only what changed must not blank the rest."""
    target = _user("operator", "colleague")
    target.full_name = "Original Name"
    _as(_user("super_admin", "root"), _Session(get_result=target))

    assert _edit(client, target.id, team="soil").status_code == 200
    assert target.full_name == "Original Name"
    assert target.username == "colleague"


def test_a_plain_admin_cannot_edit_an_administrator(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    response = _edit(client, target.id, email="taken.over@ndma.gov.pk")

    assert response.status_code == 403
    assert target.email != "taken.over@ndma.gov.pk"


def test_a_plain_admin_cannot_promote_through_the_edit_form(client):
    """Otherwise the edit form is a softer door to the same privilege."""
    target = _user("operator", "colleague")
    _as(_user("admin", "boss"), _Session(get_result=target))

    assert _edit(client, target.id, role="admin").status_code == 403
    assert target.role == "operator"


def test_nobody_edits_their_own_role(client):
    boss = _user("super_admin", "root")
    _as(boss, _Session(get_result=boss))

    response = _edit(client, boss.id, role="viewer")

    assert response.status_code == 400
    assert "your own role" in response.json()["detail"]
    assert boss.role == "super_admin"


def test_edit_rejects_an_implausible_email(client):
    """The rule that caught abc@g.com applies to edits too, not just creation."""
    target = _user("operator", "colleague")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    assert _edit(client, target.id, email="abc@g.com").status_code == 422


def test_edit_refuses_a_deleted_account(client):
    target = _user("operator", "colleague")
    target.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    _as(_user("super_admin", "root"), _Session(get_result=target))

    assert _edit(client, target.id, full_name="Ghost").status_code == 404


def test_edit_records_only_what_moved(client):
    target = _user("operator", "colleague")
    target.full_name = "Before"
    session = _Session(get_result=target)
    _as(_user("super_admin", "root"), session)

    _edit(client, target.id, full_name="After", team=None)

    entry = next(o for o in session.added if isinstance(o, AuditLog))
    assert entry.action == "user.updated"
    assert entry.detail["changed"] == {
        "full_name": {"from": "Before", "to": "After"}
    }


# --- delete -----------------------------------------------------------------


def test_delete_removes_the_account_row(client):
    target = _user("user", "chand")
    session = _Session(get_result=target)
    _as(_user("super_admin", "root"), session)

    response = _delete(client, target.id)

    assert response.status_code == 200
    # Removed for good: the row goes, and with it (ON DELETE CASCADE) its
    # sessions and assignments. Nothing is merely flagged.
    assert session.deleted == [target]
    assert response.json()["status"] == "deleted"


def test_delete_frees_the_username_and_reports_what_was_deleted(client):
    target = _user("field_officer", "chand")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    body = _delete(client, target.id, reason="left the department").json()

    assert body["username"] == "chand"
    assert body["previous_user_id"] == target.id
    assert body["reason"] == "left the department"


def test_a_super_admin_cannot_delete_themselves(client):
    root = _user("super_admin", "root")
    _as(root, _Session(get_result=root))

    response = _delete(client, root.id)

    assert response.status_code == 400
    assert "your own account" in response.json()["detail"]
    assert root.deleted_at is None


def test_the_last_administrator_cannot_be_deleted(client):
    target = _user("super_admin", "only-root")
    # No other active, undeleted administrator survives.
    _as(_user("super_admin", "root"), _Session(get_result=target, scalars=[0]))

    response = _delete(client, target.id)

    assert response.status_code == 400
    assert "last administrator" in response.json()["detail"]
    assert target.deleted_at is None


def test_an_administrator_can_be_deleted_while_another_remains(client):
    target = _user("admin", "deputy")
    _as(_user("super_admin", "root"), _Session(get_result=target, scalars=[1]))

    assert _delete(client, target.id).status_code == 200


def test_a_plain_admin_cannot_delete_an_administrator(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    assert _delete(client, target.id).status_code == 403
    assert target.deleted_at is None


def test_a_plain_admin_can_delete_the_tiers_below(client):
    target = _user("operator", "colleague")
    _as(_user("admin", "boss"), _Session(get_result=target))

    assert _delete(client, target.id).status_code == 200


def test_an_account_soft_deleted_earlier_can_be_purged(client):
    """Accounts deleted before deletion was permanent still hold their names."""
    target = _user("user", "chand")
    target.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    session = _Session(get_result=target)
    _as(_user("super_admin", "root"), session)

    assert _delete(client, target.id).status_code == 200
    assert session.deleted == [target]
    assert session.audits[0].detail["was_soft_deleted"] is True


def test_deleting_a_missing_account_is_404(client):
    _as(_user("super_admin", "root"), _Session(get_result=None))
    assert _delete(client, "nobody").status_code == 404


def test_delete_is_audited(client):
    target = _user("user", "chand")
    session = _Session(get_result=target)
    _as(_user("super_admin", "root"), session)

    _delete(client, target.id)

    entry = next(o for o in session.added if isinstance(o, AuditLog))
    assert entry.action == "user.deleted"
    assert entry.detail["event"] == "USER DELETED"
    assert entry.detail["permanent"] is True
    assert entry.actor == "root"
    # Minimum needed for the record: no email, hash or token survives.
    assert "email" not in entry.detail
    assert not any("password" in k or "token" in k for k in entry.detail)


# --- restore ----------------------------------------------------------------


def test_restore_brings_the_account_back_disabled(client):
    """Restoring a record and handing back a sign-in are separate decisions."""
    target = _user("user", "chand", active=False)
    target.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    _as(_user("super_admin", "root"), _Session(get_result=target))

    response = _restore(client, target.id)

    assert response.status_code == 200
    assert target.deleted_at is None
    assert target.is_active is False


def test_restoring_a_live_account_is_refused(client):
    target = _user("user", "chand")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    assert _restore(client, target.id).status_code == 400


def test_a_plain_admin_cannot_restore_an_administrator(client):
    target = _user("admin", "peer")
    target.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    _as(_user("admin", "boss"), _Session(get_result=target))

    assert _restore(client, target.id).status_code == 403
    assert target.deleted_at is not None


# --- reset password ---------------------------------------------------------


def test_reset_returns_a_usable_one_time_password(client):
    target = _user("user", "chand")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    response = _reset(client, target.id)

    assert response.status_code == 200
    temporary = response.json()["temporary_password"]
    # It is the real credential, not a placeholder: it must verify against
    # what was stored, and satisfy the rules a user-chosen password must.
    assert verify_password(temporary, target.hashed_password)
    assert validate_password_strength(temporary) == temporary


def test_reset_forces_a_change_on_next_use(client):
    target = _user("user", "chand")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    _reset(client, target.id)

    assert target.must_change_password is True


def test_the_temporary_password_is_never_audited(client):
    target = _user("user", "chand")
    session = _Session(get_result=target)
    _as(_user("super_admin", "root"), session)

    temporary = _reset(client, target.id).json()["temporary_password"]

    entry = next(o for o in session.added if isinstance(o, AuditLog))
    assert entry.action == "user.password_reset"
    assert temporary not in str(entry.detail)


def test_two_resets_never_produce_the_same_password(client):
    target = _user("user", "chand")
    _as(_user("super_admin", "root"), _Session(get_result=target))

    first = _reset(client, target.id).json()["temporary_password"]
    second = _reset(client, target.id).json()["temporary_password"]

    assert first != second


def test_reset_refuses_a_google_account(client):
    """There is no password to reset, and creating one would convert it."""
    target = _user("user", "chand")
    target.hashed_password = None
    target.google_id = "google-subject-123"
    _as(_user("super_admin", "root"), _Session(get_result=target))

    response = _reset(client, target.id)

    assert response.status_code == 400
    assert "Google" in response.json()["detail"]


def test_a_plain_admin_cannot_reset_an_administrators_password(client):
    target = _user("admin", "peer")
    _as(_user("admin", "boss"), _Session(get_result=target))

    assert _reset(client, target.id).status_code == 403
