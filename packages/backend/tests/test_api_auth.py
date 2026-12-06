# packages/backend/tests/test_api_auth.py
"""API-level tests for authentication and authorization.

The database is replaced with an in-memory fake via dependency_overrides, so
these run without Postgres. They cover the security fixes specifically:
privilege escalation on signup, unauthenticated access to control endpoints,
and role gating.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.deps import get_current_user
from app.core.security import (
    create_access_token,
    get_password_hash,
    verify_password,
)
from app.db.database import get_db
from app.db.models import RefreshToken, User
from app.main import app


# --------------------------------------------------------------------------
# Minimal async-session fake: just enough of the SQLAlchemy surface the auth
# router touches. Keeps these tests free of a live database.
# --------------------------------------------------------------------------


class FakeScalars:
    def __init__(self, rows: list[Any]):
        self._rows = rows

    def all(self) -> list[Any]:
        return self._rows


class FakeResult:
    def __init__(self, value: Any, rows: Optional[list[Any]] = None):
        self._value = value
        self._rows = rows or []

    def scalars(self) -> FakeScalars:
        return FakeScalars(self._rows)


class FakeSession:
    def __init__(self) -> None:
        self.users: list[User] = []
        self.oauth_states: dict[str, Any] = {}
        self.exchange_codes: dict[str, Any] = {}
        self._pending: list[Any] = []
        # Every non-User object committed (audit rows, login events), so tests
        # can assert on what would have been written.
        self.written: list[Any] = []

    # -- query paths used by the auth router --

    async def scalar(self, stmt) -> Optional[User]:
        # Inspect the compiled WHERE clause to decide which column is filtered.
        text = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for user in self.users:
            if f"= '{user.username}'" in text and "username" in text:
                return user
            if f"= '{user.email}'" in text and "email" in text:
                return user
            if user.google_id and f"= '{user.google_id}'" in text:
                return user
        return None

    async def get(self, model, key):
        if model is User:
            return next((u for u in self.users if u.id == key), None)
        if model is RefreshToken:
            return next(
                (
                    w for w in self.written
                    if isinstance(w, RefreshToken) and w.token_hash == key
                ),
                None,
            )
        return None

    async def execute(self, stmt):
        rows: list[Any] = []
        compiled = str(stmt).lower()
        if "from users" in compiled:
            rows = list(self.users)
            # The fake cannot evaluate a WHERE clause, so the one filter the
            # list endpoint relies on is applied here by inspecting the SQL.
            if "deleted_at is null" in compiled:
                rows = [u for u in rows if u.deleted_at is None]
        return FakeResult(None, rows)

    def add(self, obj) -> None:
        self._pending.append(obj)

    async def commit(self) -> None:
        for obj in self._pending:
            if isinstance(obj, User):
                if obj.id is None:
                    obj.id = str(uuid.uuid4())
                if obj.role is None:
                    obj.role = "user"
                if obj.is_active is None:
                    obj.is_active = True
                if obj.created_at is None:
                    obj.created_at = datetime.now(timezone.utc)
                if obj not in self.users:
                    self.users.append(obj)
            else:
                self.written.append(obj)
        self._pending.clear()

    async def rollback(self) -> None:
        self._pending.clear()

    async def refresh(self, obj) -> None:
        return None

    async def delete(self, obj) -> None:
        if isinstance(obj, User) and obj in self.users:
            self.users.remove(obj)
        elif obj in self.written:
            self.written.remove(obj)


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


def make_user(username="alice", role="user", active=True) -> User:
    user = User(
        id=str(uuid.uuid4()),
        username=username,
        email=f"{username}@example.com",
        full_name=username.title(),
        hashed_password=None,
        role=role,
        team=None,
        is_active=active,
        created_at=datetime.now(timezone.utc),
    )
    return user


def authenticate_as(user: User) -> None:
    """Bypass token parsing and pin the current user for a test."""
    app.dependency_overrides[get_current_user] = lambda: user


# --------------------------------------------------------------------------
# Privilege escalation
# --------------------------------------------------------------------------


@pytest.fixture
def open_signup(monkeypatch):
    """Reopen public self-signup for the tests that exercise its behaviour.

    It is closed by default now (see ALLOW_SELF_REGISTRATION), but the
    privilege-escalation guarantee below still has to hold wherever it is open —
    reopening it is the only way to keep testing that.
    """
    monkeypatch.setattr(settings, "ALLOW_SELF_REGISTRATION", True)


@pytest.fixture
def captcha_ok(monkeypatch):
    """Stand in for a correctly answered CAPTCHA challenge.

    Replaces only the challenge lookup: the endpoint still has to pass the id
    and answer along, so a request that sends none still fails. Records each
    call so tests can assert the check actually ran.
    """
    from app.core import captcha

    calls: list[dict] = []

    async def _verify(db, captcha_id, answer):
        calls.append({"captcha_id": captcha_id, "answer": answer})
        if not captcha_id or not answer:
            raise captcha._refuse("Please enter the security code shown in the image.")

    monkeypatch.setattr(captcha, "verify_captcha", _verify)
    return calls


@pytest.fixture
def no_email(monkeypatch):
    """Record welcome emails instead of sending them."""
    from app.api.v1.endpoints import auth as auth_module
    from app.services.notifications.channels import DeliveryResult

    sent: list[dict] = []

    async def _send(**kwargs):
        sent.append(kwargs)
        return DeliveryResult(status="skipped", error="SENDGRID_API_KEY is not configured")

    monkeypatch.setattr(auth_module, "send_email", _send)
    return sent


def test_registration_is_closed_by_default(client, session, monkeypatch):
    """Self-signup must not be a way around administrator provisioning.

    Google sign-in is restricted to accounts an administrator created; leaving
    this endpoint open would let anyone create their own active account with a
    password instead, which is the same door by another route.

    Asserts the shipped default directly, not the ambient environment: a
    developer .env that opens signup must not make this test fail.
    """
    from app.core.config import Settings

    assert Settings.model_fields["ALLOW_SELF_REGISTRATION"].default is False
    monkeypatch.setattr(settings, "ALLOW_SELF_REGISTRATION", False)
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "selfserve1",
            "email": "selfserve@example.com",
            "password": "Correct Horse Battery 9",
        },
    )
    assert response.status_code == 403
    assert "administrator" in response.json()["detail"].lower()
    # Nothing was written.
    assert session.users == []


def test_registration_refuses_a_supplied_admin_role(
    client, session, open_signup, captcha_ok, no_email
):
    """The original bug: POST role="admin" minted an administrator."""
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "attacker",
            "email": "attacker@example.com",
            "password": "Correct Horse Battery 9",
            "role": "admin",
            "team": "flood",
            "captcha_id": "c1", "captcha_answer": "solved",
        },
    )
    # Unknown fields are refused outright, not silently dropped, so the
    # attempt is visible and nothing is created.
    assert response.status_code == 422
    assert session.users == []


def test_registration_rejects_short_password(client):
    response = client.post(
        "/api/v1/auth/register",
        json={"username": "bob", "email": "bob@example.com", "password": "short"},
    )
    assert response.status_code == 422


def test_registration_rejects_password_over_bcrypt_byte_limit(client):
    # 30 four-byte emoji = 120 bytes, but only 30 characters.
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "emoji",
            "email": "emoji@example.com",
            # Prefixed so it satisfies the complexity rule and the 422 can
            # only be the byte ceiling under test.
            "password": "Aa1" + "🔥" * 30,
        },
    )
    assert response.status_code == 422


def test_registration_rejects_invalid_username_characters(client):
    response = client.post(
        "/api/v1/auth/register",
        json={
            "username": "bad name!",
            "email": "x@example.com",
            "password": "A-Good-Password1",
        },
    )
    assert response.status_code == 422


# --------------------------------------------------------------------------
# Endpoints must require authentication
# --------------------------------------------------------------------------

PROTECTED_GETS = [
    "/api/v1/flood/status",
    "/api/v1/flood/gates",
    "/api/v1/soil/salinity",
    "/api/v1/soil/degradation",
    "/api/v1/geovision/vegetation",
    "/api/v1/geovision/rainfall",
    "/api/v1/geovision/temperature",
    "/api/v1/geovision/coverage",
    "/api/v1/geovision/drought",
    "/api/v1/geovision/predict",
    "/api/v1/auth/me",
]


@pytest.mark.parametrize("path", PROTECTED_GETS)
def test_read_endpoints_reject_anonymous_access(client, path):
    assert client.get(path).status_code == 401


CONTROL_POSTS = [
    "/api/v1/flood/gates/1/control?action=open",
    "/api/v1/soil/pumps/1/control?action=start",
]


@pytest.mark.parametrize("path", CONTROL_POSTS)
def test_control_endpoints_reject_anonymous_access(client, path):
    """Barrage gates and drainage pumps were previously wide open."""
    assert client.post(path).status_code == 401


@pytest.mark.parametrize("path", CONTROL_POSTS)
def test_control_endpoints_reject_a_plain_user(client, path):
    authenticate_as(make_user(role="user"))
    assert client.post(path).status_code == 403


@pytest.mark.parametrize("path", CONTROL_POSTS)
def test_control_endpoints_accept_an_operator(client, path):
    authenticate_as(make_user(role="operator"))
    response = client.post(path)
    assert response.status_code == 200
    body = response.json()
    # The stub must not claim it reached hardware.
    assert body["dispatched"] is False


def test_gate_control_rejects_an_unknown_action(client):
    authenticate_as(make_user(role="operator"))
    response = client.post("/api/v1/flood/gates/1/control?action=detonate")
    assert response.status_code == 422


def test_gate_control_rejects_a_non_positive_gate_id(client):
    authenticate_as(make_user(role="operator"))
    assert client.post("/api/v1/flood/gates/0/control?action=open").status_code == 422


def test_role_assignment_requires_admin(client):
    authenticate_as(make_user(role="operator"))
    response = client.put(
        "/api/v1/auth/users/some-id/role", json={"role": "admin"}
    )
    assert response.status_code == 403


def test_role_assignment_rejects_an_unknown_role(client, session):
    admin = make_user(username="root", role="admin")
    target = make_user(username="target")
    session.users.extend([admin, target])
    authenticate_as(admin)
    response = client.put(
        f"/api/v1/auth/users/{target.id}/role", json={"role": "superuser"}
    )
    assert response.status_code == 422


def test_admin_can_assign_a_role(client, session):
    admin = make_user(username="root", role="admin")
    target = make_user(username="target")
    session.users.extend([admin, target])
    authenticate_as(admin)
    response = client.put(
        f"/api/v1/auth/users/{target.id}/role",
        json={"role": "operator", "team": "flood"},
    )
    assert response.status_code == 200
    assert response.json()["role"] == "operator"
    assert target.role == "operator"


# --------------------------------------------------------------------------
# Unauthenticated surface that should stay open
# --------------------------------------------------------------------------


def test_health_and_root_stay_public(client):
    assert client.get("/health").status_code == 200
    assert client.get("/").status_code == 200


def test_debug_config_endpoint_is_gone(client):
    """It leaked the deployed OAuth topology to anyone who asked."""
    assert client.get("/api/v1/auth/google/debug-config").status_code == 404


def test_google_login_reports_unconfigured_rather_than_500(client, monkeypatch):
    """Missing OAuth config must be a clean 503, not a 500.

    The settings are patched explicitly rather than relying on the ambient
    environment: a developer with a real .env would otherwise see this test
    behave differently from CI.
    """
    from app.core.config import settings as core_settings

    monkeypatch.setattr(core_settings, "GOOGLE_CLIENT_ID", None)
    monkeypatch.setattr(core_settings, "GOOGLE_CLIENT_SECRET", None)
    response = client.get("/api/v1/auth/google", follow_redirects=False)
    assert response.status_code == 503


def test_google_login_redirects_when_configured(client, monkeypatch, captcha_ok):
    """With credentials present the endpoint redirects to Google's consent screen."""
    from app.core.config import settings as core_settings

    monkeypatch.setattr(core_settings, "GOOGLE_CLIENT_ID", "test-client-id")
    monkeypatch.setattr(core_settings, "GOOGLE_CLIENT_SECRET", "test-client-secret")
    response = client.get(
        "/api/v1/auth/google?captcha_id=c1&captcha_answer=solved", follow_redirects=False
    )
    assert response.status_code == 307
    assert response.headers["location"].startswith(
        "https://accounts.google.com/o/oauth2/v2/auth"
    )
    # A CSRF state must always be present on the outbound URL.
    assert "state=" in response.headers["location"]


# --------------------------------------------------------------------------
# CAPTCHA on every sign-in / sign-up path, for every role
# --------------------------------------------------------------------------

from app.core.security import get_password_hash  # noqa: E402
from app.db.models import LoginEvent  # noqa: E402
from app.databases.timestampdb.intelligence import AuditLog  # noqa: E402

ALL_ROLES = ["admin", "operator", "user", "viewer"]
PASSWORD = "Correct Horse Battery 9"


def _password_user(session: FakeSession, role: str, active: bool = True) -> User:
    user = make_user(username=f"u_{role}", role=role, active=active)
    user.hashed_password = get_password_hash(PASSWORD)
    session.users.append(user)
    return user


def _login(client, username: str, password: str = PASSWORD, captcha_token=None):
    form = {"username": username, "password": password}
    if captcha_token is not None:
        form["captcha_id"] = "c1"
        form["captcha_answer"] = captcha_token
    return client.post("/api/v1/auth/token", data=form)


@pytest.mark.parametrize("role", ALL_ROLES)
def test_login_without_captcha_is_refused_for_every_role(client, session, captcha_ok, role):
    """No role is exempt: the role is only known after the CAPTCHA has passed."""
    _password_user(session, role)
    response = _login(client, f"u_{role}")
    assert response.status_code == 400
    assert "security code" in response.json()["detail"].lower()
    assert "access_token" not in response.json()
    # Refused before credentials were checked, so nothing was logged or stamped.
    assert session.written == []


@pytest.mark.parametrize("role", ALL_ROLES)
def test_login_with_captcha_succeeds_for_every_role(client, session, captcha_ok, role):
    user = _password_user(session, role)
    response = _login(client, f"u_{role}", captcha_token="solved")
    assert response.status_code == 200
    body = response.json()
    assert body["user"]["role"] == role
    assert body["access_token"]
    assert captcha_ok[-1] == {"captcha_id": "c1", "answer": "solved"}
    events = [w for w in session.written if isinstance(w, LoginEvent)]
    assert len(events) == 1
    event = events[0]
    assert (event.user_id, event.role, event.method, event.status) == (
        user.id, role, "password", "success",
    )
    assert user.last_login_at is not None


def test_unknown_or_used_captcha_is_refused(client, session):
    """The real verifier: a challenge id with no live row cannot pass, even
    with the right password and an admin account."""
    _password_user(session, "admin")
    response = _login(client, "u_admin", captcha_token="ANYTHING")
    assert response.status_code == 400
    assert "access_token" not in response.json()
    assert session.written == []


def test_google_login_without_captcha_is_refused(client, monkeypatch, captcha_ok):
    """Refused before an OAuth state is minted; sent back with a readable error
    rather than to Google."""
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "test-client-id")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "test-client-secret")
    response = client.get("/api/v1/auth/google", follow_redirects=False)
    assert response.status_code == 307
    location = response.headers["location"]
    assert "accounts.google.com" not in location
    assert location.endswith("/auth/callback/?error=captcha_failed")


def test_registration_without_captcha_is_refused(client, session, open_signup, captcha_ok):
    response = client.post(
        "/api/v1/auth/register",
        json={"username": "newbie1", "email": "newbie@example.com", "password": PASSWORD},
    )
    assert response.status_code == 400
    assert session.users == []


def test_admin_create_user_does_not_need_a_captcha(client, session, monkeypatch):
    """The admin provisioning path is already behind an admin token."""
    admin = make_user(username="root", role="admin")
    session.users.append(admin)
    authenticate_as(admin)
    response = client.post(
        "/api/v1/auth/users",
        json={"username": "colleague1", "email": "colleague@example.com", "role": "operator"},
    )
    assert response.status_code == 201


# --------------------------------------------------------------------------
# Activity recording
# --------------------------------------------------------------------------


def test_failed_login_for_unknown_username_stores_no_identifier(client, session, captcha_ok):
    """A password typed into the username box must never be persisted."""
    response = _login(client, "MySecretPassw0rd!", captcha_token="solved")
    assert response.status_code == 401
    events = [w for w in session.written if isinstance(w, LoginEvent)]
    assert len(events) == 1
    assert events[0].status == "invalid_credentials"
    assert events[0].user_id is None
    assert events[0].username is None
    assert events[0].email is None


def test_wrong_password_is_recorded_against_the_account(client, session, captcha_ok):
    user = _password_user(session, "operator")
    response = _login(client, "u_operator", password="wrong-password", captcha_token="solved")
    assert response.status_code == 401
    (event,) = [w for w in session.written if isinstance(w, LoginEvent)]
    assert (event.user_id, event.status) == (user.id, "invalid_credentials")
    assert user.last_login_at is None


def test_disabled_account_is_recorded(client, session, captcha_ok):
    _password_user(session, "user", active=False)
    response = _login(client, "u_user", captcha_token="solved")
    assert response.status_code == 403
    (event,) = [w for w in session.written if isinstance(w, LoginEvent)]
    assert event.status == "account_disabled"


def test_login_records_edge_geo_headers(client, session, captcha_ok):
    _password_user(session, "viewer")
    client.post(
        "/api/v1/auth/token",
        data={"username": "u_viewer", "password": PASSWORD, "captcha_id": "c1", "captcha_answer": "solved"},
        headers={
            "x-forwarded-for": "203.0.113.7, 10.0.0.1",
            "x-vercel-ip-country": "PK",
            "x-vercel-ip-city": "Lahore",
            "user-agent": "pytest",
        },
    )
    (event,) = [w for w in session.written if isinstance(w, LoginEvent)]
    assert (event.ip_address, event.country, event.city, event.user_agent) == (
        "203.0.113.7", "PK", "Lahore", "pytest",
    )


def test_no_activity_row_contains_the_password(client, session, captcha_ok, open_signup, no_email):
    _password_user(session, "admin")
    _login(client, "u_admin", captcha_token="solved")
    _login(client, "u_admin", password="wrong-password-xyz", captcha_token="solved")
    client.post(
        "/api/v1/auth/register",
        json={"username": "fresh1", "email": "fresh@example.com",
              "password": "A-Unique-Pass-123", "captcha_id": "c1", "captcha_answer": "solved"},
    )
    dumped = repr([vars(w) for w in session.written])
    for secret in (PASSWORD, "wrong-password-xyz", "A-Unique-Pass-123"):
        assert secret not in dumped
    fresh = next(u for u in session.users if u.username == "fresh1")
    assert fresh.hashed_password.startswith("$2")
    assert "A-Unique-Pass-123" not in fresh.hashed_password


# --------------------------------------------------------------------------
# Registration: session, welcome email, audit trail
# --------------------------------------------------------------------------


def test_registration_signs_in_sends_email_and_audits(
    client, session, open_signup, captcha_ok, no_email
):
    response = client.post(
        "/api/v1/auth/register",
        json={"username": "newbie1", "email": "newbie@example.com",
              "full_name": "New Bie", "password": PASSWORD, "captcha_id": "c1", "captcha_answer": "solved"},
    )
    assert response.status_code == 201
    body = response.json()
    assert body["access_token"]
    assert body["user"]["role"] == "user"
    assert body["welcome_email"] == "skipped"
    assert captcha_ok[-1] == {"captcha_id": "c1", "answer": "solved"}

    # The email went to the registered address and carries no credential.
    (mail,) = no_email
    assert mail["to_email"] == "newbie@example.com"
    assert PASSWORD not in mail["text_body"] and PASSWORD not in mail["html_body"]
    assert "newbie" in mail["text_body"]

    (audit,) = [w for w in session.written if isinstance(w, AuditLog)]
    assert audit.action == "user.registered"
    assert audit.detail["welcome_email"]["status"] == "skipped"
    (event,) = [w for w in session.written if isinstance(w, LoginEvent)]
    assert (event.method, event.status) == ("register", "success")

# --------------------------------------------------------------------------
# must_change_password: the gate that holds an account to three routes
# --------------------------------------------------------------------------
#
# Enforced in get_current_user rather than per-router, because a temporary
# password that only gates the endpoints someone remembered to decorate is not
# a gate. These tests therefore check a route from a completely different
# router as well as the auth ones.

RESET_PASSWORD = "Reset-Temp-Password1"


def _pending_user(session: FakeSession, role: str = "admin") -> tuple[User, dict]:
    """An account holding a temporary password, plus its auth header."""
    user = make_user(username="pending", role=role)
    user.hashed_password = get_password_hash(RESET_PASSWORD)
    user.must_change_password = True
    session.users.append(user)
    token = create_access_token(data={"sub": user.username, "role": user.role})
    return user, {"Authorization": f"Bearer {token}"}


def test_me_stays_reachable_so_the_dashboard_can_load(client, session):
    """Without this the UI cannot even fetch the session to show the form."""
    _, headers = _pending_user(session)

    response = client.get("/api/v1/auth/me", headers=headers)

    assert response.status_code == 200
    assert response.json()["username"] == "pending"


def test_me_reports_the_gate_so_the_dashboard_can_redirect(client, session):
    """The flag is in the projection, not behind a second endpoint.

    /auth/me is one of the three routes a gated account may reach, so it is the
    dashboard's only chance to learn why every other route is answering 403.
    Without the flag here the UI cannot tell a reset password apart from a
    broken deployment, and the person is stuck on an error page.
    """
    _, headers = _pending_user(session)

    response = client.get("/api/v1/auth/me", headers=headers)

    assert response.status_code == 200
    assert response.json()["must_change_password"] is True


def test_me_reports_the_gate_lifted_once_the_password_is_changed(client, session):
    user, headers = _pending_user(session)

    changed = client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": "A-New-Password1"},
    )
    assert changed.status_code == 200

    response = client.get("/api/v1/auth/me", headers=headers)

    assert response.status_code == 200
    assert response.json()["must_change_password"] is False
    assert user.must_change_password is False


def test_change_password_is_reachable(client, session):
    user, headers = _pending_user(session)

    response = client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": "A-New-Password1"},
    )

    assert response.status_code == 200
    assert user.must_change_password is False
    assert verify_password("A-New-Password1", user.hashed_password)


def test_logout_is_reachable(client, session):
    _, headers = _pending_user(session)
    assert client.post("/api/v1/auth/logout", headers=headers).status_code == 200


def test_every_other_auth_route_is_blocked(client, session):
    _, headers = _pending_user(session, role="super_admin")

    response = client.get("/api/v1/auth/users", headers=headers)

    assert response.status_code == 403
    assert "reset by an administrator" in response.json()["detail"]


def test_routers_outside_auth_are_blocked_too(client, session):
    """The gate is central, so it covers routers it was never wired into."""
    _, headers = _pending_user(session, role="admin")

    assert client.get("/api/v1/flood/status", headers=headers).status_code == 403


def test_the_gate_lifts_once_the_password_is_changed(client, session):
    user, headers = _pending_user(session, role="super_admin")
    assert client.get("/api/v1/auth/users", headers=headers).status_code == 403

    client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": "A-New-Password1"},
    )

    # Same token, same session — only the flag moved.
    assert user.must_change_password is False
    assert client.get("/api/v1/auth/users", headers=headers).status_code != 403


def test_an_unaffected_account_is_not_gated(client, session):
    user = make_user(username="normal", role="super_admin")
    user.hashed_password = get_password_hash("Some-Password1")
    session.users.append(user)
    token = create_access_token(data={"sub": user.username, "role": user.role})

    response = client.get(
        "/api/v1/auth/users", headers={"Authorization": f"Bearer {token}"}
    )

    assert response.status_code != 403


# --- change-password itself -------------------------------------------------


def test_the_current_password_is_required(client, session):
    """The temporary value is what proves this is the person it was given to."""
    user, headers = _pending_user(session)

    response = client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": "not-the-temporary-one", "new_password": "A-New-Password1"},
    )

    assert response.status_code == 400
    assert "Current password is incorrect" in response.json()["detail"]
    assert user.must_change_password is True


def test_the_new_password_must_actually_differ(client, session):
    user, headers = _pending_user(session)

    response = client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": RESET_PASSWORD},
    )

    assert response.status_code == 400
    assert user.must_change_password is True


def test_the_new_password_must_meet_the_complexity_rule(client, session):
    _, headers = _pending_user(session)

    response = client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": "alllowercase"},
    )

    assert response.status_code == 422


def test_the_change_is_audited_without_the_password(client, session):
    _, headers = _pending_user(session)

    client.post(
        "/api/v1/auth/change-password",
        headers=headers,
        json={"current_password": RESET_PASSWORD, "new_password": "A-New-Password1"},
    )

    entry = next(o for o in session.written if getattr(o, "action", "") == "user.password_changed")
    assert "A-New-Password1" not in str(entry.detail)
    assert entry.detail["self_service"] is True


# --- a deleted account is never a way in ------------------------------------


def test_a_deleted_account_cannot_sign_in(client, session, captcha_ok):
    user = make_user(username="gone", role="user")
    user.hashed_password = get_password_hash("Some-Password1")
    user.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    # is_active deliberately left True: this asserts the deleted check stands
    # on its own, not that it happens to be covered by the disabled check.
    user.is_active = True
    session.users.append(user)

    response = client.post(
        "/api/v1/auth/token",
        data={
            "username": "gone",
            "password": "Some-Password1",
            "captcha_id": "c1",
            "captcha_answer": "solved",
        },
    )

    assert response.status_code == 403
    assert "no longer exists" in response.json()["detail"]


def test_a_refused_deleted_sign_in_is_recorded(client, session, captcha_ok):
    user = make_user(username="gone", role="user")
    user.hashed_password = get_password_hash("Some-Password1")
    user.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    session.users.append(user)

    client.post(
        "/api/v1/auth/token",
        data={
            "username": "gone",
            "password": "Some-Password1",
            "captcha_id": "c1",
            "captcha_answer": "solved",
        },
    )

    statuses = [getattr(o, "status", None) for o in session.written]
    assert "account_deleted" in statuses


# --- the deleted accounts view ----------------------------------------------


def _admin_headers(session: FakeSession) -> dict:
    boss = make_user(username="boss", role="super_admin")
    boss.hashed_password = get_password_hash("Some-Password1")
    session.users.append(boss)
    token = create_access_token(data={"sub": boss.username, "role": boss.role})
    return {"Authorization": f"Bearer {token}"}


def _seed_deleted(session: FakeSession) -> User:
    gone = make_user(username="gone", role="user", active=False)
    gone.deleted_at = datetime(2026, 6, 1, tzinfo=timezone.utc)
    session.users.append(gone)
    return gone


def test_the_user_list_hides_deleted_accounts(client, session):
    headers = _admin_headers(session)
    _seed_deleted(session)

    body = client.get("/api/v1/auth/users", headers=headers).json()

    assert [u["username"] for u in body["users"]] == ["boss"]


def test_include_deleted_brings_them_back_for_the_restore_view(client, session):
    headers = _admin_headers(session)
    _seed_deleted(session)

    body = client.get(
        "/api/v1/auth/users?include_deleted=true", headers=headers
    ).json()

    names = [u["username"] for u in body["users"]]
    assert "gone" in names
    deleted = next(u for u in body["users"] if u["username"] == "gone")
    # The view needs the timestamp to say when, and the flag to decide whether
    # to offer Restore rather than Disable.
    assert deleted["deleted_at"] is not None
    assert deleted["is_active"] is False


# --------------------------------------------------------------------------
# Refresh tokens: an active session outlives the 30-minute access token, an
# idle or revoked one does not.
# --------------------------------------------------------------------------

from datetime import timedelta  # noqa: E402

from app.core.security import hash_refresh_token  # noqa: E402


def _signed_in(client, session, captcha_ok) -> tuple[User, dict]:
    user = _password_user(session, "user")
    response = _login(client, user.username, captcha_token="solved")
    assert response.status_code == 200
    return user, response.json()


def _refresh(client, token: str):
    return client.post("/api/v1/auth/refresh", json={"refresh_token": token})


def _refresh_rows(session: FakeSession) -> list[RefreshToken]:
    return [w for w in session.written if isinstance(w, RefreshToken)]


def test_login_issues_a_refresh_token_and_stores_only_its_hash(client, session, captcha_ok):
    user, body = _signed_in(client, session, captcha_ok)

    assert body["refresh_token"]
    [row] = _refresh_rows(session)
    assert row.user_id == user.id
    assert row.token_hash == hash_refresh_token(body["refresh_token"])
    assert body["refresh_token"] not in row.token_hash


def test_refresh_returns_a_working_access_token(client, session, captcha_ok):
    user, body = _signed_in(client, session, captcha_ok)

    response = _refresh(client, body["refresh_token"])

    assert response.status_code == 200
    renewed = response.json()
    assert renewed["user"]["username"] == user.username
    me = client.get(
        "/api/v1/auth/me", headers={"Authorization": f"Bearer {renewed['access_token']}"}
    )
    assert me.status_code == 200


def test_refresh_rotates_and_the_old_token_stops_working(client, session, captcha_ok):
    _, body = _signed_in(client, session, captcha_ok)

    first = _refresh(client, body["refresh_token"])
    assert first.status_code == 200
    successor = first.json()["refresh_token"]
    assert successor != body["refresh_token"]

    assert _refresh(client, body["refresh_token"]).status_code == 401
    assert _refresh(client, successor).status_code == 200


def test_rotation_keeps_the_original_absolute_expiry(client, session, captcha_ok):
    """Refreshing forever must not extend a session past the cap."""
    _, body = _signed_in(client, session, captcha_ok)
    [original] = _refresh_rows(session)

    _refresh(client, body["refresh_token"])

    [successor] = _refresh_rows(session)
    assert successor.expires_at == original.expires_at


def test_an_idle_session_cannot_be_refreshed(client, session, captcha_ok):
    _, body = _signed_in(client, session, captcha_ok)
    [row] = _refresh_rows(session)
    row.last_used_at -= timedelta(minutes=settings.REFRESH_TOKEN_IDLE_MINUTES + 1)

    assert _refresh(client, body["refresh_token"]).status_code == 401
    # Consumed by the refused attempt, so it cannot be retried either.
    assert _refresh_rows(session) == []


def test_a_session_past_its_absolute_cap_cannot_be_refreshed(client, session, captcha_ok):
    _, body = _signed_in(client, session, captcha_ok)
    [row] = _refresh_rows(session)
    row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)

    assert _refresh(client, body["refresh_token"]).status_code == 401


def test_a_disabled_account_cannot_refresh(client, session, captcha_ok):
    user, body = _signed_in(client, session, captcha_ok)
    user.is_active = False

    assert _refresh(client, body["refresh_token"]).status_code == 401


def test_a_deleted_account_cannot_refresh(client, session, captcha_ok):
    user, body = _signed_in(client, session, captcha_ok)
    user.deleted_at = datetime.now(timezone.utc)

    assert _refresh(client, body["refresh_token"]).status_code == 401


def test_an_unknown_refresh_token_is_refused(client):
    assert _refresh(client, "not-a-real-token").status_code == 401


def test_logout_revokes_the_refresh_token(client, session, captcha_ok):
    _, body = _signed_in(client, session, captcha_ok)

    response = client.post(
        "/api/v1/auth/logout", json={"refresh_token": body["refresh_token"]}
    )

    assert response.status_code == 200
    assert _refresh_rows(session) == []
    assert _refresh(client, body["refresh_token"]).status_code == 401


def test_logout_without_a_refresh_token_still_succeeds(client):
    """An older tab that never held a refresh token must still sign out."""
    assert client.post("/api/v1/auth/logout").status_code == 200


# --------------------------------------------------------------------------
# Username case at sign-in
# --------------------------------------------------------------------------
#
# Account creation treats 'SuperAdmin' and 'superadmin' as one name, but sign-in
# used to match case-sensitively, so a correct password typed under a
# differently-cased username came back as "Incorrect username or password".


def test_login_accepts_the_username_in_any_case(client, session, captcha_ok):
    _password_user(session, "super_admin")
    response = _login(client, "U_SUPER_ADMIN", captcha_token="solved")
    assert response.status_code == 200, response.text
    assert response.json()["user"]["username"] == "u_super_admin"


def test_a_wrong_password_is_still_refused_in_any_case(client, session, captcha_ok):
    _password_user(session, "super_admin")
    response = _login(client, "U_Super_Admin", password="Wrong-Password-123", captcha_token="solved")
    assert response.status_code == 401
    assert response.json()["detail"] == "Incorrect username or password"


def test_a_google_only_account_cannot_sign_in_with_a_password(client, session, captcha_ok):
    """It has no password hash: the 401 is correct, whatever is typed."""
    user = make_user(username="Admin", role="field_officer")
    user.hashed_password = None
    session.users.append(user)
    assert _login(client, "admin", captcha_token="solved").status_code == 401


def test_a_captcha_failure_is_reported_as_such_not_as_bad_credentials(client, session, captcha_ok):
    _password_user(session, "super_admin")
    response = _login(client, "u_super_admin")  # no CAPTCHA answer
    assert response.status_code == 400
    assert "security code" in response.json()["detail"].lower()
    assert "incorrect username" not in response.json()["detail"].lower()
