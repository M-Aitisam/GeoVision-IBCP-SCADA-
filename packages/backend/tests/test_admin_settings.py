# packages/backend/tests/test_admin_settings.py
"""Role → page visibility.

The policy this configures is applied by the sidebar and the client-side route
guard, so these tests cover the half that actually decides: who may read the
matrix, who may write it, what an empty table means, and that the page holding
the controls cannot be configured away.

A local FakeSession rather than the one in test_api_auth.py: that one answers
only "from users" queries, and every assertion here depends on reading back
the role_page_permissions rows a save wrote.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints.admin_settings import (
    EDITABLE_ROLES,
    PAGE_KEYS,
    default_allowed,
    default_matrix,
)
from app.core.security import create_access_token
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import RolePagePermission, User
from app.main import app


class FakeScalars:
    def __init__(self, rows: list[Any]) -> None:
        self._rows = rows

    def all(self) -> list[Any]:
        return self._rows


class FakeResult:
    def __init__(self, rows: Optional[list[Any]] = None) -> None:
        self._rows = rows or []

    def scalars(self) -> FakeScalars:
        return FakeScalars(self._rows)


class FakeSession:
    """Just enough session to hold users and permission rows."""

    def __init__(self) -> None:
        self.users: list[User] = []
        self.permissions: list[RolePagePermission] = []
        self.written: list[Any] = []
        self._pending: list[Any] = []

    async def scalar(self, stmt) -> Optional[User]:
        text = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for user in self.users:
            if "username" in text and f"= '{user.username}'" in text:
                return user
        return None

    async def execute(self, stmt):
        compiled = str(stmt).lower()
        if "role_page_permissions" not in compiled:
            return FakeResult([])
        if compiled.startswith("delete"):
            self.permissions.clear()
            return FakeResult([])
        return FakeResult(list(self.permissions))

    def add(self, obj) -> None:
        self._pending.append(obj)

    async def commit(self) -> None:
        for obj in self._pending:
            if isinstance(obj, RolePagePermission):
                self.permissions.append(obj)
            else:
                self.written.append(obj)
        self._pending.clear()

    async def rollback(self) -> None:
        self._pending.clear()


@pytest.fixture
def session() -> FakeSession:
    return FakeSession()


@pytest.fixture
def client(session: FakeSession):
    async def _get_db():
        yield session

    app.dependency_overrides[get_db] = _get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def _signed_in(session: FakeSession, role: str) -> dict:
    user = User(
        id=str(uuid.uuid4()),
        username=f"{role}_account",
        email=f"{role}@example.com",
        full_name=role.title(),
        hashed_password="x",
        role=role,
        is_active=True,
        created_at=datetime.now(timezone.utc),
        must_change_password=False,
    )
    session.users.append(user)
    token = create_access_token(data={"sub": user.username, "role": role})
    return {"Authorization": f"Bearer {token}"}


def _audits(session: FakeSession) -> list[AuditLog]:
    return [w for w in session.written if isinstance(w, AuditLog)]


# ---------------------------------------------------------------------------
# The catalogue
# ---------------------------------------------------------------------------


def test_the_catalogue_is_the_agreed_keys():
    officer = [p for p in PAGE_KEYS if p.key.startswith("officer.")]
    assert len(PAGE_KEYS) == 31 and len(officer) == 10
    assert len({p.key for p in PAGE_KEYS}) == 31


def test_officer_pages_are_for_field_officers_and_nothing_else_is():
    matrix = default_matrix()
    assert {k for k, on in matrix["field_officer"].items() if on} == {
        p.key for p in PAGE_KEYS if p.key.startswith("officer.")
    }
    assert not any(on for k, on in matrix["admin"].items() if k.startswith("officer."))


def test_a_page_cannot_be_given_to_a_role_it_does_not_exist_for(client, session):
    headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["field_officer"]["admin.users"] = True
    response = client.put("/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": matrix})
    assert response.status_code == 400 and "admin.users" in response.json()["detail"]
    assert session.permissions == []


def test_a_field_officer_reads_their_own_pages(client, session):
    session.permissions.append(RolePagePermission(role="field_officer", page_key="officer.flood", allowed=False))
    pages = client.get("/api/v1/admin/settings/my-pages", headers=_signed_in(session, "field_officer")).json()["pages"]
    assert "officer.reports" in pages and "officer.flood" not in pages and "dashboard" not in pages


def test_the_four_anchor_entries_are_sidebar_only():
    """They open a view inside /geovision, so there is no route to guard.

    Splitting /geovision into four routes to make each anchor guardable would
    rebuild a working page for the sake of a visibility toggle.
    """
    sidebar_only = {p.key for p in PAGE_KEYS if p.kind == "sidebar"}
    assert sidebar_only == {
        "nav.district_map",
        "nav.satellite",
        "nav.pipeline",
        "nav.status",
    }
    assert len([p for p in PAGE_KEYS if p.kind == "route"]) == 27


def test_the_six_ml_pages_share_one_key():
    """One feature, one backend gate, one toggle.

    Six keys would offer 64 combinations, almost all incoherent — permitting
    Evaluation while hiding Training is not a policy anyone wants.
    """
    ml = [p for p in PAGE_KEYS if p.key.startswith("admin.model_performance")]
    assert [p.key for p in ml] == ["admin.model_performance"]


def test_admin_settings_is_not_representable_as_hidden():
    """The page that edits this policy is outside it.

    If it had a key, one save could hide the only route back.
    """
    assert "admin.settings" not in {p.key for p in PAGE_KEYS}


def test_defaults_follow_the_role_ladder():
    """An admin reaches an operator page, as require_operator already allows."""
    users_page = next(p for p in PAGE_KEYS if p.key == "admin.users")
    assert default_allowed("admin", users_page) is True
    assert default_allowed("operator", users_page) is False

    pipeline = next(p for p in PAGE_KEYS if p.key == "nav.pipeline")
    assert default_allowed("admin", pipeline) is True
    assert default_allowed("operator", pipeline) is True
    assert default_allowed("viewer", pipeline) is False


# ---------------------------------------------------------------------------
# Who may read and write it
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("role", ["admin", "operator", "user", "viewer"])
def test_only_a_super_admin_may_read_the_matrix(client, session, role):
    headers = _signed_in(session, role)
    assert client.get("/api/v1/admin/settings/role-pages", headers=headers).status_code == 403


@pytest.mark.parametrize("role", ["admin", "operator"])
def test_only_a_super_admin_may_write_the_matrix(client, session, role):
    headers = _signed_in(session, role)
    response = client.put(
        "/api/v1/admin/settings/role-pages",
        headers=headers,
        json={"permissions": default_matrix()},
    )
    assert response.status_code == 403
    assert session.permissions == []


def test_a_super_admin_reads_the_matrix_and_the_defaults(client, session):
    headers = _signed_in(session, "super_admin")

    response = client.get("/api/v1/admin/settings/role-pages", headers=headers)

    assert response.status_code == 200
    body = response.json()
    assert len(body["pages"]) == len(PAGE_KEYS)
    assert body["roles"] == list(EDITABLE_ROLES)
    # An empty table means "every role keeps the access it has today".
    assert body["permissions"] == body["defaults"]


def test_super_admin_is_not_offered_as_a_configurable_column(client, session):
    headers = _signed_in(session, "super_admin")

    body = client.get("/api/v1/admin/settings/role-pages", headers=headers).json()

    assert "super_admin" not in body["roles"]
    assert "super_admin" not in body["permissions"]


# ---------------------------------------------------------------------------
# Hiding a page
# ---------------------------------------------------------------------------


def test_a_super_admin_can_hide_a_page_from_an_operator(client, session):
    super_headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["operator"]["flood"] = False

    saved = client.put(
        "/api/v1/admin/settings/role-pages",
        headers=super_headers,
        json={"permissions": matrix},
    )

    assert saved.status_code == 200
    assert saved.json()["permissions"]["operator"]["flood"] is False

    # And the operator's own view of what it may see agrees.
    operator_headers = _signed_in(session, "operator")
    pages = client.get("/api/v1/admin/settings/my-pages", headers=operator_headers).json()
    assert "flood" not in pages["pages"]
    # Nothing else moved.
    assert "soil" in pages["pages"]


def test_a_super_admin_still_reaches_a_page_hidden_from_everyone(client, session):
    """super_admin is not configurable, and must not be collaterally hidden."""
    super_headers = _signed_in(session, "super_admin")
    matrix = {role: {p.key: False for p in PAGE_KEYS} for role in EDITABLE_ROLES}

    client.put(
        "/api/v1/admin/settings/role-pages",
        headers=super_headers,
        json={"permissions": matrix},
    )

    pages = client.get("/api/v1/admin/settings/my-pages", headers=super_headers).json()
    assert pages["role"] == "super_admin"
    assert set(pages["pages"]) == {p.key for p in PAGE_KEYS}


def test_only_the_cells_that_differ_from_the_default_are_stored(client, session):
    """The table holds exceptions, not a frozen copy of today's defaults.

    A page added in a later release then inherits its default instead of
    arriving with no row and being invisible to every role.
    """
    headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["operator"]["flood"] = False

    client.put(
        "/api/v1/admin/settings/role-pages",
        headers=headers,
        json={"permissions": matrix},
    )

    assert [(r.role, r.page_key, r.allowed) for r in session.permissions] == [
        ("operator", "flood", False)
    ]


def test_resetting_to_defaults_clears_every_row(client, session):
    headers = _signed_in(session, "super_admin")
    hidden = default_matrix()
    hidden["viewer"]["dashboard"] = False
    hidden["operator"]["flood"] = False
    client.put(
        "/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": hidden}
    )
    assert len(session.permissions) == 2

    response = client.put(
        "/api/v1/admin/settings/role-pages",
        headers=headers,
        json={"permissions": default_matrix()},
    )

    assert response.status_code == 200
    assert session.permissions == []
    assert response.json()["permissions"] == default_matrix()


# ---------------------------------------------------------------------------
# Rejections
# ---------------------------------------------------------------------------


def test_a_super_admin_column_is_refused(client, session):
    """Not merely ignored: a client that thinks it configured super_admin has
    to be told it did not."""
    headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["super_admin"] = {p.key: False for p in PAGE_KEYS}

    response = client.put(
        "/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": matrix}
    )

    assert response.status_code == 400
    assert "super_admin" in response.json()["detail"]
    assert session.permissions == []


def test_an_unknown_page_key_is_refused(client, session):
    headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["operator"]["admin.settings"] = False

    response = client.put(
        "/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": matrix}
    )

    assert response.status_code == 400
    assert "admin.settings" in response.json()["detail"]
    assert session.permissions == []


def test_a_partial_matrix_is_refused_rather_than_merged(client, session):
    """A save against a stale matrix must not quietly reinstate old cells."""
    headers = _signed_in(session, "super_admin")

    response = client.put(
        "/api/v1/admin/settings/role-pages",
        headers=headers,
        json={"permissions": {"operator": {"flood": False}}},
    )

    assert response.status_code == 400
    assert session.permissions == []


# ---------------------------------------------------------------------------
# Audit
# ---------------------------------------------------------------------------


def test_a_save_is_audited_with_the_diff(client, session):
    headers = _signed_in(session, "super_admin")
    matrix = default_matrix()
    matrix["operator"]["flood"] = False

    client.put(
        "/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": matrix}
    )

    (audit,) = _audits(session)
    assert audit.action == "settings.role_pages_updated"
    assert audit.actor == "super_admin_account"
    assert audit.actor_role == "super_admin"
    assert audit.entity_type == "role_page_permissions"
    # The diff, not all 76 cells: an entry that restates the whole matrix on
    # every save buries what changed.
    assert audit.detail["changes"] == [
        {"role": "operator", "page_key": "flood", "allowed": False}
    ]
    assert audit.detail["change_count"] == 1
    assert audit.detail["reset_to_defaults"] is False


def test_a_reset_is_audited_as_a_reset(client, session):
    headers = _signed_in(session, "super_admin")
    hidden = default_matrix()
    hidden["operator"]["flood"] = False
    client.put(
        "/api/v1/admin/settings/role-pages", headers=headers, json={"permissions": hidden}
    )

    client.put(
        "/api/v1/admin/settings/role-pages",
        headers=headers,
        json={"permissions": default_matrix()},
    )

    reset = _audits(session)[-1]
    assert reset.detail["reset_to_defaults"] is True
    assert reset.detail["changes"] == [
        {"role": "operator", "page_key": "flood", "allowed": True}
    ]
