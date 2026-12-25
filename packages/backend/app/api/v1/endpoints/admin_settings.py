"""Role → page visibility, and the page-key catalogue it is defined over.

This is the authority for which pages a role may reach. The sidebar hides what
a role cannot see and the client-side route guard refuses direct URLs, but
both read from here — a client is a convenience, never the boundary.

What is gateable, and what is not
---------------------------------
Most keys are real routes and get a route guard as well as a sidebar entry.
Four are sidebar entries that open a view *within* /geovision
(a query or a hash), so they have nothing of their own to guard: hiding them
removes the shortcut, and /geovision itself is governed by its own key. The
alternative — splitting /geovision into four routes so each anchor could be
guarded — would rebuild a working page to make a visibility toggle look
tidier.

The six ML Intelligence pages share ONE key, `admin.model_performance`. They
are one feature with one backend gate (`require_operator` on /ml/admin/*) and
one tab strip; an administrator who wants to withhold the model from a role
wants to withhold the model, not to permit Evaluation while hiding Training.
Six keys would offer 64 combinations, 62 of which are incoherent.

Field officers have a dashboard of their own (/officer), so the ``officer.*``
keys apply to that role only, and every other key applies to every role but
that one. A cell where the two do not meet is always false and cannot be
switched on. The officer's Overview and Profile have no key: a withheld page
redirects to Overview, so it must always be there.

`admin.settings` is deliberately absent. It is super_admin-only and super_admin
is not configurable, so the page that edits this policy can never be hidden by
it — otherwise one save could remove the only route back.
"""
from datetime import datetime, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import FIELD_OFFICER, get_current_user, require_super_admin
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import RolePagePermission, User

router = APIRouter()


# The role ladder, least privileged first. Mirrors ROLE_LADDER in
# packages/dashboard/src/lib/roles.ts and the require_* helpers in
# app/core/deps.py.
ROLE_LADDER = ("viewer", "user", "operator", "admin", "super_admin")

#: The roles a super_admin may configure. super_admin is excluded on purpose:
#: see the module docstring.
EDITABLE_ROLES = ("viewer", "user", "field_officer", "operator", "admin")


class PageKey(BaseModel):
    """One row of the settings matrix."""

    key: str
    label: str
    #: Sidebar grouping, so the matrix reads in the same order as the sidebar.
    group: str
    #: ``route`` keys are enforced by the route guard as well as the sidebar.
    #: ``sidebar`` keys open a view inside another route and have nothing of
    #: their own to guard.
    kind: str
    #: The lowest tier that reaches the page when nothing is configured. This
    #: is the gate the sidebar and ProtectedRoute already applied, so an empty
    #: table reproduces today's behaviour exactly.
    default_min_role: str


PAGE_KEYS: tuple[PageKey, ...] = (
    # --- Situation -------------------------------------------------------
    PageKey(key="dashboard", label="Home", group="Situation", kind="route", default_min_role="viewer"),
    PageKey(key="geovision", label="Map", group="Situation", kind="route", default_min_role="viewer"),
    PageKey(key="geovision.alerts", label="Alerts", group="Situation", kind="route", default_min_role="viewer"),
    # --- Analysis --------------------------------------------------------
    PageKey(key="geovision.risk_index", label="Districts", group="Analysis", kind="route", default_min_role="viewer"),
    PageKey(key="geovision.trends", label="Trends", group="Analysis", kind="route", default_min_role="viewer"),
    PageKey(key="predictions", label="Forecast", group="Analysis", kind="route", default_min_role="viewer"),
    # --- Operations ------------------------------------------------------
    PageKey(key="geovision.reports", label="Reports", group="Operations", kind="route", default_min_role="viewer"),
    PageKey(key="flood", label="Flood SCADA", group="Operations", kind="route", default_min_role="viewer"),
    PageKey(key="soil", label="Soil & Crop", group="Operations", kind="route", default_min_role="viewer"),
    PageKey(key="nav.district_map", label="District Map", group="Operations", kind="sidebar", default_min_role="viewer"),
    # --- Data ------------------------------------------------------------
    PageKey(key="nav.satellite", label="Satellite", group="Data", kind="sidebar", default_min_role="viewer"),
    PageKey(key="nav.pipeline", label="Data Pipeline", group="Data", kind="sidebar", default_min_role="operator"),
    PageKey(key="nav.status", label="System Status", group="Data", kind="sidebar", default_min_role="operator"),
    PageKey(key="admin.data_quality", label="Data quality", group="Data", kind="route", default_min_role="operator"),
    # --- Administration --------------------------------------------------
    PageKey(key="admin.overview", label="Admin dashboard", group="Administration", kind="route", default_min_role="operator"),
    PageKey(key="admin.users", label="Users", group="Administration", kind="route", default_min_role="admin"),
    PageKey(key="admin.alerts", label="Alert settings", group="Administration", kind="route", default_min_role="operator"),
    PageKey(key="admin.audit_logs", label="Activity log", group="Administration", kind="route", default_min_role="admin"),
    # Operator, as POST /field/{id}/review is require_operator.
    PageKey(key="admin.field_reports", label="Field reports", group="Administration", kind="route", default_min_role="operator"),
    PageKey(key="admin.field_operations", label="Inspections", group="Administration", kind="route", default_min_role="admin"),
    # --- ML Intelligence -------------------------------------------------
    PageKey(
        key="admin.model_performance",
        label="ML Intelligence",
        group="ML Intelligence",
        kind="route",
        default_min_role="operator",
    ),
    # --- Field officer dashboard -----------------------------------------
    *(
        PageKey(key=f"officer.{key}", label=label, group="Field officer", kind="route", default_min_role=FIELD_OFFICER)
        for key, label in (
            ("district", "My District"),
            ("map", "Risk Map"),
            ("explore", "Explore My District"),
            ("inspections", "My Inspections"),
            ("drought", "Drought Monitoring"),
            ("flood", "Flood Monitoring"),
            ("agriculture", "Agricultural Stress"),
            ("reports", "Field Reports"),
            ("incidents", "Incident Reporting"),
            ("alerts", "Alerts"),
        )
    ),
)

PAGE_KEYS_BY_KEY: Dict[str, PageKey] = {p.key: p for p in PAGE_KEYS}


def _rank(role: Optional[str]) -> int:
    try:
        return ROLE_LADDER.index((role or "").lower())
    except ValueError:
        return -1


def applies(role: str, page: PageKey) -> bool:
    """Officer pages exist for field officers only, and nothing else does."""
    return (role == FIELD_OFFICER) == (page.default_min_role == FIELD_OFFICER)


def default_allowed(role: str, page: PageKey) -> bool:
    """Whether `role` reaches `page` with nothing configured.

    By rank, not equality: an admin reaches an operator page, which is what
    require_operator already does on the server.
    """
    if FIELD_OFFICER in (role, page.default_min_role):
        return applies(role, page)
    return _rank(role) >= _rank(page.default_min_role)


def default_matrix() -> Dict[str, Dict[str, bool]]:
    return {
        role: {p.key: default_allowed(role, p) for p in PAGE_KEYS}
        for role in EDITABLE_ROLES
    }


async def _overrides(db: AsyncSession) -> Dict[str, Dict[str, bool]]:
    """The stored overrides, as {role: {page_key: allowed}}.

    Rows for keys that no longer exist are ignored rather than returned: a page
    removed from the catalogue leaves its rows behind, and surfacing them would
    put a phantom row in the matrix.
    """
    rows = (await db.execute(select(RolePagePermission))).scalars().all()
    out: Dict[str, Dict[str, bool]] = {}
    for row in rows:
        if row.page_key in PAGE_KEYS_BY_KEY and row.role in EDITABLE_ROLES:
            out.setdefault(row.role, {})[row.page_key] = row.allowed
    return out


async def effective_matrix(db: AsyncSession) -> Dict[str, Dict[str, bool]]:
    """Defaults with the stored overrides applied on top."""
    matrix = default_matrix()
    for role, pages in (await _overrides(db)).items():
        matrix[role].update(pages)
    return matrix


async def visible_page_keys(db: AsyncSession, role: Optional[str]) -> List[str]:
    """The page keys `role` may see.

    super_admin short-circuits to everything. That tier is not configurable,
    and a query that happened to return no rows for it would otherwise hide the
    whole console from the one account that exists to fix such a situation.
    """
    normalised = (role or "").lower()
    if normalised == "super_admin":
        return [p.key for p in PAGE_KEYS]
    if normalised not in EDITABLE_ROLES:
        # An unrecognised role satisfies nothing, which is the safe direction.
        return []
    matrix = await effective_matrix(db)
    return [p.key for p in PAGE_KEYS if matrix[normalised][p.key]]


# ---------------------------------------------------------------------------
# Responses
# ---------------------------------------------------------------------------


class RolePagesResponse(BaseModel):
    pages: List[PageKey]
    roles: List[str]
    #: The access in force now: defaults with overrides applied.
    permissions: Dict[str, Dict[str, bool]]
    #: What "Reset to defaults" restores. Sent so the client does not carry a
    #: second copy of the defaults that could drift from this module's.
    defaults: Dict[str, Dict[str, bool]]


class RolePagesUpdate(BaseModel):
    permissions: Dict[str, Dict[str, bool]] = Field(
        ..., description="{role: {page_key: allowed}}; every role and key must be known"
    )


@router.get("/role-pages", response_model=RolePagesResponse)
async def get_role_pages(
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_super_admin),
):
    return RolePagesResponse(
        pages=list(PAGE_KEYS),
        roles=list(EDITABLE_ROLES),
        permissions=await effective_matrix(db),
        defaults=default_matrix(),
    )


@router.get("/my-pages")
async def get_my_pages(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The caller's own visible page keys.

    Separate from /role-pages, which is super_admin-only: every signed-in
    account needs its own list to render a sidebar, and none but a super_admin
    may see the policy for other roles.
    """
    return {"role": user.role, "pages": await visible_page_keys(db, user.role)}


@router.put("/role-pages", response_model=RolePagesResponse)
async def put_role_pages(
    payload: RolePagesUpdate,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(require_super_admin),
):
    """Replace the stored policy with `payload.permissions`.

    The whole matrix is sent and the whole matrix is replaced, so a cell the
    client did not mention is an error rather than a silent keep — a partial
    save against a stale matrix would otherwise reinstate whatever that client
    last saw.

    Only cells that differ from the default are written. "Reset to defaults" is
    therefore an ordinary save of the default matrix, which clears every row,
    and a page added in a later release inherits its default rather than
    arriving hidden from everyone.
    """
    unknown_roles = sorted(set(payload.permissions) - set(EDITABLE_ROLES))
    if unknown_roles:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Not configurable: {', '.join(unknown_roles)}. "
                f"Configurable roles are: {', '.join(EDITABLE_ROLES)}."
            ),
        )
    missing_roles = sorted(set(EDITABLE_ROLES) - set(payload.permissions))
    if missing_roles:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Missing roles: {', '.join(missing_roles)}",
        )

    for role, pages in payload.permissions.items():
        unknown_keys = sorted(set(pages) - set(PAGE_KEYS_BY_KEY))
        if unknown_keys:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unknown page keys for {role}: {', '.join(unknown_keys)}",
            )
        missing_keys = sorted(set(PAGE_KEYS_BY_KEY) - set(pages))
        if missing_keys:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Missing page keys for {role}: {', '.join(missing_keys)}",
            )

        impossible = sorted(k for k, on in pages.items() if on and not applies(role, PAGE_KEYS_BY_KEY[k]))
        if impossible:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"These pages do not exist for {role}: {', '.join(impossible)}",
            )

    before = await effective_matrix(db)

    # Replace rather than merge: computed against the defaults, so the table
    # holds only the deliberate exceptions.
    await db.execute(delete(RolePagePermission))
    now = datetime.now(timezone.utc)
    changed: List[dict] = []
    for role in EDITABLE_ROLES:
        for page in PAGE_KEYS:
            allowed = bool(payload.permissions[role][page.key])
            if allowed != default_allowed(role, page):
                db.add(
                    RolePagePermission(
                        role=role,
                        page_key=page.key,
                        allowed=allowed,
                        updated_at=now,
                        updated_by=admin.username,
                    )
                )
            if allowed != before[role][page.key]:
                changed.append({"role": role, "page_key": page.key, "allowed": allowed})

    db.add(
        AuditLog(
            actor=admin.username,
            actor_role=admin.role,
            action="settings.role_pages_updated",
            entity_type="role_page_permissions",
            detail={
                # The diff, not the whole matrix: an audit entry that restates
                # every cell on every save buries what actually changed.
                "changes": changed,
                "change_count": len(changed),
                # True whenever the saved matrix is the default one, which is
                # what the Reset button sends. Recorded because "restored the
                # defaults" is a different act from "switched twelve cells
                # off", even when the resulting diff is identical.
                "reset_to_defaults": all(
                    payload.permissions[r][p.key] == default_allowed(r, p)
                    for r in EDITABLE_ROLES
                    for p in PAGE_KEYS
                ),
            },
        )
    )
    await db.commit()

    return RolePagesResponse(
        pages=list(PAGE_KEYS),
        roles=list(EDITABLE_ROLES),
        permissions=await effective_matrix(db),
        defaults=default_matrix(),
    )
