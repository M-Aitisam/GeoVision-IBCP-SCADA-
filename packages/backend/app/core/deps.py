# packages/backend/app/core/deps.py
"""Shared FastAPI dependencies.

The reusable current-user dependency lives here rather than inside the auth
router, so every other router can depend on it without importing endpoint
modules (which would be circular). Its absence was why the flood, soil and
geovision routers had no authentication at all.
"""
from typing import Callable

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


#: The field officer role. Officers work one or more assigned districts and
#: reach the API only through the district-scoped /officer routes.
FIELD_OFFICER = "field_officer"

API_PREFIX = "/api/v1"
#: Everything a field officer may call outside /officer: who am I, sign out.
#: Every other route (admin, user management, the national map, ingestion,
#: ML administration, alert actions, ...) answers 403 to an officer. This is
#: deny-by-default on purpose: a route added later is closed to officers
#: until someone decides otherwise, rather than open until someone notices.
FIELD_OFFICER_PATHS = ("/auth/me", "/auth/logout")
FIELD_OFFICER_PREFIX = "/officer"


def field_officer_may_call(path: str) -> bool:
    """True when a field officer's token may be used on this request path."""
    if path.startswith(API_PREFIX):
        path = path[len(API_PREFIX):]
    path = path.rstrip("/") or "/"
    return (
        path in FIELD_OFFICER_PATHS
        or path == FIELD_OFFICER_PREFIX
        or path.startswith(FIELD_OFFICER_PREFIX + "/")
    )


async def get_current_user(
    request: Request,
    token: str = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> User:
    """Resolve the bearer token to a live, active user row.

    The database lookup is deliberate: a token alone is not proof of a usable
    account, since the user may have been deactivated or deleted after the
    token was issued.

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
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled"
        )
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
