# packages/backend/app/api/v1/endpoints/admin_overview.py
"""The admin dashboard's figures, and one account in full.

    GET /admin/overview          counts, data freshness and recent activity
    GET /admin/users/{user_id}   an account, its districts, reports and activity

Everything is counted from stored rows at request time. A figure the caller may
not see (accounts, for an operator) is null, never zero.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.auth import _public_user, districts_by_user
from app.api.v1.endpoints.events import _report_json
from app.api.v1.endpoints.officer import _photo_json
from app.core.deps import require_admin, require_operator
from app.databases.timestampdb.events import FieldReport, RegionGeometryStats
from app.databases.timestampdb.field import FieldReportPhoto
from app.databases.timestampdb.intelligence import Alert, AuditLog, DatasetRegistry, Prediction
from app.db.database import get_db
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence.analytics_service import live_alert_clause
from app.services import field_photos
from app.services import report_workflow as workflow
from app.services.district_scope import Scope, district_scope, narrow

router = APIRouter()

RECENT_ACTIVITY = 10
TREND_DAYS = 7
TOP_ALERTS = 5
USER_REPORTS = 100
USER_ACTIVITY = 50
ADMIN_ROLES = ("admin", "super_admin")
#: "Today" is the reviewers' day. Pakistan keeps UTC+5 all year.
PAKISTAN = timezone(timedelta(hours=5))


def _iso(value: Any) -> Optional[str]:
    return value.isoformat() if value is not None else None


def _audit_json(row: AuditLog) -> dict[str, Any]:
    return {
        "id": row.id,
        "occurred_at": _iso(row.occurred_at),
        "actor": row.actor,
        "actor_role": row.actor_role,
        "action": row.action,
        "entity_type": row.entity_type,
        "entity_id": row.entity_id,
        "outcome": row.outcome,
    }


@router.get("/overview")
async def overview(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
    scope: Scope = Depends(district_scope),
):
    """An operator's counts and activity cover their district only."""
    is_admin = user.role in ADMIN_ROLES
    now = datetime.now(timezone.utc)

    districts = await db.scalar(narrow(
        select(func.count()).select_from(RegionGeometryStats), scope, RegionGeometryStats.region_id))

    reports = {state: 0 for state in workflow.STATES}
    categories: dict[str, int] = {}
    for status, category, n in (await db.execute(
        narrow(select(FieldReport.verification_status, FieldReport.category, func.count()), scope, FieldReport.region_id)
        .group_by(FieldReport.verification_status, FieldReport.category)
    )).all():
        reports[workflow.normalise(status)] += n
        # Reports from before categories existed are of no particular kind.
        category = category or "other_environmental"
        categories[category] = categories.get(category, 0) + n

    severities = {severity: 0 for severity in alert_rules.SEVERITY_RANK}
    for severity, n in (await db.execute(
        narrow(select(Alert.severity, func.count()), scope, Alert.region_id)
        .where(live_alert_clause(now)).group_by(Alert.severity)
    )).all():
        severities[severity] = severities.get(severity, 0) + n
    alerts_total = await db.scalar(narrow(select(func.count()).select_from(Alert), scope, Alert.region_id)) or 0
    active = sum(severities.values())

    first_day = now.date() - timedelta(days=TREND_DAYS - 1)
    raised = {day: n for day, n in (await db.execute(
        narrow(select(Alert.first_detected, func.count()), scope, Alert.region_id)
        .where(Alert.first_detected >= first_day).group_by(Alert.first_detected)
    )).all()}
    live = (await db.execute(
        narrow(select(Alert), scope, Alert.region_id).where(live_alert_clause(now))
    )).scalars().all()
    top = sorted(live, key=lambda a: (alert_rules.SEVERITY_RANK.get(a.severity, 0), a.score or 0), reverse=True)

    latest_observation, last_ingestion = (await db.execute(
        select(func.max(DatasetRegistry.latest_observation), func.max(DatasetRegistry.last_successful_ingestion))
    )).one()

    # An operator sees what was done to their district's reports and alerts.
    trail = select(AuditLog)
    if not is_admin:
        reports_here = narrow(select(FieldReport.report_id), scope, FieldReport.region_id)
        alerts_here = narrow(select(Alert.alert_id), scope, Alert.region_id)
        trail = trail.where(or_(
            and_(AuditLog.entity_type == "field_report", AuditLog.entity_id.in_(reports_here)),
            and_(AuditLog.entity_type == "alert", AuditLog.entity_id.in_(alerts_here)),
        ))
    activity = [_audit_json(r) for r in (await db.execute(
        trail.order_by(desc(AuditLog.occurred_at), desc(AuditLog.id)).limit(RECENT_ACTIVITY)
    )).scalars().all()]

    accounts = None
    if is_admin:
        by_role: dict[str, int] = {}
        enabled = 0
        for role, is_active, n in (await db.execute(
            select(User.role, User.is_active, func.count())
            .where(User.deleted_at.is_(None)).group_by(User.role, User.is_active)
        )).all():
            by_role[role] = by_role.get(role, 0) + n
            enabled += n if is_active else 0
        accounts = {"total": sum(by_role.values()), "active": enabled, "by_role": by_role}

    midnight = now.astimezone(PAKISTAN).replace(hour=0, minute=0, second=0, microsecond=0)
    confirmed_today = await db.scalar(narrow(
        select(func.count()).select_from(FieldReport), scope, FieldReport.region_id)
        .where(FieldReport.verification_status == workflow.CONFIRMED, FieldReport.reviewed_at >= midnight))

    return {
        "checked_at": now.isoformat(),
        "districts": districts or 0,
        "users": accounts,
        "reports": {"total": sum(reports.values()), "by_status": reports, "by_category": categories,
                    "confirmed_today": confirmed_today or 0},
        "alerts": {"active": active, "by_severity": severities, "past": alerts_total - active,
                   "raised_by_day": [
                       {"date": day.isoformat(), "count": raised.get(day, 0)}
                       for day in (first_day + timedelta(days=i) for i in range(TREND_DAYS))
                   ],
                   "top": [
                       {"alert_id": a.alert_id, "hazard": a.hazard, "severity": a.severity,
                        "district": a.district or a.region_name or a.region_id,
                        "first_detected": _iso(a.first_detected)}
                       for a in top[:TOP_ALERTS]
                   ]},
        "freshness": {
            "latest_observation": _iso(latest_observation),
            "last_ingestion": _iso(last_ingestion),
            "latest_forecast_for": _iso(await db.scalar(select(func.max(Prediction.forecast_target_date)))),
        },
        "activity": activity,
    }


@router.get("/users/{user_id}")
async def user_detail(
    user_id: str,
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    account = await db.get(User, user_id)
    if account is None:
        raise HTTPException(status_code=404, detail="User not found")

    reports = (await db.execute(
        select(FieldReport).where(FieldReport.reporter_user_id == account.id)
        .order_by(desc(FieldReport.reported_at)).limit(USER_REPORTS)
    )).scalars().all()
    photos: dict[str, list[dict[str, Any]]] = {}
    names: dict[str, str] = {}
    if reports:
        rows = (await db.execute(
            select(FieldReportPhoto).where(FieldReportPhoto.report_id.in_([r.report_id for r in reports]))
            .order_by(FieldReportPhoto.id)
        )).scalars().all()
        signed = await field_photos.signed_urls([p.storage_path for p in rows]) if rows else {}
        for p in rows:
            photos.setdefault(p.report_id, []).append(_photo_json(p, signed.get(p.storage_path)))
        names = dict((await db.execute(
            select(RegionGeometryStats.region_id, RegionGeometryStats.district)
            .where(RegionGeometryStats.region_id.in_({r.region_id for r in reports}))
        )).all())

    # What this account did, and what was done to it. The log stores usernames,
    # which are free for reuse after a deletion, so entries from before this
    # account existed belong to someone else.
    did = AuditLog.actor == account.username
    if account.created_at is not None:
        did = and_(did, AuditLog.occurred_at >= account.created_at)
    activity = (await db.execute(
        select(AuditLog).where(or_(did, and_(AuditLog.entity_type == "user", AuditLog.entity_id == account.id)))
        .order_by(desc(AuditLog.occurred_at), desc(AuditLog.id)).limit(USER_ACTIVITY)
    )).scalars().all()

    return {
        "user": {
            **_public_user(account),
            "is_active": account.is_active,
            "created_at": _iso(account.created_at),
            "last_login_at": _iso(account.last_login_at),
            "auth_method": "google" if account.google_id else "password",
            "deleted_at": _iso(account.deleted_at),
        },
        "districts": (await districts_by_user(db, [account])).get(account.id, []),
        "reports": [
            {**_report_json(r), "district": names.get(r.region_id), "photos": photos.get(r.report_id, [])}
            for r in reports
        ],
        "activity": [_audit_json(a) for a in activity],
    }
