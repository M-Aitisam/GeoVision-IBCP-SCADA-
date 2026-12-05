# packages/backend/scripts/create_admin.py
"""Create or promote an administrator account.

Why this exists
---------------
`POST /auth/register` is public self-signup and deliberately always creates a
`user` (see RegisterRequest in app/api/v1/endpoints/auth.py — accepting `role`
from the request body would let anyone mint themselves an administrator).
`PUT /auth/users/{id}/role` is the only way to change a role, and it is itself
`require_admin`. So the API cannot produce the *first* administrator: something
outside it has to. This is that something.

It is not a second authentication system. It writes one row to the same `users`
table `/auth/token` reads, hashing the password with the same
`app.core.security.get_password_hash` the register endpoint uses, so the account
signs in through the existing login page like any other.

The password is never a literal in this file, never defaulted, and never
printed. It comes from the ADMIN_PASSWORD environment variable or, failing that,
an interactive prompt that does not echo.

Usage
-----
    cd packages/backend
    ./venv/Scripts/python.exe -m scripts.create_admin --email admin@example.org

    # non-interactive (CI, container entrypoint):
    ADMIN_PASSWORD=... ./venv/Scripts/python.exe -m scripts.create_admin \
        --email admin@example.org --username admin

Re-running is safe. An existing account is promoted to the requested role and
its password is left alone unless --reset-password is given.
"""
from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys
from typing import Optional

from sqlalchemy import select

from app.api.v1.endpoints.auth import (
    VALID_ROLES,
    VALID_TEAMS,
    validate_password_strength,
)
from app.core.security import BCRYPT_MAX_BYTES, get_password_hash
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import AsyncSessionLocal, engine
from app.db.models import User

# Matches RegisterRequest.password, so an account made here cannot be one the
# API would have rejected.
MIN_PASSWORD_LENGTH = 12  # app.core.password_policy.MIN_LENGTH

# Recorded as the actor for the row this script writes. Not a username: no
# person performed it, and attributing it to one would be a lie in the audit
# trail. The audit viewer shows it verbatim.
BOOTSTRAP_ACTOR = "bootstrap:create_admin"


def _parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="create_admin",
        description="Create or promote an administrator account.",
    )
    parser.add_argument("--email", required=True, help="Account email address.")
    parser.add_argument(
        "--username",
        default=None,
        help="Login username. Defaults to the local part of the email.",
    )
    parser.add_argument("--full-name", default=None, help="Display name.")
    parser.add_argument(
        "--role",
        default="admin",
        choices=sorted(VALID_ROLES),
        help="Role to grant (default: admin).",
    )
    parser.add_argument(
        "--team",
        default=None,
        choices=sorted(VALID_TEAMS),
        help="Optional team assignment.",
    )
    parser.add_argument(
        "--reset-password",
        action="store_true",
        help="Also set a new password on an account that already exists.",
    )
    return parser.parse_args(argv)


def _read_password(*, confirm: bool) -> str:
    """Take the password from the environment, else prompt without echoing."""
    password = os.getenv("ADMIN_PASSWORD")
    source = "ADMIN_PASSWORD"

    if not password:
        if not sys.stdin.isatty():
            raise SystemExit(
                "No password available: set ADMIN_PASSWORD, or run this with a "
                "terminal attached so it can prompt."
            )
        source = "prompt"
        password = getpass.getpass("New admin password (not echoed): ")
        if confirm and password != getpass.getpass("Confirm password: "):
            raise SystemExit("Passwords did not match.")

    if len(password) < MIN_PASSWORD_LENGTH:
        raise SystemExit(
            f"Password from {source} is shorter than {MIN_PASSWORD_LENGTH} "
            "characters, which the register endpoint would also reject."
        )
    # bcrypt silently ignores everything past 72 bytes. Truncating without
    # saying so would mean a password whose tail does not matter.
    if len(password.encode("utf-8")) > BCRYPT_MAX_BYTES:
        raise SystemExit(
            f"Password from {source} exceeds bcrypt's {BCRYPT_MAX_BYTES}-byte "
            "limit; characters past it would be ignored."
        )
    # Same complexity rule the API enforces, imported rather than restated so
    # the two cannot drift apart.
    try:
        validate_password_strength(password)
    except ValueError as exc:
        raise SystemExit(f"Password from {source} is too weak: {exc}") from None
    return password


async def _run(args: argparse.Namespace) -> int:
    """Do the work and dispose of the engine inside the same event loop.

    Disposing from a second asyncio.run() closes connections that belong to the
    first loop, which raises "Event loop is closed" after the commit has already
    succeeded — a scary traceback on a run that worked.
    """
    try:
        return await _upsert(args)
    finally:
        await engine.dispose()


async def _upsert(args: argparse.Namespace) -> int:
    email = args.email.strip().lower()
    username = (args.username or email.split("@")[0]).strip()

    async with AsyncSessionLocal() as db:
        existing = await db.scalar(select(User).where(User.email == email))

        # A different account already holding the requested username would fail
        # the unique index on commit; say so plainly instead.
        clash = await db.scalar(select(User).where(User.username == username))
        if clash is not None and (existing is None or clash.id != existing.id):
            print(
                f"Username {username!r} already belongs to {clash.email}. "
                "Pass --username to choose another.",
                file=sys.stderr,
            )
            return 1

        if existing is None:
            password = _read_password(confirm=True)
            user = User(
                username=username,
                email=email,
                full_name=args.full_name or username,
                hashed_password=get_password_hash(password),
                role=args.role,
                team=args.team,
                is_active=True,
            )
            db.add(user)
            await db.flush()  # populates user.id for the audit row below
            action, previous_role = "user.created", None
        else:
            user = existing
            previous_role = user.role
            user.role = args.role
            if args.team is not None:
                user.team = args.team
            if not user.is_active:
                # An administrator who cannot sign in is not an administrator.
                user.is_active = True
            if args.reset_password:
                user.hashed_password = get_password_hash(_read_password(confirm=True))
            elif user.hashed_password is None:
                # Google-only account: /auth/token requires a hash, so without
                # one the promotion would appear to work and password sign-in
                # would still fail.
                print(
                    f"{email} has no password set (Google sign-in only). "
                    "Promoting the role; re-run with --reset-password to allow "
                    "password sign-in.",
                    file=sys.stderr,
                )
            action = "user.role_change"

        # The same action name the API writes, so a bootstrap promotion and one
        # made through /admin/users read identically in the audit log. Without
        # this the first grant of admin — the most consequential one — would be
        # the single privilege change with no record.
        db.add(
            AuditLog(
                actor=BOOTSTRAP_ACTOR,
                actor_role=None,
                action=action,
                entity_type="user",
                entity_id=user.id,
                detail={
                    "username": user.username,
                    "email": user.email,
                    "from_role": previous_role,
                    "to_role": user.role,
                    "to_team": user.team,
                    "password_set": bool(user.hashed_password),
                    "via": "scripts.create_admin",
                },
            )
        )
        await db.commit()

        verb = "Created" if previous_role is None else "Updated"
        print(f"{verb} {user.username} <{user.email}> role={user.role} team={user.team or '-'}")
        print("Sign in at the existing login page. Roles are carried in the JWT,")
        print("so an already-signed-in session must sign out and back in.")
    return 0


def main(argv: Optional[list[str]] = None) -> int:
    return asyncio.run(_run(_parse_args(argv)))


if __name__ == "__main__":
    raise SystemExit(main())
