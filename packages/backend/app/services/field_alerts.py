"""Alerts raised by confirmed field reports.

Until now every alert came from satellite analytics (hazard scores and the
drought forecast). A field officer standing in floodwater, whose report an
operator has confirmed, raised nothing: the officer's district showed "0 open
alerts" next to a confirmed high-severity incident.

The rule here is deliberately narrow:

  * only a report a human has CONFIRMED raises an alert, never a submission;
  * only `high` and `critical` severities do (`high` -> WARNING,
    `critical` -> CRITICAL, the analytics vocabulary);
  * one open ground-truth alert per district and hazard: a second confirmed
    report adds itself to that alert's evidence (and raises its severity if
    higher) instead of opening a duplicate.

The dedupe key has its own `field|` namespace, so the nightly analytics stage,
which matches on `hazard|region|severity`, never updates or resolves these. They
expire like any other alert, or an operator resolves them on the Alerts page.
"""
from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.events import AlertHistory, FieldReport, RegionGeometryStats
from app.databases.timestampdb.intelligence import Alert
from app.databases.timestampdb.models import utcnow
from app.intelligence import alerts as alert_rules

RULE_ID = "field_report.confirmed"

#: Report severity -> alert severity. Low and moderate reports are recorded and
#: reviewed but do not alert.
SEVERITY_FOR_REPORT = {
    "high": alert_rules.SEVERITY_WARNING,
    "critical": alert_rules.SEVERITY_CRITICAL,
}

#: Alert states that count as "still open" for deduplication.
OPEN_STATES = ("active", "OPEN", "ACKNOWLEDGED", "INVESTIGATING", "CONFIRMED")

#: Hazard recorded when the report's category maps to none (infrastructure
#: damage, other incidents).
GROUND_HAZARD = "field_incident"


def alert_severity(report_severity: Optional[str]) -> Optional[str]:
    return SEVERITY_FOR_REPORT.get((report_severity or "").strip().lower())


def dedupe_key(hazard: str, region_id: str) -> str:
    return f"field|{hazard}|{region_id}"[:160]


def build_alert_id(report_id: str, day) -> str:
    digest = hashlib.sha256(report_id.encode("utf-8")).hexdigest()[:6]
    return f"GV-FIELD-{day:%Y%m%d}-{digest}"


def _evidence(report: FieldReport) -> dict:
    return {
        "report_id": report.report_id,
        "category": report.category,
        "severity": report.severity,
        "title": report.title,
        "reported_by": report.reported_by,
        "observed_at": report.observed_at.isoformat() if report.observed_at else None,
        "latitude": report.latitude,
        "longitude": report.longitude,
    }


async def raise_for_confirmed_report(
    db: AsyncSession, report: FieldReport, reviewer: str
) -> Optional[str]:
    """Raise or reinforce the alert for a just-confirmed report.

    Returns the alert id, or None when the report does not qualify. Does not
    commit; the review endpoint owns the transaction, so the review, the alert
    and their audit rows land together or not at all.
    """
    severity = alert_severity(report.severity)
    if severity is None or report.alert_id:
        # Not severe enough, or already linked (a re-confirmation).
        return report.alert_id if severity else None

    hazard = report.hazard_type or GROUND_HAZARD
    key = dedupe_key(hazard, report.region_id)
    now = utcnow()
    today = now.date()
    reason = (
        f"Confirmed field report {report.report_id} ({report.severity}): "
        f"{report.title or report.observation[:120]}"
    )

    existing = await db.scalar(
        select(Alert)
        .where(Alert.dedupe_key == key, Alert.status.in_(OPEN_STATES))
        .order_by(Alert.created_at.desc())
        .limit(1)
    )
    if existing is not None:
        before = existing.severity
        if alert_rules.SEVERITY_RANK.get(severity, 0) > alert_rules.SEVERITY_RANK.get(before, 0):
            existing.previous_severity = before
            existing.severity = severity
            existing.escalation_count += 1
        reports = list((existing.evidence or {}).get("reports", []))
        reports.append(_evidence(report))
        existing.evidence = {**(existing.evidence or {}), "reports": reports}
        existing.occurrence_count += 1
        existing.reason = reason
        existing.reference_date = today
        existing.updated_at = now
        existing.expires_at = _expiry(today)
        db.add(AlertHistory(
            alert_id=existing.alert_id, from_status=existing.status, to_status=existing.status,
            from_severity=before, to_severity=existing.severity, actor=reviewer, note=reason,
            detail={"rule_id": RULE_ID, "action": "reinforce", "report_id": report.report_id},
        ))
        report.alert_id = existing.alert_id
        return existing.alert_id

    geo = await db.scalar(select(RegionGeometryStats).where(RegionGeometryStats.region_id == report.region_id))
    alert = Alert(
        alert_id=build_alert_id(report.report_id, today),
        hazard=hazard,
        region_id=report.region_id,
        region_name=(geo.district if geo else None) or report.region_id,
        province=geo.province if geo else None,
        district=geo.district if geo else None,
        severity=severity,
        status=alert_rules.STATUS_ACTIVE,
        score=None,
        confidence=None,
        reason=reason,
        rule_id=RULE_ID,
        evidence={"source": "field_report", "reports": [_evidence(report)]},
        dedupe_key=key,
        first_detected=today,
        reference_date=today,
        expires_at=_expiry(today),
        calculation_version=alert_rules.ALERT_VERSION,
    )
    db.add(alert)
    db.add(AlertHistory(
        alert_id=alert.alert_id, from_status=None, to_status=alert_rules.STATUS_ACTIVE,
        from_severity=None, to_severity=severity, actor=reviewer, note=reason,
        detail={"rule_id": RULE_ID, "action": "raise", "report_id": report.report_id},
    ))
    report.alert_id = alert.alert_id
    return alert.alert_id


def _expiry(day) -> datetime:
    return datetime.combine(alert_rules.expiry_for(day), datetime.min.time(), tzinfo=timezone.utc)
