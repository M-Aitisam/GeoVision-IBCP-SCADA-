# packages/backend/tests/test_google_authorization.py
"""Google sign-in is identity, not authorisation.

These tests pin down the rule that only an account an administrator created may
sign in with Google, and that nothing about a valid Google account is enough on
its own.

Google is stubbed: no network, no real credentials, no production account. The
stub returns the shape the real token and userinfo endpoints return, so the
callback's own parsing is still exercised.

A purpose-built fake session lives here rather than reusing the one in
test_api_auth.py, because this flow touches OAuthState and ExchangeCode, which
that fake does not model — and extending it would put 36 unrelated tests at
risk.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError

from app.api.v1.endpoints import auth as auth_module
from app.core.config import settings
from app.db.database import get_db
from app.db.models import ExchangeCode, OAuthState, User
from app.main import app

STATE = "test-state-value"
GOOGLE_SUB = "109876543210987654321"
EMAIL = "authorized@example.com"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# --------------------------------------------------------------------------
# Fakes
# --------------------------------------------------------------------------


class FakeSession:
    """Enough of the AsyncSession surface for the Google callback."""

    def __init__(self) -> None:
        self.users: list[User] = []
        self.states: dict[str, OAuthState] = {}
        self.codes: dict[str, ExchangeCode] = {}
        self.audit: list[Any] = []
        self._pending: list[Any] = []
        #: Set to raise from the next scalar(), to simulate a database failure.
        self.fail_lookup = False

    async def scalar(self, stmt):
        if self.fail_lookup:
            raise OperationalError("SELECT 1", {}, Exception("connection lost"))
        # The callback filters users by email; match on the literal in the SQL.
        text = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        for user in self.users:
            if f"'{user.email}'" in text:
                return user
        return None

    async def get(self, model, key):
        if model is OAuthState:
            return self.states.get(key)
        if model is ExchangeCode:
            return self.codes.get(key)
        if model is User:
            return next((u for u in self.users if u.id == key), None)
        return None

    async def execute(self, stmt):
        class _R:
            def scalar(self_inner):
                return None

        return _R()

    def add(self, obj) -> None:
        self._pending.append(obj)

    async def commit(self) -> None:
        for obj in self._pending:
            if isinstance(obj, ExchangeCode):
                self.codes[obj.code] = obj
            elif isinstance(obj, OAuthState):
                self.states[obj.state] = obj
            elif isinstance(obj, User):
                if obj.id is None:
                    obj.id = str(uuid.uuid4())
                self.users.append(obj)
            else:
                # AuditLog and anything else worth asserting on.
                self.audit.append(obj)
        self._pending.clear()

    async def rollback(self) -> None:
        self._pending.clear()

    async def refresh(self, obj) -> None:
        return None

    async def delete(self, obj) -> None:
        if isinstance(obj, OAuthState):
            self.states.pop(obj.state, None)
        elif isinstance(obj, ExchangeCode):
            self.codes.pop(obj.code, None)


class FakeResponse:
    def __init__(self, status_code: int, payload: dict):
        self.status_code = status_code
        self._payload = payload

    def json(self) -> dict:
        return self._payload


class FakeGoogle:
    """Stands in for httpx.AsyncClient against Google's two endpoints."""

    #: Mutated per-test to change what Google "returns".
    userinfo: dict = {}
    token_status: int = 200

    def __init__(self, *_args, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def post(self, *_args, **_kwargs):
        return FakeResponse(type(self).token_status, {"access_token": "stub-token"})

    async def get(self, *_args, **_kwargs):
        return FakeResponse(200, type(self).userinfo)


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------


@pytest.fixture
def session() -> FakeSession:
    s = FakeSession()
    # A valid, unexpired state, so every test starts past the CSRF check. The
    # state checks themselves are covered separately below.
    s.states[STATE] = OAuthState(state=STATE, expires_at=_utcnow() + timedelta(minutes=5))
    return s


@pytest.fixture
def client(session: FakeSession, monkeypatch):
    async def _get_db():
        yield session

    app.dependency_overrides[get_db] = _get_db

    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", "stub-client-id")
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "stub-client-secret")
    monkeypatch.setattr(settings, "FRONTEND_URL", "http://frontend.test")

    FakeGoogle.token_status = 200
    FakeGoogle.userinfo = {
        "id": GOOGLE_SUB,
        "email": EMAIL,
        "verified_email": True,
        "name": "Authorized Person",
    }
    monkeypatch.setattr(auth_module.httpx, "AsyncClient", FakeGoogle)

    with TestClient(app) as c:
        yield c

    app.dependency_overrides.clear()


def callback(client: TestClient):
    return client.get(
        f"/api/v1/auth/google/callback?code=stub-code&state={STATE}",
        follow_redirects=False,
    )


def redirect_params(response) -> str:
    assert response.status_code in (302, 307), response.status_code
    return response.headers["location"]


def make_user(**kwargs) -> User:
    defaults = dict(
        id=str(uuid.uuid4()),
        username="person",
        email=EMAIL,
        full_name="Authorized Person",
        hashed_password=None,
        role="user",
        team=None,
        is_active=True,
        google_id=None,
        created_at=_utcnow(),
    )
    defaults.update(kwargs)
    return User(**defaults)


# --------------------------------------------------------------------------
# Granted
# --------------------------------------------------------------------------


def test_linked_active_account_is_granted_access(client, session):
    """Registered, active, already linked: the normal authorised sign-in."""
    session.users.append(make_user(google_id=GOOGLE_SUB, role="operator"))

    location = redirect_params(callback(client))

    assert "code=" in location
    assert "error" not in location
    # Exactly one exchange code was minted, for this user.
    assert len(session.codes) == 1
    assert next(iter(session.codes.values())).user_id == session.users[0].id
    # The role the administrator assigned is untouched by signing in.
    assert session.users[0].role == "operator"


def test_admin_provisioned_account_is_claimed_on_first_sign_in(client, session):
    """An admin-created, password-less account is claimed by its owner.

    This is how authorisation is granted in practice: the administrator adds the
    address, and the first Google sign-in records the subject id so later
    sign-ins match on the id rather than on the address.
    """
    user = make_user(hashed_password=None, google_id=None, role="viewer")
    session.users.append(user)

    location = redirect_params(callback(client))

    assert "code=" in location
    assert user.google_id == GOOGLE_SUB
    assert user.role == "viewer"
    # The link is recorded in the audit trail.
    assert any(getattr(a, "action", None) == "user.google_linked" for a in session.audit)


# --------------------------------------------------------------------------
# Denied
# --------------------------------------------------------------------------


def test_unregistered_google_account_is_denied_and_provisions_nothing(client, session):
    """Case B: a valid Google account that no administrator ever added."""
    assert session.users == []

    location = redirect_params(callback(client))

    assert "error=not_authorized" in location
    # The whole point: no account, no role, no session.
    assert session.users == []
    assert session.codes == {}


def test_disabled_account_is_denied(client, session):
    """Cases C and D: the row exists but access is not granted."""
    session.users.append(make_user(google_id=GOOGLE_SUB, is_active=False))

    location = redirect_params(callback(client))

    assert "error=access_revoked" in location
    assert session.codes == {}


def test_revoked_account_cannot_sign_in_again(client, session):
    """Revocation closes the Google door, not just the API door."""
    user = make_user(google_id=GOOGLE_SUB, is_active=True)
    session.users.append(user)
    assert "code=" in redirect_params(callback(client))

    session.codes.clear()
    user.is_active = False  # administrator revokes access
    session.states[STATE] = OAuthState(
        state=STATE, expires_at=_utcnow() + timedelta(minutes=5)
    )

    assert "error=access_revoked" in redirect_params(callback(client))
    assert session.codes == {}


def test_password_account_cannot_be_claimed_by_google(client, session):
    """Holding the mailbox must not be enough to take over a password account."""
    user = make_user(hashed_password="$2b$12$stub", google_id=None)
    session.users.append(user)

    location = redirect_params(callback(client))

    assert "error=account_exists_use_password" in location
    assert user.google_id is None
    assert session.codes == {}


def test_address_linked_to_a_different_google_identity_is_denied(client, session):
    """The stored subject id wins over a matching address."""
    user = make_user(google_id="a-different-google-subject")
    session.users.append(user)

    location = redirect_params(callback(client))

    assert "error=not_authorized" in location
    assert user.google_id == "a-different-google-subject"
    assert session.codes == {}


def test_authorization_lookup_failure_fails_closed(client, session):
    """A database failure must deny, never default to allowing."""
    session.users.append(make_user(google_id=GOOGLE_SUB))
    session.fail_lookup = True

    location = redirect_params(callback(client))

    assert "error=authorization_unavailable" in location
    assert session.codes == {}


def test_unverified_google_email_is_denied(client, session):
    session.users.append(make_user(google_id=GOOGLE_SUB))
    FakeGoogle.userinfo = {**FakeGoogle.userinfo, "verified_email": False}

    assert "error=email_not_verified" in redirect_params(callback(client))
    assert session.codes == {}


# --------------------------------------------------------------------------
# Pre-existing safe handling, preserved
# --------------------------------------------------------------------------


def test_cancelled_google_sign_in_still_redirects_with_the_providers_error(client):
    response = client.get(
        "/api/v1/auth/google/callback?error=access_denied&state=x",
        follow_redirects=False,
    )
    assert "error=access_denied" in redirect_params(response)


def test_replayed_or_unknown_state_is_rejected(client, session):
    session.states.clear()
    assert "error=invalid_state" in redirect_params(callback(client))


def test_expired_state_is_rejected(client, session):
    session.states[STATE] = OAuthState(
        state=STATE, expires_at=_utcnow() - timedelta(seconds=1)
    )
    assert "error=invalid_state" in redirect_params(callback(client))


def test_token_exchange_failure_is_reported_not_crashed(client, session):
    session.users.append(make_user(google_id=GOOGLE_SUB))
    FakeGoogle.token_status = 400

    assert "error=token_exchange_failed" in redirect_params(callback(client))
    assert session.codes == {}


# --------------------------------------------------------------------------
# The exchange step
# --------------------------------------------------------------------------


def test_exchange_refuses_a_code_belonging_to_a_disabled_account(client, session):
    """Second gate: revocation between callback and exchange is still caught."""
    user = make_user(google_id=GOOGLE_SUB)
    session.users.append(user)
    assert "code=" in redirect_params(callback(client))
    code = next(iter(session.codes))

    user.is_active = False

    response = client.post("/api/v1/auth/google/exchange", json={"code": code})
    assert response.status_code == 400
    assert "access_token" not in response.json()


def test_exchange_rejects_an_unknown_code(client):
    response = client.post(
        "/api/v1/auth/google/exchange", json={"code": "never-issued"}
    )
    assert response.status_code == 400


# --------------------------------------------------------------------------
# Granting access, end to end
# --------------------------------------------------------------------------


def test_admin_grants_access_and_the_user_can_then_sign_in(client, session):
    """The whole intended workflow in one test.

    An administrator provisions the address with no password, and the person
    then signs in with Google. Before the administrator acts, the same sign-in
    is refused — which is what makes this a grant rather than a formality.
    """
    # Before: nobody has authorised this address.
    assert "error=not_authorized" in redirect_params(callback(client))
    assert session.users == []

    # The administrator provisions it. No password: a Google-only account.
    admin = make_user(
        id="admin-id", username="admin", email="admin@x.test", role="admin",
        hashed_password="$2b$12$stub",
    )
    session.users.append(admin)
    app.dependency_overrides[auth_module.get_current_user] = lambda: admin

    created = client.post(
        "/api/v1/auth/users",
        json={
            "username": "newcolleague1",
            "email": EMAIL,
            "full_name": "New Colleague",
            # A national role: operators are created with a district.
            "role": "user",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["role"] == "user"
    # Provisioned without a password, so POST /auth/token cannot be used.
    provisioned = next(u for u in session.users if u.email == EMAIL)
    assert provisioned.hashed_password is None

    del app.dependency_overrides[auth_module.get_current_user]

    # After: the same Google sign-in now succeeds, with the assigned role.
    session.states[STATE] = OAuthState(
        state=STATE, expires_at=_utcnow() + timedelta(minutes=5)
    )
    assert "code=" in redirect_params(callback(client))
    assert provisioned.google_id == GOOGLE_SUB
    assert provisioned.role == "user"


def test_provisioning_requires_an_administrator(client, session):
    """An ordinary user cannot authorise anybody, including themselves."""
    ordinary = make_user(id="u1", username="ordinary", email="ordinary@x.test", role="user")
    session.users.append(ordinary)
    app.dependency_overrides[auth_module.get_current_user] = lambda: ordinary

    response = client.post(
        "/api/v1/auth/users",
        json={"username": "selfgrant", "email": "selfgrant@x.test", "role": "admin"},
    )

    assert response.status_code == 403
    assert not any(u.email == "selfgrant@x.test" for u in session.users)
    del app.dependency_overrides[auth_module.get_current_user]


def test_authorized_exchange_issues_a_token_carrying_the_assigned_role(client, session):
    session.users.append(make_user(google_id=GOOGLE_SUB, role="operator", team="flood"))
    assert "code=" in redirect_params(callback(client))
    code = next(iter(session.codes))

    response = client.post("/api/v1/auth/google/exchange", json={"code": code})

    assert response.status_code == 200
    body = response.json()
    assert body["user"]["role"] == "operator"
    assert body["access_token"]
    # The response must never carry secret material for the account.
    assert "hashed_password" not in body["user"]
