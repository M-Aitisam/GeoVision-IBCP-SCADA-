# packages/backend/app/core/deps.py
"""Shared FastAPI dependencies.

The reusable current-user dependency lives here rather than inside the auth
router, so every other router can depend on it without importing endpoint
modules (which would be circular). Its absence was why the flood, soil and
geovision routers had no authentication at all.
"""
import re
from typing import Callable

from datetime import timezone
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from slowapi import Limiter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import decode_access_token
from app.db.database import get_db
from app.db.models import User

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/token")


def rate_limit_key(request: Request) -> str:
    """Per-caller key for the throttle.

    slowapi's get_remote_address returns the socket peer, which behind Vercel
    is the proxy — every user in the world would share one bucket and lock each
    other out. The forwarded headers the platform sets are used instead, same
    precedence as the audit log's _client_ip.
    """
    for header in ("x-real-ip", "x-forwarded-for"):
        value = request.headers.get(header)
        if value:
            first = value.split(",")[0].strip()
            if first:
                return first
    return request.client.host if request.client else "unknown"


# In-memory storage: the counter resets whenever a serverless instance is
# recycled, so this is a real control locally and a best-effort one on Vercel.
# Making it durable needs Redis, which is out of scope here; the CAPTCHA
# remains the brute-force control that does not depend on process lifetime.
limiter = Limiter(key_func=rate_limit_key, enabled=settings.RATE_LIMIT_ENABLED)

CREDENTIALS_EXCEPTION = HTTPException(
    status_code=status.HTTP_401_UNAUTHORIZED,
    detail="Could not validate credentials",
    headers={"WWW-Authenticate": "Bearer"},
)


# While an account is holding a temporary password, these are the only paths
# it may reach. /auth/me is included because the dashboard cannot render the
# change-password screen without first loading the session, and /auth/logout
# because refusing to let someone sign out of a half-usable session would be
# perverse.
PASSWORD_CHANGE_ALLOWED_PATHS = frozenset(
    {
        "/api/v1/auth/me",
        "/api/v1/auth/change-password",
        "/api/v1/auth/logout",
    }
)

PASSWORD_CHANGE_REQUIRED = HTTPException(
    status_code=status.HTTP_403_FORBIDDEN,
    detail=(
        "Your password was reset by an administrator. Set a new password "
        "before continuing."
    ),
)

#: The field officer role. Officers work one or more assigned districts and
#: reach the API only through the district-scoped /officer routes.
FIELD_OFFICER = "field_officer"

API_PREFIX = "/api/v1"
#: Everything a field officer may call outside /officer: who am I, sign out,
#: and change password (without it, an officer whose password an admin reset
#: could never clear must_change_password), and which of their own pages the
#: sidebar should list. Every other route (admin, user
#: management, the national map, ingestion, ML administration, alert
#: actions, ...) answers 403 to an officer. This is
#: deny-by-default on purpose: a route added later is closed to officers
#: until someone decides otherwise, rather than open until someone notices.
FIELD_OFFICER_PATHS = ("/auth/me", "/auth/logout", "/auth/change-password", "/admin/settings/my-pages")
FIELD_OFFICER_PREFIX = "/officer"
#: The one /field route open to officers: photo analysis on their own report
#: (the handler is officer.analyze_photo, which checks the author).
_FIELD_OFFICER_PHOTO_ANALYSIS = re.compile(r"/field/reports/[^/]+/analyze-photo")
#: The mobile app's push set-up: the caller's own device and preferences only.
_FIELD_OFFICER_PUSH = re.compile(r"/notifications/(subscription|devices(/[^/]+)?)")


def field_officer_may_call(path: str) -> bool:
    """True when a field officer's token may be used on this request path."""
    if path.startswith(API_PREFIX):
        path = path[len(API_PREFIX):]
    path = path.rstrip("/") or "/"
    return (
        path in FIELD_OFFICER_PATHS
        or path == FIELD_OFFICER_PREFIX
        or path.startswith(FIELD_OFFICER_PREFIX + "/")
        or _FIELD_OFFICER_PHOTO_ANALYSIS.fullmatch(path) is not None
        or _FIELD_OFFICER_PUSH.fullmatch(path) is not None
    )


def token_matches_account(payload: dict, user: User) -> bool:
    """True when the token was issued to this account row, not just this name.

    A deleted account is removed for good and its username may be registered
    again. Without this, a still-valid token of the old account (looked up by
    username) would open the new one. Tokens carry the account id as "uid";
    a token without one (issued before uid was added) is accepted only if it
    was issued after the account was created.
    """
    uid = payload.get("uid")
    if uid is not None:
        return uid == user.id
    iat = payload.get("iat")
    created = getattr(user, "created_at", None)
    if iat is None or created is None:
        return True
    if created.tzinfo is None:
        created = created.replace(tzinfo=timezone.utc)
    return float(iat) >= created.timestamp() - 1


async def get_current_user(
    request: Request,
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Resolve the bearer token to a live, active user row.

    The database lookup is deliberate: a token alone is not proof of a usable
    account, since the user may have been deactivated or deleted after the
    token was issued.

    A soft-deleted account needs no check of its own here: deleting sets
    is_active False, so it is refused by the same branch that refuses a
    disabled one.

    A field officer is confined to the /officer routes here, in the one
    dependency every authenticated route shares, so hiding links in the
    dashboard is never what keeps an officer out of the national views.
    """
    try:
        payload = decode_access_token(token)
    except jwt.PyJWTError:
        raise CREDENTIALS_EXCEPTION from None

    username = payload.get("sub")
    if not username:
        raise CREDENTIALS_EXCEPTION

    user = await db.scalar(select(User).where(User.username == username))
    if user is None:
        raise CREDENTIALS_EXCEPTION
    if not token_matches_account(payload, user):
        raise CREDENTIALS_EXCEPTION
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled"
        )

    # Enforced centrally rather than per-router: a temporary password that only
    # gates the routes someone remembered to decorate is not a gate at all.
    if user.must_change_password:
        path = request.url.path.rstrip("/") or "/"
        if path not in PASSWORD_CHANGE_ALLOWED_PATHS:
            raise PASSWORD_CHANGE_REQUIRED

    if user.role == FIELD_OFFICER and not field_officer_may_call(request.url.path):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Field officer accounts can only use the field officer dashboard",
        )
    return user


def require_roles(*roles: str) -> Callable:
    """Dependency factory gating an endpoint on the caller's role.

    Used for actuation endpoints (barrage gates, drainage pumps), where being
    signed in is not by itself sufficient authority.
    """
    allowed = set(roles)

    async def _check(user: User = Depends(get_current_user)) -> User:
        if user.role not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Requires one of these roles: {', '.join(sorted(allowed))}",
            )
        return user

    return _check


# super_admin is the tier above admin and must reach everything an admin can,
# otherwise the seeded recovery account would be locked out of the very routes
# it exists to recover.
require_operator = require_roles("super_admin", "admin", "operator")
require_admin = require_roles("super_admin", "admin")
require_super_admin = require_roles("super_admin")
require_field_officer = require_roles(FIELD_OFFICER)
