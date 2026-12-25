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
from datetime import datetime, timezone
from typing import Any, Optional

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
from app.api.v1.endpoints.officer import analyze_photo
from app.core.cache import ALERTS_PREFIX, invalidate
from app.core.deps import get_current_user, require_operator
from app.databases.timestampdb.events import AlertHistory, FieldReport, HazardEvent, RegionGeometryStats
from app.databases.timestampdb.field import FieldReportRead
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.databases.timestampdb.models import utcnow
from app.db.database import get_db
from app.db.models import User
from app.services import field_alerts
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

    return {
        "status": "success",
        "data_source": "timestampdb" if rows else "no_data",
        "count": len(rows),
        "reports": [_report_json(r) for r in rows],
        "verification_states": list(workflow.STATES),
        "detail": None if rows else "no field reports submitted yet",
    }


# ---------------------------------------------------------------------------
# Notifications: what is waiting for this reviewer
# ---------------------------------------------------------------------------

NOTIFICATION_LIMIT = 50


def _notification_filter(role: Optional[str]):
    """Which reports notify this role, or None for a role nothing is routed to.

    Operators hear about high and critical submissions, and about any report
    an administrator returned to them. Administrators hear about escalations.
    """
    if role == workflow.OPERATOR:
        return (FieldReport.verification_status == workflow.PENDING_OPERATOR) & or_(
            func.lower(FieldReport.severity).in_(sorted(workflow.ALERTING_SEVERITIES)),
            FieldReport.last_action == "return",
        )
    if role in workflow.ADMIN_ROLES:
        return FieldReport.verification_status == workflow.ESCALATED
    return None


def _notification_message(report: FieldReport, district: Optional[str]) -> str:
    where = district or report.region_id
    severity = (report.severity or "").strip().capitalize()
    what = CATEGORY_NOUN.get(report.category or "", None) or (
        (report.hazard_type or "field").replace("_", " ").capitalize()
    )
    kind = "Incident" if report.report_kind == "incident" else "Report"
    lead = f"{severity} Severity {what} {kind}".strip() if severity else f"{what} {kind}"
    if report.verification_status == workflow.ESCALATED:
        return f"Escalated: {lead} in {where}"
    if report.last_action == "return":
        return f"Returned by admin: {lead} in {where}"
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


@router.get("/notifications")
async def notifications(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """Reports waiting for this reviewer, newest first, with unread state.

    An operator's bell rings only for reports from their own district.

    Polled by the top-bar bell. A report counts as unread until this user
    opens it, and becomes unread again when it moves (for example when an
    administrator returns it), because every move updates updated_at.
    """
    condition = _notification_filter(user.role)
    if condition is None:
        return {"role": user.role, "unread": 0, "count": 0, "items": []}
    rows = (await db.execute(
        select(FieldReport, FieldReportRead.read_at)
        .outerjoin(
            FieldReportRead,
            (FieldReportRead.report_id == FieldReport.report_id) & (FieldReportRead.user_id == user.id),
        )
        .where(condition)
        .where(*_scope_where(scope))
        .order_by(desc(FieldReport.updated_at))
        .limit(NOTIFICATION_LIMIT)
    )).all()
    names = await _districts(db, list({r.region_id for r, _ in rows}))
    items = []
    for report, read_at in rows:
        stamp = report.updated_at or report.reported_at
        unread = read_at is None or (stamp is not None and read_at < stamp)
        items.append({
            "report_id": report.report_id,
            "message": _notification_message(report, names.get(report.region_id)),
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
    return {
        "role": user.role,
        "unread": sum(not i["read"] for i in items),
        "count": len(items),
        "items": items,
    }


async def _mark_read(db: AsyncSession, user: User, report_ids: list[str]) -> int:
    if not report_ids:
        return 0
    existing = {
        r.report_id: r for r in (await db.execute(
            select(FieldReportRead).where(
                FieldReportRead.user_id == user.id, FieldReportRead.report_id.in_(report_ids)
            )
        )).scalars().all()
    }
    now = utcnow()
    for report_id in report_ids:
        row = existing.get(report_id)
        if row is None:
            db.add(FieldReportRead(user_id=user.id, report_id=report_id, read_at=now))
        else:
            row.read_at = now
    await db.commit()
    return len(report_ids)


@router.post("/notifications/read-all")
async def mark_all_notifications_read(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    condition = _notification_filter(user.role)
    if condition is None:
        return {"marked": 0}
    ids = list((await db.execute(
        select(FieldReport.report_id).where(condition).where(*_scope_where(scope)).limit(NOTIFICATION_LIMIT)
    )).scalars().all())
    return {"marked": await _mark_read(db, user, ids)}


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
    await _mark_read(db, user, [report_id])
    return {"report_id": report_id, "read": True}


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


async def _history(db: AsyncSession, report_id: str) -> list[dict[str, Any]]:
    rows = (await db.execute(
        select(AuditLog)
        .where(AuditLog.entity_type == "field_report", AuditLog.entity_id == report_id)
        .order_by(AuditLog.occurred_at)
    )).scalars().all()
    return [
        {
            "at": r.occurred_at.isoformat() if r.occurred_at else None,
            "actor": r.actor,
            "actor_role": r.actor_role,
            "action": r.action,
            "from": (r.detail or {}).get("from"),
            "to": (r.detail or {}).get("to"),
            "note": (r.detail or {}).get("note"),
        }
        for r in rows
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
        "history": await _history(db, report_id),
        "states": list(workflow.STATES),
    }


class ReportTransition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: str = Field(..., max_length=24)
    note: Optional[str] = Field(default=None, max_length=2000)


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
    report = await db.scalar(
        select(FieldReport).where(FieldReport.report_id == report_id)
    )
    if report is None:
        raise HTTPException(status_code=404, detail=f"no report {report_id!r}")
    require_in_scope(scope, report.region_id)

    try:
        action = workflow.plan(report.verification_status, user.role, request.action, request.note)
    except workflow.TransitionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    previous = workflow.normalise(report.verification_status)
    note = (request.note or "").strip() or None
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
            entity_type="field_report", entity_id=report_id,
            detail={
                "from": previous,
                "to": action.target,
                "note": note,
                "region_id": report.region_id,
                "alert_id": alert_id,
            },
        )
    )
    await db.commit()
    if alert_id:
        await invalidate(ALERTS_PREFIX)
    return {
        "status": "success",
        "report": _report_json(report),
        "alert_id": alert_id,
        "actions": _actions_json(report, user.role),
    }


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
