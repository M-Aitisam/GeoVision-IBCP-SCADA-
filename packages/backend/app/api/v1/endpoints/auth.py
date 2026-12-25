# packages/backend/app/api/v1/endpoints/auth.py
import html
import logging
import re
import secrets
import string
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import unquote, urlencode

import httpx
from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from fastapi.security import OAuth2PasswordRequestForm
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator
from sqlalchemy import delete, func, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import aliased
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import captcha
from app.core.config import settings
from app.core import email_policy, password_policy
from app.core.deps import FIELD_OFFICER, get_current_user, limiter, require_admin
from app.core.security import (
    ACCESS_TOKEN_EXPIRE_MINUTES,
    BCRYPT_MAX_BYTES,
    create_access_token,
    get_password_hash,
    hash_refresh_token,
    new_refresh_token,
    verify_password,
)
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.field import OfficerDistrict
from app.services.district_scope import DISTRICT_SCOPED_ROLES
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import ExchangeCode, LoginEvent, OAuthState, RefreshToken, User, _new_uuid
from app.services.notifications.channels import send_email

logger = logging.getLogger(__name__)

router = APIRouter()

# Roles a user may hold. Assigned by an administrator, never self-selected.
#
# `super_admin` is the top tier and is seeded, not created through the API
# (scripts/create_admin.py --role super_admin). It exists because every admin
# being able to mint another admin is not a hierarchy: there was no account
# that could not be created, demoted or disabled by its own peers.
VALID_ROLES = {"super_admin", "admin", "operator", "user", "viewer", "field_officer"}
# The tiers that may reach administrative routes at all.
ADMIN_ROLES = frozenset({"super_admin", "admin"})
# What a plain `admin` may hand out. Deliberately excludes both admin tiers:
# promoting someone to your own level is a super_admin decision.
# field_officer included: provisioning officers for their districts is routine
# administration (assignments: PUT /officer/admin/assignments/{user_id}).
ADMIN_GRANTABLE_ROLES = frozenset({"operator", "user", "viewer", "field_officer"})
VALID_TEAMS = {"geovision", "flood", "soil"}
DEFAULT_ROLE = "user"
# Roles a NEW account may be created with (POST /auth/users). admin and viewer
# remain valid for accounts that already hold them and can still be assigned
# through role editing, but are no longer offered at creation. super_admin is
# never created over the API: there is exactly one, seeded by
# scripts/create_admin.py.
CREATABLE_ROLES = ("field_officer", "operator", "user")

def validate_email_domain(email: str) -> str:
    """The strict email rules (app.core.email_policy). Returns the address.

    Kept under this name because the request models and tests import it; the
    rules live in one module so the request models cannot drift apart.
    Raises ValueError with a message the UI can show verbatim.
    """
    return email_policy.check_email(email)


def validate_password_strength(password: str, username: Optional[str] = None) -> str:
    """The shared password policy (app.core.password_policy). Returns the password.

    Kept under this name because the admin seeding script and the temporary
    password generator call it; the rules themselves live in one module so
    registration, account creation and password changes cannot drift apart.
    """
    return password_policy.check_password(password, username)


# Usernames: letters, digits, dot, dash, underscore; 3-50 characters; must
# start with a letter or digit. Checked after surrounding whitespace is removed.
USERNAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,49}$"
# Full names: letters (any script, so Urdu names work) and single spaces only.
# No digits, no punctuation, no markup, no control characters.
_FULL_NAME = re.compile(r"^[^\W\d_]+(?: [^\W\d_]+)*$", re.UNICODE)


def validate_new_username(v: Optional[str]) -> Optional[str]:
    """A username being chosen must mix letters and digits (john123, ali_99).

    Applied where a username is set — registration, account creation and a
    rename — never at sign-in, so accounts named before this rule still log in.
    """
    if v is None:
        return v
    if not re.search(r"[A-Za-z]", v) or not re.search(r"[0-9]", v):
        raise ValueError("username must contain both letters and digits (for example: ali_99)")
    return v


def _same_name(column, value: str):
    """Case-insensitive equality: 'Admin' and 'admin' are the same account name."""
    return func.lower(column) == value.lower()


def _strip(v):
    return v.strip() if isinstance(v, str) else v


def validate_full_name(v: Optional[str]) -> Optional[str]:
    if v is None:
        return None
    v = " ".join(v.split())
    if not v:
        return None
    if len(v) > 100:
        raise ValueError("full name must be at most 100 characters")
    if not _FULL_NAME.match(v):
        raise ValueError("full name may contain only letters and spaces")
    return v


# ============================================
# Email/Password Authentication
# ============================================


class RegisterRequest(BaseModel):
    """Self-service signup.

    Deliberately has no `role` or `team` field: both are privileges, and
    accepting them from the request body let anyone POST role="admin" and mint
    themselves an administrator. They are set server-side and changed only via
    the admin-only endpoint below.
    """

    # Unknown fields are refused rather than ignored: a client sending "role"
    # or "is_active" should hear that it was not accepted.
    model_config = ConfigDict(extra="forbid", str_max_length=512)

    username: str = Field(min_length=3, max_length=50, pattern=USERNAME_PATTERN)
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=password_policy.MIN_LENGTH, max_length=128)
    # Optional for API clients; when sent it must match.
    confirm_password: Optional[str] = Field(default=None, max_length=128)
    full_name: Optional[str] = Field(default=None, max_length=255)

    @field_validator("username", "email", mode="before")
    @classmethod
    def _trim(cls, v):
        return _strip(v)

    @field_validator("email")
    @classmethod
    def _plausible_email_domain(cls, v: str) -> str:
        return validate_email_domain(v.lower())

    @field_validator("username")
    @classmethod
    def _letters_and_digits(cls, v: str) -> str:
        return validate_new_username(v)

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: Optional[str]) -> Optional[str]:
        return validate_full_name(v)

    @model_validator(mode="after")
    def _password_rules_needing_other_fields(self):
        if self.password is not None:
            if self.confirm_password is not None and self.confirm_password != self.password:
                raise ValueError("passwords do not match")
            password_policy.check_password(self.password, self.username)
        return self

    @field_validator("password")
    @classmethod
    def _strong_enough(cls, v: Optional[str]) -> Optional[str]:
        # Optional-tolerant for the same reason as the bcrypt check below:
        # CreateUserRequest allows a password-less (Google) account.
        if v is None:
            return v
        return validate_password_strength(v)

    @field_validator("password")
    @classmethod
    def _within_bcrypt_limit(cls, v: Optional[str]) -> Optional[str]:
        # Optional-tolerant because CreateUserRequest makes this field optional
        # (a password-less account is provisioned for Google sign-in). It is
        # still required here, so None never arrives on a self-signup.
        if v is None:
            return v
        # Enforced in bytes because that is what bcrypt actually limits.
        if len(v.encode("utf-8")) > BCRYPT_MAX_BYTES:
            raise ValueError(
                f"password must be at most {BCRYPT_MAX_BYTES} bytes when "
                "UTF-8 encoded (non-ASCII characters use more than one byte)"
            )
        return v


class SignupRequest(RegisterRequest):
    """Self-signup body: RegisterRequest plus the CAPTCHA challenge and answer.

    Kept off RegisterRequest so the admin-only POST /auth/users, which inherits
    from it, does not demand a CAPTCHA from an already-authenticated admin.
    Optional at the schema level so a missing answer is a clear 400 from the
    verifier rather than a generic 422; it is still always required.
    """

    captcha_id: Optional[str] = Field(default=None, max_length=captcha.MAX_ID_LENGTH)
    captcha_answer: Optional[str] = Field(default=None, max_length=captcha.MAX_ANSWER_LENGTH)


class CreateUserRequest(RegisterRequest):
    """Admin-side account creation.

    Unlike RegisterRequest this *does* accept role and team, because the caller
    has already been proven to be an administrator by require_admin. Self-signup
    still cannot set either.

    `password` is optional here, and omitting it is how an administrator
    provisions an account for Google sign-in: a password-less row cannot be
    signed into with POST /auth/token (it requires a hash), so in this schema
    "no password and no google_id" means exactly one thing — an account waiting
    for its owner to claim it with Google. The Google callback links the subject
    id on first sign-in. An account created *with* a password is a password
    account and stays unclaimable by Google, which is what stops anyone holding
    the matching mailbox from taking it over.
    """

    password: Optional[str] = Field(default=None, min_length=password_policy.MIN_LENGTH, max_length=128)
    role: str = DEFAULT_ROLE
    team: Optional[str] = None
    # The district a field officer or operator account works in (a
    # gv_region_geometry_stats region_id). Required for those two roles and
    # refused for every other; the endpoint checks it, since the rule depends
    # on `role`.
    region_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("region_id")
    @classmethod
    def _blank_region_is_none(cls, v: Optional[str]) -> Optional[str]:
        return (v or "").strip() or None

    @field_validator("role")
    @classmethod
    def _creatable_role(cls, v: str) -> str:
        # super_admin is seeded, never created here: there is exactly one.
        if v == "super_admin":
            raise ValueError("there is only one super administrator; it cannot be created over the API")
        if v not in CREATABLE_ROLES:
            raise ValueError(f"role must be one of: {', '.join(CREATABLE_ROLES)}")
        return v

    @field_validator("team")
    @classmethod
    def _known_team(cls, v: Optional[str]) -> Optional[str]:
        if v not in (None, "") and v not in VALID_TEAMS:
            raise ValueError(f"team must be one of: {', '.join(sorted(VALID_TEAMS))}")
        return v or None


class StatusRequest(BaseModel):
    is_active: bool


class RoleAssignmentRequest(BaseModel):
    role: str
    team: Optional[str] = None

    @field_validator("role")
    @classmethod
    def _known_role(cls, v: str) -> str:
        # super_admin is seeded, never granted over HTTP, so it is not an
        # accepted value on any request body. Whether the caller may grant the
        # remaining roles depends on the caller, which a schema cannot see; that
        # check lives in the endpoint.
        if v == "super_admin":
            raise ValueError("super_admin is seeded and cannot be assigned over the API")
        if v not in VALID_ROLES:
            raise ValueError(f"role must be one of: {', '.join(sorted(VALID_ROLES - {'super_admin'}))}")
        return v

    @field_validator("team")
    @classmethod
    def _known_team(cls, v: Optional[str]) -> Optional[str]:
        if v not in (None, "") and v not in VALID_TEAMS:
            raise ValueError(f"team must be one of: {', '.join(sorted(VALID_TEAMS))}")
        return v or None


def _public_user(user: User) -> dict:
    """The account fields the owner of a session is allowed to see.

    must_change_password is part of the projection rather than a separate
    endpoint because the dashboard has to know about the gate on the very first
    render. get_current_user answers 403 on every route but /auth/me,
    /auth/change-password and /auth/logout while the flag is set, so a client
    that cannot see the flag has no way to tell a reset password apart from a
    broken deployment — every page it tries just fails.
    """
    return {
        "id": user.id,
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "role": user.role,
        "team": user.team,
        "must_change_password": user.must_change_password,
    }


def _client_ip(request: Request) -> Optional[str]:
    """Best-effort caller address. Informational only, never used for access.

    Behind Vercel (and most proxies) the socket peer is the proxy, so the
    forwarded headers the platform sets are preferred.
    """
    for header in ("x-real-ip", "x-forwarded-for"):
        value = request.headers.get(header)
        if value:
            return value.split(",")[0].strip()[:45] or None
    return request.client.host[:45] if request.client else None


def _header(request: Request, *names: str, limit: int) -> Optional[str]:
    for name in names:
        value = request.headers.get(name)
        if value:
            # Vercel URL-encodes city/region names.
            return unquote(value).strip()[:limit] or None
    return None


def _login_event(
    request: Request, *, method: str, status: str, user: Optional[User]
) -> LoginEvent:
    """A sign-in activity row. Location comes only from the hosting edge's geo
    headers (Vercel, Cloudflare) when present; no third-party IP lookup."""
    return LoginEvent(
        user_id=user.id if user else None,
        username=user.username if user else None,
        email=user.email if user else None,
        role=user.role if user else None,
        method=method,
        status=status,
        ip_address=_client_ip(request),
        user_agent=_header(request, "user-agent", limit=512),
        country=_header(request, "x-vercel-ip-country", "cf-ipcountry", limit=64),
        region=_header(request, "x-vercel-ip-country-region", limit=128),
        city=_header(request, "x-vercel-ip-city", limit=128),
    )


async def _record_failed_login(
    db: AsyncSession, request: Request, *, status: str, user: Optional[User]
) -> None:
    """Log a refused sign-in. Best effort: a logging fault must never turn a
    401 into a 500, nor mask the real reason the attempt was refused."""
    try:
        db.add(_login_event(request, method="password", status=status, user=user))
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        logger.exception("Could not record a failed sign-in attempt")


async def _record_login(
    db: AsyncSession, user: User, request: Request, method: str
) -> None:
    """Stamp a successful sign-in and append it to the activity log.

    Written only after credentials have been accepted, so a failed attempt
    never moves the timestamp. Committed here because the caller is about to
    return a token and must not leave the row dirty.
    """
    user.last_login_at = _utcnow()
    db.add(_login_event(request, method=method, status="success", user=user))
    await db.commit()
    await db.refresh(user)


def _issue_token(user: User) -> str:
    return create_access_token(
        # uid binds the token to this account row, not just to its username:
        # once a deleted account's username is registered again, a token
        # issued to the old account must not open the new one (core/deps).
        data={"sub": user.username, "uid": user.id, "role": user.role, "team": user.team or ""},
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )


async def _issue_session(
    db: AsyncSession, user: User, *, expires_at: Optional[datetime] = None
) -> dict:
    """Mint an access token plus a refresh token, and persist the latter.

    `expires_at` is passed only by /refresh, so a rotated token inherits the
    absolute cap of the sign-in it descends from. A fresh sign-in starts a new
    cap, and is also when the account's dead rows are swept: rows are deleted
    on rotation and logout, which leaves only abandoned sessions to clean up.
    """
    now = _utcnow()
    if expires_at is None:
        expires_at = now + timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
        idle_cutoff = now - timedelta(minutes=settings.REFRESH_TOKEN_IDLE_MINUTES)
        await db.execute(
            delete(RefreshToken).where(
                RefreshToken.user_id == user.id,
                or_(
                    RefreshToken.expires_at <= now,
                    RefreshToken.last_used_at <= idle_cutoff,
                ),
            )
        )
    refresh_token = new_refresh_token()
    db.add(
        RefreshToken(
            token_hash=hash_refresh_token(refresh_token),
            user_id=user.id,
            created_at=now,
            last_used_at=now,
            expires_at=expires_at,
        )
    )
    await db.commit()
    return {
        "access_token": _issue_token(user),
        "refresh_token": refresh_token,
        "token_type": "bearer",
        "user": _public_user(user),
    }


def _welcome_email(user: User) -> tuple[str, str, str]:
    """Subject, plain-text and HTML body for the post-registration email.

    Contains no credential of any kind — only what the person registered with
    and where to go next.
    """
    dashboard = f"{settings.FRONTEND_URL.rstrip('/')}/dashboard/"
    login = f"{settings.FRONTEND_URL.rstrip('/')}/login/"
    name = user.full_name or user.username
    subject = "Your IBCP-SCADA account is ready"
    text = (
        f"Hello {name},\n\n"
        "Your IBCP-SCADA / GeoVision AI registration was successful.\n\n"
        f"Username: {user.username}\n"
        f"Role: {user.role}\n\n"
        f"You are already signed in. Open your dashboard: {dashboard}\n"
        f"Next time, sign in here: {login}\n\n"
        "Your account starts with standard access. An administrator can grant "
        "additional roles if your work needs them.\n\n"
        "If you did not create this account, contact your administrator."
    )
    e = html.escape
    html_body = (
        f"<p>Hello {e(name)},</p>"
        "<p>Your <strong>IBCP-SCADA / GeoVision AI</strong> registration was successful.</p>"
        f"<p>Username: <strong>{e(user.username)}</strong><br>Role: {e(user.role)}</p>"
        f'<p>You are already signed in. <a href="{e(dashboard)}">Open your dashboard</a>.<br>'
        f'Next time, <a href="{e(login)}">sign in here</a>.</p>'
        "<p>Your account starts with standard access. An administrator can grant "
        "additional roles if your work needs them.</p>"
        "<p>If you did not create this account, contact your administrator.</p>"
    )
    return subject, text, html_body


@router.get("/captcha")
@limiter.limit(settings.RATE_LIMIT_CAPTCHA)
async def new_captcha(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    """Issue a fresh alphanumeric CAPTCHA for the sign-in / register forms.

    Returns the challenge id and the distorted image; the answer itself is
    never sent. Never cached, so every request yields a new code.
    """
    response.headers["Cache-Control"] = "no-store"
    return await captcha.create_challenge(db)


@router.post("/register", status_code=status.HTTP_201_CREATED)
@limiter.limit(settings.RATE_LIMIT_REGISTER)
async def register(
    payload: SignupRequest, request: Request, db: AsyncSession = Depends(get_db)
):
    """Register a new user. Always created with the default (unprivileged) role.

    Closed by default. Restricting Google sign-in to administrator-provisioned
    accounts would be decorative while anyone could still POST here and create
    their own active account with a password. Set ALLOW_SELF_REGISTRATION=true
    to reopen it; administrators provision accounts via POST /auth/users.

    Requires a valid CAPTCHA. On success the new account is signed in here and
    the response carries the session, so the client does not have to solve a
    second CAPTCHA for an automatic POST /auth/token. A welcome email is sent
    to the registered address; its real delivery outcome is recorded in the
    audit log, and an unconfigured or failed send never fails the signup.
    """
    if not settings.ALLOW_SELF_REGISTRATION:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Self-registration is disabled. Accounts are created by an "
                "administrator — please contact the administrator for access."
            ),
        )

    await captcha.verify_captcha(db, payload.captcha_id, payload.captcha_answer)

    if await db.scalar(select(User).where(_same_name(User.username, payload.username))):
        raise HTTPException(status_code=400, detail="Username already exists")
    if await db.scalar(select(User).where(_same_name(User.email, payload.email))):
        raise HTTPException(status_code=400, detail="Email already registered")

    user = User(
        username=payload.username,
        email=payload.email,
        full_name=payload.full_name,
        hashed_password=get_password_hash(payload.password),
        role=DEFAULT_ROLE,
        team=None,
        # Explicit for the same reason as in create_user: the response below is
        # built from this object before any re-read.
        is_active=True,
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # Lost a race with a concurrent signup on the same username/email.
        await db.rollback()
        raise HTTPException(status_code=400, detail="Username or email already exists")
    await db.refresh(user)

    subject, text_body, html_body = _welcome_email(user)
    delivery = await send_email(
        to_email=user.email, subject=subject, text_body=text_body, html_body=html_body
    )
    if not delivery.sent:
        logger.warning(
            "Welcome email for %s not delivered (%s): %s",
            user.username, delivery.status, delivery.error,
        )

    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="user.registered",
            entity_type="user",
            entity_id=user.id,
            detail={
                "username": user.username,
                "email": user.email,
                "full_name": user.full_name,
                "role": user.role,
                "created_by": "self_signup",
                "welcome_email": {"status": delivery.status, "error": delivery.error},
            },
        )
    )
    await _record_login(db, user, request, method="register")
    return {
        "message": "User created successfully",
        "user_id": user.id,
        **await _issue_session(db, user),
        # The real outcome, so the UI never claims an email it did not send.
        "welcome_email": delivery.status,
    }


@router.post("/token")
@limiter.limit(settings.RATE_LIMIT_LOGIN)
async def login(
    request: Request,
    form_data: OAuth2PasswordRequestForm = Depends(),
    captcha_id: Optional[str] = Form(default=None),
    captcha_answer: Optional[str] = Form(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Exchange username + password for an access token.

    The CAPTCHA is verified before the credentials are looked at, and applies
    to every account whatever its role: the role is read from the database
    only after this point, so nothing the caller sends can skip it.
    """
    # Shape checks before anything else. Empty or absurdly long values are a
    # malformed request (422), and say nothing about any account.
    username = (form_data.username or "").strip()
    if not username or not form_data.password:
        raise HTTPException(status_code=422, detail="Enter your username and password")
    if len(username) > 254 or len(form_data.password) > 128:
        raise HTTPException(status_code=422, detail="Username or password is too long")

    await captcha.verify_captcha(db, captcha_id, captcha_answer)

    # A value that cannot be a username is treated exactly like an unknown one:
    # same message, same timing, nothing looked up.
    user = (
        await _find_login_account(db, username)
        if re.fullmatch(r"[A-Za-z0-9_.@+-]+", username)
        else None
    )

    if user is None or not user.hashed_password:
        # Hash anyway so a missing user and a wrong password take the same
        # time, denying an attacker a username-enumeration oracle.
        verify_password(form_data.password, _DUMMY_HASH)
        # No identifier is stored for an unknown username: people type their
        # password into the username box often enough that this field must
        # never be persisted verbatim.
        await _record_failed_login(db, request, status="invalid_credentials", user=user)
        raise _invalid_credentials()

    if not verify_password(form_data.password, user.hashed_password):
        await _record_failed_login(db, request, status="invalid_credentials", user=user)
        raise _invalid_credentials()

    if user.deleted_at is not None:
        # Deleting already sets is_active False, so this branch is reached only
        # if the flag were cleared directly in SQL. Checked anyway: a deleted
        # account must never be a way in, whatever else was edited by hand.
        await _record_failed_login(db, request, status="account_deleted", user=user)
        raise HTTPException(status_code=403, detail="Account no longer exists")

    if not user.is_active:
        await _record_failed_login(db, request, status="account_disabled", user=user)
        raise HTTPException(status_code=403, detail="Account is disabled")

    await _record_login(db, user, request, method="password")
    return await _issue_session(db, user)


async def _find_login_account(db: AsyncSession, username: str) -> Optional[User]:
    """The account a sign-in names: an exact match, else the one case-insensitive match.

    Account creation already treats 'Admin' and 'admin' as the same name
    (_same_name), but sign-in used to match case-sensitively, so typing a
    username in a different case was refused with the same message as a wrong
    password. The exact match still wins; the case-insensitive one is used
    only when exactly one account has that name in any case, so two legacy
    accounts differing only by case are never guessed between.
    """
    exact = await db.scalar(select(User).where(User.username == username))
    if exact is not None:
        return exact
    lowered = username.lower()
    other = aliased(User)
    return await db.scalar(
        select(User).where(
            func.lower(User.username) == lowered,
            ~select(other.id)
            .where(func.lower(other.username) == lowered, other.id != User.id)
            .exists(),
        )
    )


def _invalid_credentials() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Incorrect username or password",
        headers={"WWW-Authenticate": "Bearer"},
    )


# Precomputed so the timing-equalising path in /token costs the same as a real
# verification without hashing a fresh value on every failed attempt.
_DUMMY_HASH = get_password_hash("dummy-password-for-constant-time-comparison")


@router.get("/me")
async def read_current_user(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    """Return the signed-in user, with their districts if the role is district-bound."""
    body = _public_user(user)
    if user.role in DISTRICT_SCOPED_ROLES:
        rows = (await db.execute(
            select(RegionGeometryStats.region_id, RegionGeometryStats.district, RegionGeometryStats.province)
            .join(OfficerDistrict, OfficerDistrict.region_id == RegionGeometryStats.region_id)
            .where(OfficerDistrict.user_id == user.id)
            .order_by(RegionGeometryStats.region_id)
        )).all()
        body["districts"] = [{"region_id": r, "district": d, "province": p} for r, d, p in rows]
    return body


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=256)


class LogoutRequest(BaseModel):
    refresh_token: Optional[str] = Field(default=None, max_length=256)


def _session_expired() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Your session has expired. Please sign in again.",
        headers={"WWW-Authenticate": "Bearer"},
    )


@router.post("/refresh")
async def refresh_session(payload: RefreshRequest, db: AsyncSession = Depends(get_db)):
    """Trade a refresh token for a new access token and a new refresh token.

    Single use: the presented row is deleted whatever the outcome, so a token
    copied off a machine stops working the moment its owner refreshes, and a
    refused one cannot be retried. The account is re-checked here because the
    refresh token outlives the access token's own is_active check by days.
    """
    row = await db.get(RefreshToken, hash_refresh_token(payload.refresh_token))
    if row is None:
        raise _session_expired()

    now = _utcnow()
    idle_cutoff = now - timedelta(minutes=settings.REFRESH_TOKEN_IDLE_MINUTES)
    expires_at, user_id = row.expires_at, row.user_id
    stale = expires_at <= now or row.last_used_at <= idle_cutoff
    await db.delete(row)

    user = None if stale else await db.get(User, user_id)
    if user is None or not user.is_active or user.deleted_at is not None:
        await db.commit()
        raise _session_expired()

    return await _issue_session(db, user, expires_at=expires_at)


@router.post("/logout")
async def logout(
    payload: Optional[LogoutRequest] = None, db: AsyncSession = Depends(get_db)
):
    """Revoke the session's refresh token.

    Needs no access token: holding the refresh token is the proof, and a
    sign-out whose access token has already lapsed must still revoke. The
    access token itself stays valid until it expires (at most
    ACCESS_TOKEN_EXPIRE_MINUTES); the client has already discarded it.
    """
    if payload is not None and payload.refresh_token:
        row = await db.get(RefreshToken, hash_refresh_token(payload.refresh_token))
        if row is not None:
            await db.delete(row)
            await db.commit()
    return {"message": "Logged out successfully"}


async def districts_by_user(db: AsyncSession, users: list[User]) -> dict[str, list[dict]]:
    """The assigned districts of the district-bound accounts among `users`."""
    ids = [u.id for u in users if u.role in DISTRICT_SCOPED_ROLES]
    if not ids:
        return {}
    out: dict[str, list[dict]] = {}
    for user_id, region_id, district, province in (await db.execute(
        select(OfficerDistrict.user_id, RegionGeometryStats.region_id,
               RegionGeometryStats.district, RegionGeometryStats.province)
        .join(RegionGeometryStats, RegionGeometryStats.region_id == OfficerDistrict.region_id)
        .where(OfficerDistrict.user_id.in_(ids))
        .order_by(RegionGeometryStats.district)
    )).all():
        out.setdefault(user_id, []).append({"region_id": region_id, "district": district, "province": province})
    return out


@router.get("/users")
async def list_users(
    include_deleted: bool = False,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Every account, for role management. Administrators only.

    Returns the same public projection as /me: never a password hash, never a
    Google subject id.

    Soft-deleted accounts are excluded unless `include_deleted` is set, which
    is what backs the "Deleted accounts" view and its Restore action.
    """
    statement = select(User).order_by(User.created_at)
    if not include_deleted:
        statement = statement.where(User.deleted_at.is_(None))
    users = (await db.execute(statement)).scalars().all()
    districts = await districts_by_user(db, users)
    # Only what THIS caller may actually grant, so the role dropdown cannot
    # offer a choice the server will refuse. super_admin is never offered: it
    # is seeded, not granted.
    grantable = (
        sorted(VALID_ROLES - {"super_admin"})
        if _admin.role == "super_admin"
        else sorted(ADMIN_GRANTABLE_ROLES)
    )
    # The create form's dropdown, in display order. Narrower than `roles`:
    # admin and viewer are not offered for new accounts, and super_admin is
    # never created over the API.
    creatable = list(CREATABLE_ROLES)
    return {
        "count": len(users),
        "roles": grantable,
        "create_roles": creatable,
        "actor_role": _admin.role,
        "users": [
            {
                **_public_user(u),
                "is_active": u.is_active,
                "created_at": u.created_at.isoformat() if u.created_at else None,
                "last_login_at": u.last_login_at.isoformat() if u.last_login_at else None,
                # How the account signs in. Not a credential: it says which of
                # the two flows applies, so an admin knows a Google account has
                # no password to reset.
                "auth_method": "google" if u.google_id else "password",
                "deleted_at": u.deleted_at.isoformat() if u.deleted_at else None,
                "districts": districts.get(u.id, []),
                # must_change_password comes from _public_user above; it used to
                # be repeated here, back when the projection omitted it.
            }
            for u in users
        ],
    }


@router.post("/users", status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: CreateUserRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Create an account for a colleague. Administrators only. Audited.

    Self-signup (POST /register) exists and always produces an unprivileged
    account. This is the provisioning path: the only way to create an account
    that already holds a role, without the two-step register-then-promote that
    requires the colleague to sign up first.

    A plain admin may only provision operators, users and viewers: creating a
    peer administrator is a super_admin decision, the same rule assign_role
    enforces. Without this, "admin cannot promote to admin" would be bypassable
    by simply creating a new admin account instead.
    """
    if _admin.role != "super_admin" and payload.role in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a super administrator may create an administrator account",
        )

    # Field officers and operators are district-bound: without a district an
    # officer has nothing to show and an operator's queue is empty. So the
    # account and its assignment are created together, or not at all. Other
    # roles are national, and accepting a district would leave an assignment
    # row nothing reads.
    district = None
    if payload.role in DISTRICT_SCOPED_ROLES:
        if payload.region_id is None:
            noun = "field officer" if payload.role == FIELD_OFFICER else "operator"
            raise HTTPException(
                status_code=422, detail=f"Assign a district to the {noun} account"
            )
        district = await db.get(RegionGeometryStats, payload.region_id)
        if district is None:
            raise HTTPException(
                status_code=422, detail=f"unknown district: {payload.region_id}"
            )
    elif payload.region_id is not None:
        raise HTTPException(
            status_code=422,
            detail="A district can only be assigned to a field officer or operator account",
        )

    clash = await db.scalar(
        select(User).where(
            or_(_same_name(User.username, payload.username), _same_name(User.email, payload.email))
        )
    )
    if clash is not None:
        which = "username" if clash.username.lower() == payload.username.lower() else "email"
        if clash.deleted_at is not None:
            # Only accounts deleted before deletion became permanent still hold
            # their names. Point at the one action that frees it.
            raise HTTPException(
                status_code=400,
                detail=(
                    f"An account deleted earlier still holds that {which}. Delete it "
                    "permanently from the deleted accounts view, then create this one."
                ),
            )
        raise HTTPException(status_code=400, detail=f"{which.capitalize()} already exists")

    user = User(
        # Set here rather than left to the column default, which is applied at
        # INSERT: the audit row and the district assignment below both need the
        # id before the flush.
        id=_new_uuid(),
        username=payload.username,
        email=payload.email,
        full_name=payload.full_name,
        # No password means a Google-only account: the row exists and is
        # authorised, and the first Google sign-in on this address claims it.
        hashed_password=(
            get_password_hash(payload.password) if payload.password else None
        ),
        role=payload.role,
        team=payload.team,
        # Explicit, not left to the column default: the default is applied by
        # the INSERT, so the response built from this object would otherwise
        # report is_active as null for the account it just created.
        is_active=True,
    )
    db.add(user)
    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.created",
            entity_type="user",
            entity_id=user.id,
            detail={
                "username": user.username,
                "email": user.email,
                "role": user.role,
                "team": user.team,
                "created_by": "admin_api",
                # Which sign-in method this account was provisioned for, so the
                # trail shows whether the admin handed out a password or
                # authorised a Google address.
                "sign_in": "password" if payload.password else "google",
                "region_id": payload.region_id,
            },
        )
    )
    if district is not None:
        # Flushed first so the assignment's foreign key finds the user row.
        try:
            await db.flush()
        except IntegrityError:
            await db.rollback()
            raise HTTPException(status_code=400, detail="Username or email already exists")
        db.add(
            OfficerDistrict(
                user_id=user.id,
                region_id=district.region_id,
                assigned_by=_admin.username,
                assigned_at=_utcnow(),
            )
        )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=400, detail="Username or email already exists")
    await db.refresh(user)
    body = {**_public_user(user), "is_active": user.is_active}
    if district is not None:
        body["districts"] = [
            {"region_id": district.region_id, "district": district.district,
             "province": district.province}
        ]
    return body


@router.put("/users/{user_id}/status")
async def set_user_status(
    user_id: str,
    payload: StatusRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Enable or disable an account. Administrators only. Audited.

    Disabling takes effect immediately rather than at the next sign-in:
    get_current_user re-reads the row on every request and rejects an inactive
    account, so an already-issued token stops working.
    """
    user = await db.get(User, user_id)
    if user is None or user.deleted_at is not None:
        # Deleted accounts are invisible to this endpoint; Restore first.
        raise HTTPException(status_code=404, detail="User not found")

    if user.id == _admin.id and not payload.is_active:
        # Not recoverable through the API: every path back in is require_admin.
        raise HTTPException(
            status_code=400, detail="You cannot disable your own account"
        )

    if user.role in ADMIN_ROLES and not _admin.role == "super_admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a super administrator may disable an administrator",
        )

    if user.role in ADMIN_ROLES and not payload.is_active:
        remaining = await db.scalar(
            select(func.count())
            .select_from(User)
            .where(
                User.role.in_(tuple(ADMIN_ROLES)),
                User.is_active.is_(True),
                User.deleted_at.is_(None),
                User.id != user_id,
            )
        )
        if not remaining:
            raise HTTPException(
                status_code=400,
                detail="This is the last active administrator; promote another first",
            )

    was_active = user.is_active
    user.is_active = payload.is_active
    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.status_change",
            entity_type="user",
            entity_id=user_id,
            detail={
                "username": user.username,
                "from_active": was_active,
                "to_active": payload.is_active,
            },
        )
    )
    await db.commit()
    await db.refresh(user)
    return {**_public_user(user), "is_active": user.is_active}


@router.put("/users/{user_id}/role")
async def assign_role(
    user_id: str,
    payload: RoleAssignmentRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Set a user's role and team. Administrators only. Audited.

    Enforces the role hierarchy. A plain admin manages operators, users and
    viewers; only a super_admin touches another administrator. The last
    administrator cannot be demoted at all — that mirrors the guard
    set_user_status already had, whose absence here meant the final admin could
    be demoted to viewer and lock every account out of the admin API
    permanently, recoverable only by re-running scripts/create_admin.py.
    """
    user = await db.get(User, user_id)
    if user is None or user.deleted_at is not None:
        raise HTTPException(status_code=404, detail="User not found")

    # Checked before the peer-administrator rule below, so demoting yourself
    # gets the reason that actually applies rather than the generic "only a
    # super administrator may change an administrator's role".
    if user.id == _admin.id and payload.role not in ADMIN_ROLES:
        # The frontend warned about this; the server did not enforce it.
        raise HTTPException(
            status_code=400, detail="You cannot remove your own administrator role"
        )

    if _admin.role != "super_admin":
        if payload.role in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a super administrator may grant the admin role",
            )
        if user.role in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a super administrator may change an administrator's role",
            )

    if user.role in ADMIN_ROLES and payload.role not in ADMIN_ROLES:
        remaining = await db.scalar(
            select(func.count())
            .select_from(User)
            .where(
                User.role.in_(tuple(ADMIN_ROLES)),
                User.is_active.is_(True),
                User.deleted_at.is_(None),
                User.id != user_id,
            )
        )
        if not remaining:
            raise HTTPException(
                status_code=400,
                detail="This is the last administrator; promote another first",
            )

    previous_role, previous_team = user.role, user.team
    user.role = payload.role
    user.team = payload.team

    # Leaving a district-bound role ends the district assignment: a row left
    # behind would silently grant those districts again if the account were
    # ever given that role once more (and an officer's districts must not
    # become an operator's, or the other way round).
    cleared: list[str] = []
    if previous_role in DISTRICT_SCOPED_ROLES and payload.role != previous_role:
        cleared = sorted((await db.execute(
            select(OfficerDistrict.region_id).where(OfficerDistrict.user_id == user_id)
        )).scalars().all())
        if cleared:
            await db.execute(delete(OfficerDistrict).where(OfficerDistrict.user_id == user_id))

    # Granting or removing a privilege is the action an audit trail exists for.
    # It was the only privileged mutation in the API that recorded nothing, which
    # made the audit log actively misleading about user administration.
    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.role_change",
            entity_type="user",
            entity_id=user_id,
            detail={
                "username": user.username,
                "from_role": previous_role,
                "to_role": payload.role,
                "from_team": previous_team,
                "to_team": payload.team,
                **({"cleared_districts": cleared} if cleared else {}),
            },
        )
    )
    await db.commit()
    await db.refresh(user)
    return _public_user(user)



# ============================================
# User administration: edit, delete, restore, reset password
# ============================================
#
# The hierarchy rules are the same ones assign_role enforces, factored into
# _assert_may_manage so edit, delete, restore and reset cannot drift apart
# from each other. Four endpoints each re-deriving "may this caller touch this
# account" is four chances to get it wrong.


def _assert_may_manage(actor: User, target: User) -> None:
    """Refuse unless `actor` outranks `target`.

    A super_admin manages everyone. A plain admin manages operators, users and
    viewers, and may not touch either administrative tier — otherwise the
    "an admin cannot promote to admin" rule is bypassable by editing an
    existing admin instead of creating one.
    """
    if actor.role == "super_admin":
        return
    if target.role in ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only a super administrator may manage an administrator account",
        )


async def _assert_not_last_administrator(
    db: AsyncSession, target: User, *, action: str
) -> None:
    """Refuse an action that would leave no active administrator at all.

    The lockout this prevents is unrecoverable through the API: every route
    back in is require_admin, so the only way out is shell access to re-run
    scripts/create_admin.py.
    """
    if target.role not in ADMIN_ROLES:
        return
    remaining = await db.scalar(
        select(func.count())
        .select_from(User)
        .where(
            User.role.in_(tuple(ADMIN_ROLES)),
            User.is_active.is_(True),
            User.deleted_at.is_(None),
            User.id != target.id,
        )
    )
    if not remaining:
        raise HTTPException(
            status_code=400,
            detail=f"This is the last administrator; promote another before {action}",
        )


class UpdateUserRequest(BaseModel):
    """Full edit of another account.

    Every field is optional: an omitted field is left alone, which is what
    lets the UI send only what actually changed.
    """

    model_config = ConfigDict(extra="forbid", str_max_length=512)

    username: Optional[str] = Field(
        default=None, min_length=3, max_length=50, pattern=USERNAME_PATTERN
    )
    email: Optional[EmailStr] = Field(default=None, max_length=254)
    full_name: Optional[str] = Field(default=None, max_length=255)
    role: Optional[str] = None
    team: Optional[str] = None

    @field_validator("username", "email", mode="before")
    @classmethod
    def _trim(cls, v):
        return _strip(v)

    @field_validator("email")
    @classmethod
    def _plausible_email_domain(cls, v: Optional[str]) -> Optional[str]:
        return validate_email_domain(v.lower()) if v else v

    @field_validator("username")
    @classmethod
    def _letters_and_digits(cls, v: Optional[str]) -> Optional[str]:
        return validate_new_username(v)

    @field_validator("full_name")
    @classmethod
    def _clean_full_name(cls, v: Optional[str]) -> Optional[str]:
        return validate_full_name(v)

    @field_validator("role")
    @classmethod
    def _known_role(cls, v: Optional[str]) -> Optional[str]:
        if v is None:
            return v
        if v == "super_admin":
            raise ValueError("super_admin is seeded and cannot be assigned over the API")
        if v not in VALID_ROLES:
            allowed = ", ".join(sorted(VALID_ROLES - {"super_admin"}))
            raise ValueError(f"role must be one of: {allowed}")
        return v

    @field_validator("team")
    @classmethod
    def _known_team(cls, v: Optional[str]) -> Optional[str]:
        if v not in (None, "") and v not in VALID_TEAMS:
            raise ValueError(f"team must be one of: {', '.join(sorted(VALID_TEAMS))}")
        return v or None


def _editable_fields(user: User) -> dict:
    return {
        "username": user.username,
        "email": user.email,
        "full_name": user.full_name,
        "role": user.role,
        "team": user.team,
    }


@router.put("/users/{user_id}")
async def update_user(
    user_id: str,
    payload: UpdateUserRequest,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Edit an account's details. Administrators only. Audited.

    A role change made here goes through exactly the guards assign_role
    applies. An edit form that could quietly set role="admin" would be a
    second, softer door to the same privilege.
    """
    user = await db.get(User, user_id)
    if user is None or user.deleted_at is not None:
        raise HTTPException(status_code=404, detail="User not found")

    _assert_may_manage(_admin, user)

    changing_role = payload.role is not None and payload.role != user.role
    if changing_role:
        if user.id == _admin.id:
            # Not even a super_admin edits their own role here. The only way
            # to lose the last administrator is to be allowed to do it.
            raise HTTPException(
                status_code=400, detail="You cannot change your own role"
            )
        if _admin.role != "super_admin" and payload.role in ADMIN_ROLES:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Only a super administrator may grant the admin role",
            )
        if payload.role not in ADMIN_ROLES:
            await _assert_not_last_administrator(db, user, action="demoting this one")

    if payload.username is not None and payload.username != user.username:
        clash = await db.scalar(
            select(User).where(_same_name(User.username, payload.username), User.id != user_id)
        )
        if clash is not None:
            raise HTTPException(status_code=400, detail="Username already exists")

    if payload.email is not None and payload.email != user.email:
        clash = await db.scalar(
            select(User).where(_same_name(User.email, payload.email), User.id != user_id)
        )
        if clash is not None:
            raise HTTPException(status_code=400, detail="Email already registered")

    before = _editable_fields(user)
    # exclude_unset so "field absent" and "field explicitly null" stay
    # distinguishable: clearing full_name is a real edit, omitting it is not.
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    after = _editable_fields(user)

    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.updated",
            entity_type="user",
            entity_id=user_id,
            detail={
                "username": user.username,
                # Only what actually moved, so the trail stays readable.
                "changed": {
                    key: {"from": before[key], "to": after[key]}
                    for key in before
                    if before[key] != after[key]
                },
            },
        )
    )
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=400, detail="Username or email already exists")
    await db.refresh(user)
    return {**_public_user(user), "is_active": user.is_active}


@router.delete("/users/{user_id}")
async def delete_user(
    user_id: str,
    reason: Optional[str] = Query(default=None, max_length=500),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Delete an account permanently. Administrators only. Audited.

    The account row is removed, and with it (by foreign key) its refresh
    tokens, district assignments, alert subscriptions, read markers and device
    tokens. Sign-in history keeps its rows with the account link cleared.
    Field reports keep the reporter's name as text. Access ends at once: the
    refresh tokens are gone and every access token is checked against the
    account row on each request, which no longer exists.

    The username and email are free to be used again. A new account created
    with them is a new row with a new id, and tokens of the old account do not
    open it (core/deps.token_matches_account).

    What remains is the audit entry, labelled USER DELETED, holding only what
    an administrator needs: former username, former id, role, districts, who
    deleted it, when and why. No password hash, token or email address.

    Also used to purge an account soft-deleted before deletion was permanent.
    """
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if user.id == _admin.id:
        raise HTTPException(status_code=400, detail="You cannot delete your own account")

    _assert_may_manage(_admin, user)
    if user.deleted_at is None:
        await _assert_not_last_administrator(db, user, action="deleting this one")

    districts = list(
        (await db.execute(
            select(OfficerDistrict.region_id).where(OfficerDistrict.user_id == user.id)
        )).scalars().all()
    )
    snapshot = {
        "event": "USER DELETED",
        "username": user.username,
        "previous_user_id": user.id,
        "role": user.role,
        "team": user.team,
        "districts": districts,
        "reason": (reason or "").strip() or None,
        "was_soft_deleted": user.deleted_at is not None,
        "permanent": True,
    }

    # exchange_codes is the one reference without ON DELETE; clear it first.
    await db.execute(delete(ExchangeCode).where(ExchangeCode.user_id == user.id))
    await db.delete(user)
    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.deleted",
            entity_type="user",
            entity_id=user_id,
            outcome="success",
            detail=snapshot,
        )
    )
    await db.commit()
    return {"status": "deleted", **snapshot}


@router.post("/users/{user_id}/restore")
async def restore_user(
    user_id: str,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Undo a soft delete. Administrators only. Audited.

    The account comes back disabled, not active. Restoring a record and
    handing back a working sign-in are separate decisions, and doing both
    because someone wanted to look at a deleted account would be the wrong
    default.
    """
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    if user.deleted_at is None:
        raise HTTPException(status_code=400, detail="Account is not deleted")

    _assert_may_manage(_admin, user)

    # Names are free once an account is deleted; restoring must not create a
    # second account with a name someone now uses.
    clash = await db.scalar(
        select(User).where(
            User.id != user.id,
            User.deleted_at.is_(None),
            or_(_same_name(User.username, user.username), _same_name(User.email, user.email)),
        )
    )
    if clash is not None:
        raise HTTPException(
            status_code=400,
            detail="Another account now uses this username or email; the old account cannot be restored.",
        )

    user.deleted_at = None
    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.restored",
            entity_type="user",
            entity_id=user_id,
            detail={
                "username": user.username,
                "role": user.role,
                # Stated explicitly so the trail does not imply sign-in was
                # handed back along with the record.
                "restored_disabled": True,
            },
        )
    )
    await db.commit()
    await db.refresh(user)
    return {**_public_user(user), "is_active": user.is_active, "deleted_at": None}


# Unambiguous characters only, same reasoning as the CAPTCHA alphabet: this
# value is read off one screen and typed into another, so I/1 and O/0 are a
# support call waiting to happen.
_TEMP_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"
_TEMP_PASSWORD_LENGTH = 16


def generate_temporary_password() -> str:
    """A random password that satisfies the complexity rule by construction.

    Rejection sampling rather than assembling one character per class and
    shuffling: the latter leaks structure (always exactly one digit, say), and
    at 16 characters from this alphabet a redraw is vanishingly rare.
    """
    while True:
        candidate = "".join(
            secrets.choice(_TEMP_PASSWORD_ALPHABET)
            for _ in range(_TEMP_PASSWORD_LENGTH)
        )
        try:
            validate_password_strength(candidate)
        except ValueError:
            continue
        return candidate


@router.post("/users/{user_id}/reset-password")
async def reset_user_password(
    user_id: str,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """Issue a one-time password for an account. Administrators only. Audited.

    The generated value is returned in this response and nowhere else: it is
    not emailed, not logged, and not recoverable afterwards. The administrator
    reads it once and hands it over directly.

    The account is then held to /auth/me, /auth/change-password and
    /auth/logout until it sets its own password, so a shared temporary value
    cannot quietly become the permanent one.
    """
    user = await db.get(User, user_id)
    if user is None or user.deleted_at is not None:
        raise HTTPException(status_code=404, detail="User not found")

    _assert_may_manage(_admin, user)

    if user.google_id and not user.hashed_password:
        # A Google account has no password to reset, and giving it one here
        # would silently convert it into a password account.
        raise HTTPException(
            status_code=400,
            detail="This account signs in with Google and has no password to reset",
        )

    temporary = generate_temporary_password()
    user.hashed_password = get_password_hash(temporary)
    user.must_change_password = True

    db.add(
        AuditLog(
            actor=_admin.username,
            actor_role=_admin.role,
            action="user.password_reset",
            entity_type="user",
            entity_id=user_id,
            # The password itself is never recorded — only that a reset
            # happened, by whom, and to which account.
            detail={"username": user.username, "must_change_password": True},
        )
    )
    await db.commit()
    return {
        "username": user.username,
        "temporary_password": temporary,
        "must_change_password": True,
        "message": (
            "Shown once. Give it to the account holder directly — they must "
            "set their own password before they can use the system."
        ),
    }


class ChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=password_policy.MIN_LENGTH, max_length=128)
    confirm_password: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _confirmation_and_change(self):
        if self.confirm_password is not None and self.confirm_password != self.new_password:
            raise ValueError("passwords do not match")
        return self

    @field_validator("new_password")
    @classmethod
    def _strong_enough(cls, v: str) -> str:
        return validate_password_strength(v)

    @field_validator("new_password")
    @classmethod
    def _within_bcrypt_limit(cls, v: str) -> str:
        if len(v.encode("utf-8")) > BCRYPT_MAX_BYTES:
            raise ValueError(
                f"password must be at most {BCRYPT_MAX_BYTES} bytes when "
                "UTF-8 encoded (non-ASCII characters use more than one byte)"
            )
        return v


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Set your own password. Reachable while must_change_password is set.

    The current password is required even here: the temporary value is what
    proves the person at the keyboard is the one it was handed to. Without
    that check, anyone holding a token from a shared machine could seize the
    account during the window before it is changed.
    """
    if not user.hashed_password:
        raise HTTPException(
            status_code=400,
            detail="This account signs in with Google and has no password",
        )
    if not verify_password(payload.current_password, user.hashed_password):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    if verify_password(payload.new_password, user.hashed_password):
        raise HTTPException(
            status_code=400, detail="The new password must differ from the current one"
        )

    try:
        password_policy.check_password(payload.new_password, user.username)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None

    user.hashed_password = get_password_hash(payload.new_password)
    user.must_change_password = False
    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="user.password_changed",
            entity_type="user",
            entity_id=user.id,
            detail={"username": user.username, "self_service": True},
        )
    )
    await db.commit()
    return {"message": "Password changed"}

# ============================================
# Google OAuth Authentication
# ============================================

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo"

_STATE_TTL_SECONDS = 300
_CODE_TTL_SECONDS = 60
_HTTP_TIMEOUT = httpx.Timeout(10.0)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _frontend_redirect(path: str, **params: str) -> RedirectResponse:
    base = settings.FRONTEND_URL.rstrip("/")
    query = f"?{urlencode(params)}" if params else ""
    return RedirectResponse(url=f"{base}{path}{query}")


@router.get("/google")
async def google_login(
    captcha_id: Optional[str] = None,
    captcha_answer: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
):
    """Redirect to Google's OAuth consent screen.

    Google sign-in is a sign-in path like any other, so it requires the same
    CAPTCHA as POST /auth/token. Verified before a state value is minted, so
    the OAuth round trip cannot be started without it. This is a full-page
    navigation, so a failed CAPTCHA redirects back with an error code rather
    than leaving the user on a JSON error page.
    """
    if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured")

    try:
        await captcha.verify_captcha(db, captcha_id, captcha_answer)
    except HTTPException:
        return _frontend_redirect("/auth/callback/", error="captcha_failed")

    await db.execute(delete(OAuthState).where(OAuthState.expires_at < _utcnow()))

    state = secrets.token_urlsafe(32)
    db.add(
        OAuthState(state=state, expires_at=_utcnow() + timedelta(seconds=_STATE_TTL_SECONDS))
    )
    await db.commit()

    params = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "access_type": "online",
        "prompt": "select_account",
        "state": state,
    }
    return RedirectResponse(url=f"{GOOGLE_AUTH_URL}?{urlencode(params)}")


@router.get("/google/callback")
async def google_callback(request: Request, db: AsyncSession = Depends(get_db)):
    """Handle Google's redirect: verify state, exchange the code, upsert the user."""
    if not settings.GOOGLE_CLIENT_ID or not settings.GOOGLE_CLIENT_SECRET:
        raise HTTPException(status_code=503, detail="Google OAuth is not configured")

    if oauth_error := request.query_params.get("error"):
        # Google's own error string is echoed back to the frontend, not raised,
        # so the user lands on a page rather than a JSON 400.
        return _frontend_redirect("/auth/callback/", error=oauth_error)

    code = request.query_params.get("code")
    state = request.query_params.get("state")
    if not code or not state:
        return _frontend_redirect("/auth/callback/", error="missing_code_or_state")

    state_row = await db.get(OAuthState, state)
    if state_row is None or state_row.expires_at < _utcnow():
        return _frontend_redirect("/auth/callback/", error="invalid_state")
    # Consumed immediately: a state value must never be replayable.
    await db.delete(state_row)
    await db.commit()

    try:
        async with httpx.AsyncClient(timeout=_HTTP_TIMEOUT) as client:
            token_resp = await client.post(
                GOOGLE_TOKEN_URL,
                data={
                    "code": code,
                    "client_id": settings.GOOGLE_CLIENT_ID,
                    "client_secret": settings.GOOGLE_CLIENT_SECRET,
                    "redirect_uri": settings.GOOGLE_REDIRECT_URI,
                    "grant_type": "authorization_code",
                },
            )
            if token_resp.status_code != 200:
                logger.warning("Google token exchange failed: %s", token_resp.status_code)
                return _frontend_redirect("/auth/callback/", error="token_exchange_failed")

            access_token = token_resp.json().get("access_token")
            if not access_token:
                return _frontend_redirect("/auth/callback/", error="token_exchange_failed")

            userinfo_resp = await client.get(
                GOOGLE_USERINFO_URL,
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if userinfo_resp.status_code != 200:
                return _frontend_redirect("/auth/callback/", error="profile_fetch_failed")
            userinfo = userinfo_resp.json()
    except httpx.HTTPError:
        logger.exception("Network failure talking to Google")
        return _frontend_redirect("/auth/callback/", error="google_unreachable")

    email = userinfo.get("email")
    verified = userinfo.get("verified_email", userinfo.get("email_verified"))
    if not email or not verified:
        return _frontend_redirect("/auth/callback/", error="email_not_verified")

    google_id = userinfo.get("id") or userinfo.get("sub")
    if not google_id:
        return _frontend_redirect("/auth/callback/", error="missing_google_id")

    # ------------------------------------------------------------------
    # Authorisation. Google has proven *who* this is; it has not established
    # that they may use GeoVision AI. That is this application's decision, and
    # it is made here, on the server, from the email Google verified — never
    # from anything the browser supplied.
    #
    # There is deliberately no account creation in this path. An account exists
    # only because an administrator created it (POST /auth/users), so "is this
    # email in the users table" *is* the admin-approval check.
    # ------------------------------------------------------------------
    try:
        existing = await db.scalar(select(User).where(User.email == email))
    except SQLAlchemyError:
        # Fail closed. An authorisation check that could not run has not
        # succeeded, and a database blip must never become an open door.
        logger.exception("Authorisation lookup failed during Google sign-in")
        return _frontend_redirect("/auth/callback/", error="authorization_unavailable")

    if existing is None:
        # Not provisioned. No row is created, no role is assigned, no session
        # is issued — the attempt leaves no trace in the users table at all.
        logger.warning("Google sign-in refused for unprovisioned address: %s", email)
        return _frontend_redirect("/auth/callback/", error="not_authorized")

    if not existing.is_active:
        # Access granted once and since revoked, or never enabled.
        logger.warning("Google sign-in refused for disabled account: %s", existing.username)
        return _frontend_redirect("/auth/callback/", error="access_revoked")

    if existing.google_id and existing.google_id != google_id:
        # The address is already claimed by a different Google identity.
        logger.warning(
            "Google sign-in refused: %s is linked to another Google identity",
            existing.username,
        )
        return _frontend_redirect("/auth/callback/", error="not_authorized")

    if not existing.google_id:
        if existing.hashed_password is not None:
            # A password account owns this address. Linking it on the strength
            # of the Google address alone would let whoever controls that
            # mailbox take the account over, so this stays refused.
            return _frontend_redirect(
                "/auth/callback/", error="account_exists_use_password"
            )
        # An administrator provisioned this account with no password, which in
        # this schema means exactly one thing: it is intended to be signed into
        # with Google (POST /auth/token refuses a password-less account). First
        # sign-in claims it by recording the Google subject id, so every later
        # sign-in is matched on the id rather than on the address.
        existing.google_id = google_id
        if not existing.full_name:
            existing.full_name = userinfo.get("name") or existing.full_name
        db.add(
            AuditLog(
                actor=existing.username,
                actor_role=existing.role,
                action="user.google_linked",
                entity_type="user",
                entity_id=existing.id,
                detail={"username": existing.username, "email": existing.email},
            )
        )

    user = existing

    await db.execute(delete(ExchangeCode).where(ExchangeCode.expires_at < _utcnow()))
    exchange_code = secrets.token_urlsafe(32)
    db.add(
        ExchangeCode(
            code=exchange_code,
            user_id=user.id,
            expires_at=_utcnow() + timedelta(seconds=_CODE_TTL_SECONDS),
        )
    )
    await db.commit()

    return _frontend_redirect("/auth/callback/", code=exchange_code)


# Google sign-in deliberately has no account-creation path.
#
# There was one here (_create_google_user): it minted an active account with
# the default role for any verified Google address, which meant possession of
# a Google account was sufficient to use the platform. Accounts are now
# provisioned only by an administrator through POST /auth/users, so the
# existence of the row is itself the approval. It is removed rather than left
# unused so it cannot be quietly re-wired into the callback.


class ExchangeRequest(BaseModel):
    code: str = Field(min_length=1, max_length=64)


@router.post("/google/exchange")
async def google_exchange(
    payload: ExchangeRequest, request: Request, db: AsyncSession = Depends(get_db)
):
    """One-time exchange of the short-lived callback code for an access token."""
    code_row = await db.get(ExchangeCode, payload.code)
    if code_row is None:
        raise HTTPException(status_code=400, detail="Invalid or expired code")

    expired = code_row.expires_at < _utcnow()
    user_id = code_row.user_id
    # Consumed whether or not it was still valid, so a code is never reusable.
    await db.delete(code_row)
    await db.commit()

    if expired:
        raise HTTPException(status_code=400, detail="Invalid or expired code")

    user = await db.get(User, user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=400, detail="Account is unavailable")

    await _record_login(db, user, request, method="google")
    return await _issue_session(db, user)
