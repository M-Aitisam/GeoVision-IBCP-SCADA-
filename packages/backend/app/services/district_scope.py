# packages/backend/app/services/district_scope.py
"""Which districts a signed-in user may see.

Field officers and operators are district-bound; administrators (and the
read-only roles) see the whole country. The assignment lives in
gv_officer_districts (user_id, region_id) for both district-bound roles, so
there is one table, one admin screen and one rule.

    scope is None        -> national, no filter
    scope == ("PK-1",)   -> only that district
    scope == ()          -> district-bound but unassigned: sees nothing

An unassigned operator deliberately sees nothing rather than everything: the
failure mode of a missing assignment must be an empty queue an administrator
notices, never a quiet leak of every district's reports.
"""
from __future__ import annotations

from typing import Any, Iterable, Optional

from fastapi import Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import FIELD_OFFICER, get_current_user
from app.databases.timestampdb.field import OfficerDistrict
from app.db.database import get_db
from app.db.models import User

OPERATOR = "operator"
DISTRICT_SCOPED_ROLES = frozenset({FIELD_OFFICER, OPERATOR})
#: How many districts each district-bound role may hold.
MAX_DISTRICTS = {FIELD_OFFICER: 20, OPERATOR: 1}
#: A region_id no district has, so an empty scope filters to nothing in SQL.
NO_DISTRICT = "__no_district__"

Scope = Optional[tuple[str, ...]]


async def assigned_region_ids(db: AsyncSession, user: User) -> list[str]:
    rows = await db.execute(
        select(OfficerDistrict.region_id).where(OfficerDistrict.user_id == user.id)
        .order_by(OfficerDistrict.region_id)
    )
    return [r[0] for r in rows.all()]


async def region_scope(db: AsyncSession, user: User) -> Scope:
    if user.role not in DISTRICT_SCOPED_ROLES:
        return None
    return tuple(await assigned_region_ids(db, user))


async def district_scope(db: AsyncSession = Depends(get_db),
                         user: User = Depends(get_current_user)) -> Scope:
    """FastAPI dependency. Name the parameter `scope`: response caches key on
    every non-user argument, so each district gets its own cached answer."""
    return await region_scope(db, user)


def in_scope(scope: Scope, region_id: Optional[str]) -> bool:
    return scope is None or (region_id is not None and region_id in scope)

def scope_clause(scope: Scope, column: Any):
    """A WHERE clause narrowing `column` to the scope, or None for national."""
    if scope is None:
        return None
    # Unresolved FastAPI dependency (e.g. cache warm-up calls with _user=None)
    if hasattr(scope, "dependency"):
        return column.in_((NO_DISTRICT,))
    return column.in_(scope or (NO_DISTRICT,))


def narrow(stmt: Any, scope: Scope, column: Any) -> Any:
    clause = scope_clause(scope, column)
    return stmt if clause is None else stmt.where(clause)


def require_in_scope(scope: Scope, region_id: Optional[str], what: str = "report") -> None:
    """404, not 403: a district-bound user learns nothing about other districts."""
    if not in_scope(scope, region_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=f"no such {what}")


def filter_rows(rows: Iterable[Any], scope: Scope, key: str = "region_id") -> list[Any]:
    rows = list(rows)
    if scope is None:
        return rows
    return [r for r in rows if getattr(r, key, None) in scope]
