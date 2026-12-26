# packages/backend/app/api/v1/endpoints/field_reports.py
"""Field verification (§20) and the alert lifecycle (§18/§28).

Backend support for ground truth. The Flutter client is future work; these
endpoints exist now so that when it arrives the loop closes without a schema
change, and so a satellite-derived detection can be contradicted by someone who
was actually standing there.

A REJECTED report is the most valuable thing in this file. It is the only
mechanism by which the system can learn that a detection rule is wrong — an
automated pipeline with no path for "you got this wrong" cannot be corrected.
"""
import uuid
from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.events import (
    ALERT_ACKNOWLEDGED,
    ALERT_CONFIRMED,
    ALERT_DISMISSED,
    ALERT_INVESTIGATING,
    ALERT_RESOLVED,
    ALERT_TRANSITIONS,
    _report_json,
)
from app.api.v1.endpoints.officer import (
    STATUS_MESSAGE, analyze_photo, attachment_counts, mark_reports_read, report_history,
)
from app.core.cache import ALERTS_PREFIX, invalidate
from app.core.deps import get_current_user, require_operator
from app.databases.timestampdb.events import AlertHistory, FieldReport, HazardEvent, RegionGeometryStats
from app.databases.timestampdb.field import (
    AlertRead, FieldReportDocument, FieldReportPhoto, FieldReportRead, OfficerDistrict,
)
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.databases.timestampdb.models import utcnow
from app.db.database import get_db
from app.db.models import User
from app.intelligence.analytics_service import live_alert_clause
from app.services import field_alerts
from app.services.notifications.service import push_to_user
from app.services.district_scope import Scope, district_scope, narrow, require_in_scope, scope_clause
from app.services import report_workflow as workflow

router = APIRouter()

#: The field officer's own handler, so both paths share its checks.
router.add_api_route("/reports/{report_id}/analyze-photo", analyze_photo, methods=["POST"], status_code=201)

#: Kept for importers; the workflow module owns the states.
VERIFICATION_STATES = workflow.STATES


# ---------------------------------------------------------------------------
# Field reports
# ---------------------------------------------------------------------------


class CreateFieldReport(BaseModel):
    region_id: str = Field(..., max_length=64)
    observation: str = Field(..., min_length=3, max_length=4000)
    alert_id: Optional[str] = Field(default=None, max_length=64)
    event_id: Optional[str] = Field(default=None, max_length=48)
    hazard_type: Optional[str] = Field(default=None, max_length=32)
    severity: Optional[str] = Field(default=None, max_length=24)
    notes: Optional[str] = Field(default=None, max_length=4000)
    photo_reference: Optional[str] = Field(default=None, max_length=512)
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    @field_validator("latitude")
    @classmethod
    def _valid_latitude(cls, v: Optional[float]) -> Optional[float]:
        if v is not None and not -90.0 <= v <= 90.0:
            raise ValueError("latitude must be between -90 and 90")
        return v

    @field_validator("longitude")
    @classmethod
    def _valid_longitude(cls, v: Optional[float]) -> Optional[float]:
        if v is not None and not -180.0 <= v <= 180.0:
            raise ValueError("longitude must be between -180 and 180")
        return v


@router.post("", status_code=201)
async def submit_report(
    request: CreateFieldReport,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Submit a ground observation.

    Any signed-in user may submit — a field officer is not an operator, and
    requiring elevated privilege to report what you can see would defeat the
    purpose. Reviewing a report is operator-gated; submitting one is not.
    """
    if request.event_id:
        exists = await db.scalar(
            select(func.count()).select_from(HazardEvent).where(
                HazardEvent.event_id == request.event_id
            )
        )
        if not exists:
            raise HTTPException(status_code=404, detail=f"no event {request.event_id!r}")

    report = FieldReport(
        report_id=f"FR-{datetime.now(timezone.utc):%Y%m%d}-{uuid.uuid4().hex[:8]}",
        alert_id=request.alert_id,
        event_id=request.event_id,
        region_id=request.region_id,
        reported_by=user.username,
        latitude=request.latitude,
        longitude=request.longitude,
        hazard_type=request.hazard_type,
        observation=request.observation,
        severity=request.severity,
        notes=request.notes,
        photo_reference=request.photo_reference,
        verification_status=workflow.PENDING_OPERATOR,
        last_action="submit",
    )
    db.add(report)
    db.add(
        AuditLog(
            actor=user.username, actor_role=user.role, action="field_report.submit",
            entity_type="field_report", entity_id=report.report_id,
            detail={"region_id": request.region_id, "event_id": request.event_id},
        )
    )
    await db.commit()
    return {"status": "success", "report": _report_json(report)}


@router.get("")
async def list_reports(
    status: Optional[str] = Query(None, max_length=200, description="one state, or several comma-separated"),
    region_id: Optional[str] = Query(None),
    event_id: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
    scope: Scope = Depends(district_scope),
):
    # An operator's queue holds only their district's reports.
    stmt = narrow(select(FieldReport), scope, FieldReport.region_id)
    if status:
        wanted = [s.strip() for s in status.split(",") if s.strip()]
        unknown = [s for s in wanted if s not in workflow.STATES]
        if unknown:
            raise HTTPException(status_code=422, detail=f"unknown status {unknown}; one of {list(workflow.STATES)}")
        stmt = stmt.where(FieldReport.verification_status.in_(wanted))
    if region_id:
        stmt = stmt.where(FieldReport.region_id == region_id)
    if event_id:
        stmt = stmt.where(FieldReport.event_id == event_id)

    rows = (
        await db.execute(stmt.order_by(desc(FieldReport.reported_at)).limit(limit))
    ).scalars().all()

    places: dict[str, tuple[Optional[str], Optional[str]]] = {}
    ids = [r.report_id for r in rows]
    photo_counts = await attachment_counts(db, FieldReportPhoto, ids)
    document_counts = await attachment_counts(db, FieldReportDocument, ids)
    if rows:
        places = {region: (district, province) for region, district, province in (await db.execute(
            select(RegionGeometryStats.region_id, RegionGeometryStats.district, RegionGeometryStats.province)
            .where(RegionGeometryStats.region_id.in_({r.region_id for r in rows}))
        )).all()}

    return {
        "status": "success",
        "data_source": "timestampdb" if rows else "no_data",
        "count": len(rows),
        "reports": [
            {**_report_json(r),
             "district": places.get(r.region_id, (None, None))[0],
             "province": places.get(r.region_id, (None, None))[1],
             "photo_count": photo_counts.get(r.report_id, 0),
             "document_count": document_counts.get(r.report_id, 0)}
            for r in rows
        ],
        "verification_states": list(workflow.STATES),
        "detail": None if rows else "no field reports submitted yet",
    }


# ---------------------------------------------------------------------------
# Notifications: what is waiting for this reviewer
# ---------------------------------------------------------------------------

NOTIFICATION_LIMIT = 50


def _notification_filter(role: Optional[str], username: str = ""):
    """Which reports notify this role, or None for a role nothing is routed to.

    Operators hear about every report waiting for review, except one given to
    a colleague, and about one under review that was given to them.
    Administrators hear about new reports and escalations.
    """
    if role == workflow.OPERATOR:
        mine = FieldReport.assigned_to == username
        return or_(
            (FieldReport.verification_status == workflow.PENDING_OPERATOR)
            & or_(FieldReport.assigned_to.is_(None), mine),
            (FieldReport.verification_status == workflow.IN_REVIEW) & mine,
        )
    if role in workflow.ADMIN_ROLES:
        return FieldReport.verification_status.in_((workflow.PENDING_OPERATOR, workflow.ESCALATED))
    return None


def _notification_stamp(report: FieldReport, username: str) -> Optional[datetime]:
    """When this became news for this user: its last move, or being given to them."""
    moved = report.updated_at or report.reported_at
    if report.assigned_to != username or report.assigned_at is None:
        return moved
    # Under review, the moves since then are the operator's own.
    if report.verification_status == workflow.IN_REVIEW or moved is None:
        return report.assigned_at
    return max(moved, report.assigned_at)


def _notification_message(report: FieldReport, district: Optional[str], username: str = "") -> str:
    where = district or report.region_id
    severity = (report.severity or "").strip().capitalize()
    what = CATEGORY_NOUN.get(report.category or "", None) or (
        (report.hazard_type or "field").replace("_", " ").capitalize()
    )
    kind = "Incident" if report.report_kind == "incident" else "Report"
    lead = f"{severity} Severity {what} {kind}".strip() if severity else f"{what} {kind}"
    if report.verification_status == workflow.ESCALATED:
        return f"Escalated: {lead} in {where}"
    if username and report.assigned_to == username:
        return f"Assigned to you: {lead} in {where}"
    if report.last_action == "return":
        return f"Returned by admin: {lead} in {where}"
    if report.last_action == "edit":
        return f"Updated by the officer: {lead} in {where}"
    return f"New {lead} in {where}"


#: Category -> the noun used in a notification ("New High Severity Flood Report").
CATEGORY_NOUN = {
    "flood_observation": "Flood",
    "drought_conditions": "Drought",
    "crop_damage": "Crop Damage",
    "agricultural_stress": "Agricultural Stress",
    "infrastructure_damage": "Infrastructure Damage",
    "other_environmental": "Environmental",
}


def _scope_where(scope: Scope) -> list:
    """WHERE clauses (zero or one) narrowing reports to the caller's districts."""
    clause = scope_clause(scope, FieldReport.region_id)
    return [] if clause is None else [clause]


async def _districts(db: AsyncSession, region_ids: list[str]) -> dict[str, str]:
    if not region_ids:
        return {}
    rows = (await db.execute(
        select(RegionGeometryStats.region_id, RegionGeometryStats.district)
        .where(RegionGeometryStats.region_id.in_(region_ids))
    )).all()
    return {r: d for r, d in rows if d}


async def _alert_notifications(db: AsyncSession, user: User, scope: Scope) -> list[dict[str, Any]]:
    """Live alerts, newest first, with this user's read state."""
    rows = (await db.execute(
        narrow(select(Alert, AlertRead.read_at), scope, Alert.region_id)
        .outerjoin(AlertRead, (AlertRead.alert_id == Alert.alert_id) & (AlertRead.user_id == user.id))
        .where(live_alert_clause(utcnow()))
        .order_by(desc(Alert.created_at)).limit(NOTIFICATION_LIMIT)
    )).all()
    return [{
        "alert_id": a.alert_id, "hazard": a.hazard, "severity": a.severity,
        "district": a.region_name or a.district or a.region_id,
        "created_at": a.created_at.isoformat() if a.created_at else None,
        "read": read_at is not None,
    } for a, read_at in rows]


@router.get("/notifications")
async def notifications(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    scope: Scope = Depends(district_scope),
):
    """The top-bar bell: reports waiting for this reviewer and live alerts, with unread state.

    An operator's bell rings only for their own district. A role that reviews
    nothing gets the alerts alone.

    A report counts as unread until this user opens it, and becomes unread
    again when it moves (for example when an administrator returns it),
    because every move updates updated_at. `pending` is the size of this
    reviewer's queue, read or not.
    """
    alerts = await _alert_notifications(db, user, scope)
    out = {
        "role": user.role, "unread": 0, "count": 0, "items": [], "pending": 0,
        "alerts": alerts, "unread_alerts": sum(not a["read"] for a in alerts),
    }
    condition = _notification_filter(user.role, user.username)
    if condition is None:
        return out
    rows = (await db.execute(
        select(FieldReport, FieldReportRead.read_at)
        .outerjoin(
            FieldReportRead,
            (FieldReportRead.report_id == FieldReport.report_id) & (FieldReportRead.user_id == user.id),
        )
        .where(condition)
        .where(*_scope_where(scope))
        .order_by(desc(func.greatest(FieldReport.updated_at, FieldReport.assigned_at)))
        .limit(NOTIFICATION_LIMIT)
    )).all()
    names = await _districts(db, list({r.region_id for r, _ in rows}))
    items = []
    for report, read_at in rows:
        stamp = _notification_stamp(report, user.username)
        unread = read_at is None or (stamp is not None and read_at < stamp)
        items.append({
            "report_id": report.report_id,
            "message": _notification_message(report, names.get(report.region_id), user.username),
            "title": report.title,
            "severity": report.severity,
            "category": report.category,
            "hazard_type": report.hazard_type,
            "region_id": report.region_id,
            "district": names.get(report.region_id),
            "status": report.verification_status,
            "reported_by": report.reported_by,
            "reported_at": report.reported_at.isoformat() if report.reported_at else None,
            "updated_at": stamp.isoformat() if stamp else None,
            "read": not unread,
        })
    waiting = workflow.PENDING_OPERATOR if user.role == workflow.OPERATOR else workflow.ESCALATED
    pending = await db.scalar(
        select(func.count()).select_from(FieldReport)
        .where(FieldReport.verification_status == waiting).where(*_scope_where(scope))
    )
    return {**out, "unread": sum(not i["read"] for i in items), "count": len(items), "items": items,
            "pending": pending or 0}


async def _mark_alerts_read(db: AsyncSession, user: User, alert_ids: list[str]) -> int:
    if not alert_ids:
        return 0
    seen = set((await db.execute(
        select(AlertRead.alert_id).where(AlertRead.user_id == user.id, AlertRead.alert_id.in_(alert_ids))
    )).scalars().all())
    new = [a for a in alert_ids if a not in seen]
    db.add_all([AlertRead(user_id=user.id, alert_id=a, read_at=utcnow()) for a in new])
    await db.commit()
    return len(new)


@router.post("/notifications/read-all")
async def mark_all_notifications_read(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    scope: Scope = Depends(district_scope),
):
    alerts = [a["alert_id"] for a in await _alert_notifications(db, user, scope) if not a["read"]]
    marked = await _mark_alerts_read(db, user, alerts)
    condition = _notification_filter(user.role, user.username)
    if condition is not None:
        ids = list((await db.execute(
            select(FieldReport.report_id).where(condition).where(*_scope_where(scope))
        )).scalars().all())
        marked += await mark_reports_read(db, user, ids)
    return {"marked": marked}


@router.post("/notifications/alerts/{alert_id}/read")
async def mark_alert_notification_read(
    alert_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    scope: Scope = Depends(district_scope),
):
    region_id = await db.scalar(select(Alert.region_id).where(Alert.alert_id == alert_id))
    if region_id is None:
        raise HTTPException(status_code=404, detail=f"no alert {alert_id!r}")
    require_in_scope(scope, region_id, "alert")
    await _mark_alerts_read(db, user, [alert_id])
    return {"alert_id": alert_id, "read": True}


@router.post("/notifications/{report_id}/read")
async def mark_notification_read(
    report_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    region_id = await db.scalar(select(FieldReport.region_id).where(FieldReport.report_id == report_id))
    if region_id is None:
        raise HTTPException(status_code=404, detail=f"no report {report_id!r}")
    require_in_scope(scope, region_id)
    await mark_reports_read(db, user, [report_id])
    return {"report_id": report_id, "read": True}


# ---------------------------------------------------------------------------
# Operator performance
# ---------------------------------------------------------------------------

#: The operator actions that finish their part of a review.
_DECISIONS = {"field_report.escalate": "escalated", "field_report.resolve": "resolved"}


def performance_row(username: str, decisions: list[tuple[str, str, datetime, datetime, str]],
                    now: datetime) -> dict[str, Any]:
    """One operator's figures. `decisions`: (action, report_id, decided_at, reported_at, status), oldest first."""
    latest = {d[1]: d for d in decisions}
    first: dict[str, tuple[datetime, datetime]] = {}
    for _, report_id, at, reported, _status in decisions:
        first.setdefault(report_id, (at, reported))
    by = {kind: [d for d in latest.values() if _DECISIONS[d[0]] == kind] for kind in _DECISIONS.values()}
    hours = [(at - reported).total_seconds() / 3600 for at, reported in first.values()]
    return {
        "username": username,
        "reviewed": len(latest),
        "reviewed_7d": len({d[1] for d in decisions if d[2] >= now - timedelta(days=7)}),
        "escalated": len(by["escalated"]),
        "resolved": len(by["resolved"]),
        "confirmed": sum(workflow.normalise(d[4]) == workflow.CONFIRMED for d in by["escalated"]),
        "rejected": sum(workflow.normalise(d[4]) == workflow.REJECTED for d in by["escalated"]),
        "median_hours": round(median(hours), 1) if hours else None,
    }


@router.get("/performance")
async def operator_performance(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Reports each operator reviewed, counted from the audit log. An operator gets their own row only."""
    accounts = [user] if user.role == workflow.OPERATOR else (await db.execute(
        select(User).where(User.role == workflow.OPERATOR, User.deleted_at.is_(None)).order_by(User.username)
    )).scalars().all()
    names = [a.username for a in accounts]
    if not names:
        return {"operators": []}
    rows = (await db.execute(
        select(AuditLog.actor, AuditLog.action, AuditLog.entity_id, AuditLog.occurred_at,
               FieldReport.reported_at, FieldReport.verification_status)
        .join(FieldReport, FieldReport.report_id == AuditLog.entity_id)
        .where(AuditLog.entity_type == "field_report", AuditLog.action.in_(_DECISIONS), AuditLog.actor.in_(names))
        .order_by(AuditLog.occurred_at)
    )).all()
    open_now = {name: n for name, n in (await db.execute(
        select(FieldReport.assigned_to, func.count())
        .where(FieldReport.assigned_to.in_(names),
               FieldReport.verification_status.in_((workflow.PENDING_OPERATOR, workflow.IN_REVIEW)))
        .group_by(FieldReport.assigned_to)
    )).all()}
    now = utcnow()
    out = []
    for account in accounts:
        # A username is free for reuse after a deletion: older entries are someone else's.
        mine = [r[1:] for r in rows if r[0] == account.username
                and (account.created_at is None or r[3] >= account.created_at)]
        out.append({**performance_row(account.username, mine, now), "full_name": account.full_name,
                    "assigned_open": open_now.get(account.username, 0)})
    return {"operators": out}


# ---------------------------------------------------------------------------
# Incident review: one report, what this reviewer may do with it, its history
# ---------------------------------------------------------------------------


def _actions_json(report: FieldReport, role: Optional[str]) -> list[dict[str, Any]]:
    return [
        {
            "action": name,
            "label": workflow.ACTIONS[name].label,
            "note_required": workflow.ACTIONS[name].note_required,
            "to_status": workflow.ACTIONS[name].target,
        }
        for name in workflow.available_actions(report.verification_status, role)
    ]


@router.get("/{report_id}")
async def report_detail(
    report_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """The Incident Review page: the report, its place, its trail, the moves open to this reviewer."""
    report = await db.scalar(select(FieldReport).where(FieldReport.report_id == report_id))
    if report is None:
        raise HTTPException(status_code=404, detail=f"no report {report_id!r}")
    require_in_scope(scope, report.region_id)
    region = await db.get(RegionGeometryStats, report.region_id)
    return {
        "status": "success",
        "report": _report_json(report),
        "district": {
            "region_id": report.region_id,
            "district": region.district if region else None,
            "province": region.province if region else None,
            "centroid_lat": region.centroid_lat if region else None,
            "centroid_lon": region.centroid_lon if region else None,
        },
        "actions": _actions_json(report, user.role),
        "history": await report_history(db, report_id),
        "states": list(workflow.STATES),
    }


class ReportTransition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str = Field(..., max_length=24)
    note: Optional[str] = Field(default=None, max_length=2000)


async def _apply(db: AsyncSession, report: FieldReport, user: User, action_name: str,
                 note: Optional[str]) -> Optional[str]:
    """Make one checked move on a report, with its audit entry. Does not commit.

    Returns the id of the alert a confirmation raised, if any.
    """
    try:
        action = workflow.plan(report.verification_status, user.role, action_name, note)
    except workflow.TransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    previous = workflow.normalise(report.verification_status)
    note = (note or "").strip() or None
    now = utcnow()
    report.verification_status = action.target
    report.last_action = action.name
    report.updated_at = now

    if action.tier == workflow.OPERATOR:
        report.triaged_by = user.username
        report.triaged_at = now
        if note is not None:
            report.triage_notes = note
        if action.name == "escalate":
            report.escalated_at = now
    else:
        report.reviewed_by = user.username
        report.reviewed_at = now
        report.review_notes = note

    # The final public alert: a confirmed high or critical report becomes an
    # alert for its district, in the same transaction. See services/field_alerts.
    alert_id = None
    if action.target == workflow.CONFIRMED:
        alert_id = await field_alerts.raise_for_confirmed_report(db, report, user.username)

    db.add(
        AuditLog(
            actor=user.username, actor_role=user.role,
            action=f"field_report.{action.name}",
            entity_type="field_report", entity_id=report.report_id,
            detail={
                "from": previous,
                "to": action.target,
                "note": note,
                "region_id": report.region_id,
                "alert_id": alert_id,
            },
        )
    )
    return alert_id


async def _tell_officer(db: AsyncSession, report: FieldReport) -> None:
    """Push the reviewer's move to the officer's phone; the app opens the report from `report_id`."""
    title = report.title or report.report_id
    note = report.review_notes if report.last_action in ("confirm", "reject", "return") else report.triage_notes
    await push_to_user(db, report.reporter_user_id, title=f"{title} {STATUS_MESSAGE[report.last_action]}",
                       body=note or "", data={"kind": "report", "report_id": report.report_id})


async def _reviewable(db: AsyncSession, report_id: str, scope: Scope) -> FieldReport:
    """The report, locked for a change, if it is in the reviewer's districts."""
    report = await db.scalar(select(FieldReport).where(FieldReport.report_id == report_id).with_for_update())
    if report is None:
        raise HTTPException(status_code=404, detail=f"no report {report_id!r}")
    require_in_scope(scope, report.region_id)
    return report


@router.post("/{report_id}/transition")
async def transition_report(
    report_id: str,
    request: ReportTransition,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """Move a report along the chain of command. Audited.

    Operators triage (start review, escalate, resolve internally);
    administrators decide (confirm, reject, return to operator). See
    app/services/report_workflow.py for the full table.
    """
    report = await _reviewable(db, report_id, scope)
    alert_id = await _apply(db, report, user, request.action, request.note)
    await db.commit()
    await _tell_officer(db, report)
    if alert_id:
        await invalidate(ALERTS_PREFIX)
    return {
        "status": "success",
        "report": _report_json(report),
        "alert_id": alert_id,
        "actions": _actions_json(report, user.role),
    }


class BulkDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")

    report_ids: list[str] = Field(min_length=1, max_length=50)
    decision: Literal["approve", "reject"]
    note: Optional[str] = Field(default=None, max_length=2000)


@router.post("/bulk-decision")
async def bulk_decision(
    request: BulkDecision,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """Approve or reject several reports with one note.

    Operator: approve escalates to an administrator, reject closes the report.
    Administrator: approve confirms, reject rejects. Each report is decided on
    its own: one that cannot move is listed in `failed` and the rest go through.
    """
    done: list[dict[str, Any]] = []
    failed: list[dict[str, str]] = []
    raised = False
    for report_id in dict.fromkeys(request.report_ids):
        try:
            report = await _reviewable(db, report_id, scope)
            steps = workflow.bulk_steps(report.verification_status, user.role, request.decision)
            # Every step is checked before the first is taken: no half-moved report.
            state = report.verification_status
            for step in steps:
                state = workflow.plan(state, user.role, step, request.note).target
        except (HTTPException, workflow.TransitionError) as exc:
            failed.append({"report_id": report_id, "detail": str(getattr(exc, "detail", exc))})
        else:
            for step in steps:
                raised = bool(await _apply(db, report, user, step, request.note)) or raised
            await db.commit()
            await _tell_officer(db, report)
            done.append({"report_id": report_id, "status": report.verification_status})
    if raised:
        await invalidate(ALERTS_PREFIX)
    return {"updated": done, "failed": failed}


# ---------------------------------------------------------------------------
# Assignment: giving a report to one operator
# ---------------------------------------------------------------------------


async def _district_operators(db: AsyncSession, region_id: str) -> list[User]:
    """Operators who can open a report in this district."""
    return list((await db.execute(
        select(User).join(OfficerDistrict, OfficerDistrict.user_id == User.id)
        .where(User.role == workflow.OPERATOR, User.is_active, User.deleted_at.is_(None),
               OfficerDistrict.region_id == region_id)
        .order_by(User.username)
    )).scalars().all())


@router.get("/{report_id}/operators")
async def assignable_operators(
    report_id: str,
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    region_id = await db.scalar(select(FieldReport.region_id).where(FieldReport.report_id == report_id))
    if region_id is None:
        raise HTTPException(status_code=404, detail=f"no report {report_id!r}")
    require_in_scope(scope, region_id)
    return {"operators": [{"username": o.username, "full_name": o.full_name}
                          for o in await _district_operators(db, region_id)]}


class AssignRequest(BaseModel):
    #: Null takes the assignment away.
    username: Optional[str] = Field(default=None, max_length=50)


@router.post("/{report_id}/assign")
async def assign_report(
    report_id: str,
    request: AssignRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """Give a report to one operator of its district, who is notified. Audited.

    It says who is expected to review it; a colleague in the district still may.
    """
    report = await _reviewable(db, report_id, scope)
    if workflow.normalise(report.verification_status) not in (workflow.PENDING_OPERATOR, workflow.IN_REVIEW):
        raise HTTPException(status_code=409, detail="only a report waiting for an operator can be assigned")
    if request.username is not None and request.username not in {
        o.username for o in await _district_operators(db, report.region_id)
    }:
        raise HTTPException(status_code=422, detail="that operator does not cover this report's district")
    if report.assigned_to != request.username:
        previous = report.assigned_to
        report.assigned_to = request.username
        # updated_at stays: this is not a move the officer should hear about.
        report.assigned_at = utcnow() if request.username else None
        db.add(AuditLog(
            actor=user.username, actor_role=user.role, action="field_report.assign",
            entity_type="field_report", entity_id=report_id,
            detail={"previous": previous, "assigned_to": request.username,
                    "note": f"Assigned to {request.username}" if request.username else "Assignment removed"},
        ))
        await db.commit()
    return {"report": _report_json(report)}


# ---------------------------------------------------------------------------
# Alert lifecycle
# ---------------------------------------------------------------------------


class AlertTransition(BaseModel):
    to_status: str
    note: Optional[str] = Field(default=None, max_length=2000)


@router.post("/alerts/{alert_id}/transition")
async def transition_alert(
    alert_id: str,
    request: AlertTransition,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """Move an alert through its lifecycle.

    Transitions are constrained by a state machine rather than accepting any
    status write: a dismissed alert must not be reopened as "investigating",
    and an audit trail is only meaningful if the moves were legal. Every
    transition is written to `gv_alert_history` and the audit log.
    """
    alert = await db.scalar(select(Alert).where(Alert.alert_id == alert_id))
    if alert is None:
        raise HTTPException(status_code=404, detail=f"no alert {alert_id!r}")
    require_in_scope(scope, alert.region_id, "alert")

    # Closing an alert is a super administrator's decision; operators
    # acknowledge it and escalate it to "investigating".
    if request.to_status == ALERT_RESOLVED and user.role != "super_admin":
        raise HTTPException(status_code=403, detail="only a super admin can resolve an alert")

    current = alert.status
    allowed = ALERT_TRANSITIONS.get(current)
    if allowed is None:
        raise HTTPException(
            status_code=409, detail=f"alert is in unrecognised state {current!r}"
        )
    if request.to_status not in allowed:
        raise HTTPException(
            status_code=409,
            detail=(
                f"cannot move an alert from {current} to {request.to_status}. "
                f"Legal transitions: {list(allowed) or 'none (terminal state)'}"
            ),
        )

    now = utcnow()
    alert.status = request.to_status
    alert.updated_at = now

    # Each state stamps its own timestamp, so the alert's own row carries the
    # timeline without needing a join for the common case.
    if request.to_status == ALERT_ACKNOWLEDGED:
        alert.acknowledged_at = now
        alert.acknowledged_by = user.username
    elif request.to_status == ALERT_INVESTIGATING:
        alert.investigating_at = now
    elif request.to_status == ALERT_CONFIRMED:
        alert.confirmed_at = now
    elif request.to_status == ALERT_RESOLVED:
        alert.resolved_at = now
    elif request.to_status == ALERT_DISMISSED:
        alert.dismissed_at = now
        alert.dismissed_reason = request.note

    db.add(
        AlertHistory(
            alert_id=alert_id,
            from_status=current,
            to_status=request.to_status,
            from_severity=alert.severity,
            to_severity=alert.severity,
            actor=user.username,
            note=request.note,
        )
    )
    db.add(
        AuditLog(
            actor=user.username, actor_role=user.role,
            action=f"alert.{request.to_status.lower()}",
            entity_type="alert", entity_id=alert_id,
            detail={"from": current, "to": request.to_status, "note": request.note},
        )
    )
    await db.commit()
    await invalidate(ALERTS_PREFIX)

    return {
        "status": "success",
        "alert_id": alert_id,
        "from_status": current,
        "to_status": request.to_status,
        "legal_next": list(ALERT_TRANSITIONS.get(request.to_status, ())),
    }


@router.get("/alerts/{alert_id}/history")
async def alert_history(
    alert_id: str,
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
    scope: Scope = Depends(district_scope),
):
    """Every state change this alert has been through."""
    if scope is not None:
        require_in_scope(scope, await db.scalar(select(Alert.region_id).where(Alert.alert_id == alert_id)), "alert")
    rows = (
        await db.execute(
            select(AlertHistory)
            .where(AlertHistory.alert_id == alert_id)
            .order_by(AlertHistory.occurred_at)
        )
    ).scalars().all()

    return {
        "status": "success",
        "alert_id": alert_id,
        "count": len(rows),
        "history": [
            {
                "occurred_at": r.occurred_at.isoformat(),
                "from_status": r.from_status,
                "to_status": r.to_status,
                "actor": r.actor,
                "note": r.note,
                "detail": r.detail,
            }
            for r in rows
        ],
        "lifecycle": list(ALERT_TRANSITIONS),
    }
