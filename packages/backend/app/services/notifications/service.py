# packages/backend/app/services/notifications/service.py
"""Section 9.7 — deliver raised alerts to the people who asked for them.

Sits strictly downstream of the alert engine. It never decides whether something
is an alert; it reads `gv_alerts` rows the engine has already written and works
out who to tell.

**Why a second layer of deduplication.** The engine's `dedupe_key` stops an
ongoing hazard becoming a new alert every night, but the row is still *touched*
every night (`occurrence_count` increments). Delivering on every touch would mail
an operator ninety times about one drought — the exact failure the engine exists
to prevent, reintroduced one layer down. Delivery identity is therefore
(alert, severity band, channel, recipient), held by a unique constraint on
`gv_alert_notifications`: an ongoing WARNING is delivered once, and an escalation
to CRITICAL is delivered again because the band changed.

**Why opt-in.** A user with no `gv_alert_subscriptions` row receives nothing.
Mailing every registered account the moment a district crosses WATCH is how a
sender ends up filtered, and then the alerts that matter are the ones nobody
sees.

**Recipients come from the existing roles and the user's own preferences.** This
module adds no role, no permission model and no location hierarchy: the project
has `users.role` (user / operator / admin) and `users.email`, and provinces are
the only geography the alert rows carry. A per-user district assignment does not
exist here, so none is invented.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.databases.timestampdb.intelligence import Alert
from app.databases.timestampdb.models import utcnow
from app.databases.timestampdb.notifications import (
    CHANNEL_EMAIL,
    CHANNEL_PUSH,
    DELIVERY_FAILED,
    DELIVERY_SENT,
    DELIVERY_SKIPPED,
    AlertNotification,
    AlertSubscription,
    DeviceToken,
)
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence.analytics_service import StageResult, day_start
from app.services.district_scope import DISTRICT_SCOPED_ROLES
from app.services.notifications import channels

logger = logging.getLogger(__name__)

STAGE = "notifications"

# Ceiling on alerts delivered in one cycle. A national escalation could raise
# alerts for all 119 districts at once; sending several hundred emails from a
# single serverless invocation would hit both the function's time budget and
# SendGrid's rate limits. The remainder is picked up by the next cycle, because
# selection is driven by what has not been delivered rather than by a queue.
MAX_ALERTS_PER_CYCLE = 50


@dataclass
class Recipient:
    """One person to notify, and how they asked to be notified."""

    user_id: str
    username: str
    email: str
    role: str
    email_enabled: bool
    push_enabled: bool
    device_tokens: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# Matching an alert to subscriptions
# ---------------------------------------------------------------------------


def subscription_matches(
    subscription: AlertSubscription, *, hazard: str, severity: str, province: Optional[str]
) -> bool:
    """Whether this alert is one this subscriber asked for.

    `hazards` and `provinces` are NULL for "everything". An empty list is not the
    same thing — the subscriber narrowed the filter to nothing — and is honoured
    as such rather than being read back as "all", which would deliver the
    opposite of what they chose.
    """
    rank = alert_rules.SEVERITY_RANK.get(severity)
    floor = alert_rules.SEVERITY_RANK.get(subscription.min_severity)
    if rank is None or floor is None or rank < floor:
        return False

    if subscription.hazards is not None and hazard not in subscription.hazards:
        return False

    if subscription.provinces is not None:
        # An alert with no province (a region missing from the registry) is not
        # delivered to a province-filtered subscriber: guessing that it might be
        # theirs is worse than the gap.
        if province is None or province not in subscription.provinces:
            return False

    return True


async def load_subscribers(
    db: AsyncSession,
) -> list[tuple[AlertSubscription, User, list[str]]]:
    """Every opted-in, active subscriber and their live device tokens.

    Two queries for the whole cycle rather than two per alert. A national
    escalation delivers up to `MAX_ALERTS_PER_CYCLE` alerts, and re-reading the
    subscription table once per alert would be 100 round trips to a database in
    another region for a table with one row per user.
    """
    rows = (
        await db.execute(
            select(AlertSubscription, User)
            .join(User, User.id == AlertSubscription.user_id)
            .where(
                User.is_active.is_(True),
                or_(
                    AlertSubscription.email_enabled.is_(True),
                    AlertSubscription.push_enabled.is_(True),
                ),
            )
        )
    ).all()
    if not rows:
        return []

    push_user_ids = [user.id for sub, user in rows if sub.push_enabled]
    tokens: dict[str, list[str]] = {}
    if push_user_ids:
        for token_row in (
            await db.execute(
                select(DeviceToken).where(
                    DeviceToken.user_id.in_(push_user_ids),
                    DeviceToken.is_active.is_(True),
                )
            )
        ).scalars().all():
            tokens.setdefault(token_row.user_id, []).append(token_row.token)

    return [(sub, user, tokens.get(user.id, [])) for sub, user in rows]


async def load_assigned_districts(db: AsyncSession, user_ids: list[str]) -> dict[str, set[str]]:
    """Each district-bound user's districts, one query for the whole cycle."""
    if not user_ids:
        return {}
    from app.databases.timestampdb.field import OfficerDistrict

    out: dict[str, set[str]] = {uid: set() for uid in user_ids}
    for uid, region_id in (await db.execute(
        select(OfficerDistrict.user_id, OfficerDistrict.region_id).where(OfficerDistrict.user_id.in_(user_ids))
    )).all():
        out[uid].add(region_id)
    return out


def recipients_for(
    subscribers: list[tuple[AlertSubscription, User, list[str]]],
    *,
    hazard: str,
    severity: str,
    province: Optional[str],
    region_id: Optional[str] = None,
    assigned_districts: Optional[dict[str, set[str]]] = None,
) -> list[Recipient]:
    """Filter pre-loaded subscribers down to those who asked for this alert.

    Operators and field officers are district-bound: when `assigned_districts`
    is given, they only hear about alerts in their own districts (an unassigned
    one hears about none), whatever their subscription says.
    """
    def district_ok(user: User) -> bool:
        if assigned_districts is None or user.role not in DISTRICT_SCOPED_ROLES:
            return True
        return region_id is not None and region_id in assigned_districts.get(user.id, set())

    return [
        Recipient(
            user_id=user.id,
            username=user.username,
            email=user.email,
            role=user.role,
            email_enabled=sub.email_enabled,
            push_enabled=sub.push_enabled,
            device_tokens=device_tokens,
        )
        for sub, user, device_tokens in subscribers
        if subscription_matches(
            sub, hazard=hazard, severity=severity, province=province
        )
        and district_ok(user)
    ]


async def push_to_user(db: AsyncSession, user_id: Optional[str], *, title: str, body: str, data: dict[str, str]) -> None:
    """Best-effort push to one account that switched push on. Never raises: the
    action being reported has already been saved."""
    if not user_id or not channels.channel_status()["push"]["configured"]:
        return
    try:
        tokens = (await db.execute(
            select(DeviceToken.token)
            .join(AlertSubscription, AlertSubscription.user_id == DeviceToken.user_id)
            .where(DeviceToken.user_id == user_id, DeviceToken.is_active.is_(True),
                   AlertSubscription.push_enabled.is_(True))
        )).scalars().all()
        for token in tokens:
            await channels.send_push(token=token, title=title, body=body, data=data)
    except Exception:  # noqa: BLE001
        logger.exception("push to user %s failed", user_id)


# ---------------------------------------------------------------------------
# What the recipient actually reads
# ---------------------------------------------------------------------------


def _hazard_label(hazard: str) -> str:
    return hazard.replace("_", " ")


def render_message(alert: Alert) -> dict[str, str]:
    """Subject, plain text, HTML and push title/body for one alert.

    Every value comes from the alert row. Nothing is invented: no estimated
    population, no recommended action, no incident number — this system has none
    of those, and inventing operational detail on a warning would be worse than
    sending a sparse one.

    The disclaimer is included in full on every channel, because an alert
    forwarded out of the dashboard has to carry its own caveat.
    """
    place = alert.region_name or alert.district or alert.region_id
    where = ", ".join(p for p in (place, alert.province) if p)
    hazard = _hazard_label(alert.hazard)

    subject = f"[{alert.severity}] {hazard.capitalize()} — {where}"

    lines = [
        f"{alert.severity}: {hazard} — {where}",
        "",
        f"Alert ID:       {alert.alert_id}",
        f"Severity:       {alert.severity}"
        + (
            f" (escalated from {alert.previous_severity})"
            if alert.previous_severity and alert.previous_severity != alert.severity
            else ""
        ),
        f"Hazard:         {hazard}",
        f"Location:       {where}",
        f"Region ID:      {alert.region_id}",
        f"Detected:       {alert.first_detected.isoformat()}",
        f"As of:          {alert.reference_date.isoformat()}",
    ]
    if alert.score is not None:
        lines.append(f"Score:          {alert.score:.0f}/100")
    if alert.confidence is not None:
        lines.append(f"Confidence:     {alert.confidence:.0%}")
    if alert.rule_id:
        lines.append(f"Rule:           {alert.rule_id}")
    if alert.reason:
        lines += ["", "Why:", alert.reason]
    lines += ["", alert_rules.DISCLAIMER]
    text_body = "\n".join(lines)

    html_body = (
        f"<h2>{_esc(alert.severity)}: {_esc(hazard)} &mdash; {_esc(where)}</h2>"
        f"<p><strong>{_esc(alert.reason or '')}</strong></p>"
        "<table cellpadding='4'>"
        + "".join(
            f"<tr><td><strong>{_esc(k)}</strong></td><td>{_esc(v)}</td></tr>"
            for k, v in (
                ("Alert ID", alert.alert_id),
                ("Severity", alert.severity),
                ("Hazard", hazard),
                ("Location", where),
                ("Detected", alert.first_detected.isoformat()),
                ("As of", alert.reference_date.isoformat()),
                (
                    "Score",
                    "" if alert.score is None else f"{alert.score:.0f}/100",
                ),
                (
                    "Confidence",
                    "" if alert.confidence is None else f"{alert.confidence:.0%}",
                ),
            )
            if v
        )
        + "</table>"
        f"<p style='color:#666;font-size:12px'>{_esc(alert_rules.DISCLAIMER)}</p>"
    )

    return {
        "subject": subject,
        "text": text_body,
        "html": html_body,
        # FCM notification bodies are truncated by the OS; the important words
        # go first, and the full reason travels in the data payload.
        "push_title": f"{alert.severity}: {hazard.capitalize()} — {place}",
        "push_body": (alert.reason or subject)[:240],
    }


def _esc(value: Any) -> str:
    """Minimal HTML escaping for values interpolated into the email body."""
    import html

    return html.escape("" if value is None else str(value))


def push_data(alert: Alert) -> dict[str, str]:
    """Structured payload a mobile client can route on, all values strings."""
    return {
        "alert_id": alert.alert_id,
        "hazard": alert.hazard,
        "severity": alert.severity,
        "region_id": alert.region_id,
        "province": alert.province or "",
        "reference_date": alert.reference_date.isoformat(),
        "is_official_warning": "false",
    }


# ---------------------------------------------------------------------------
# The delivery stage
# ---------------------------------------------------------------------------


async def _existing_ledger(
    db: AsyncSession, alert_ids: list[str]
) -> dict[tuple[str, str, str, str], AlertNotification]:
    """Delivery rows already recorded for these alerts, keyed by identity."""
    if not alert_ids:
        return {}
    rows = (
        await db.execute(
            select(AlertNotification).where(AlertNotification.alert_id.in_(alert_ids))
        )
    ).scalars().all()
    return {
        (r.alert_id, r.severity, r.channel, r.recipient): r for r in rows
    }


def _should_attempt(row: Optional[AlertNotification], channel_ready: bool = False) -> bool:
    """Whether this (alert, severity, channel, recipient) still needs sending.

    No row: never attempted. `sent`: settled. `skipped` means the channel was
    unconfigured at the time: while it still is, re-deriving the same skip
    every cycle would only churn the ledger, but once the channel is
    configured the row is delivered (alerts inside the notification window
    only), so configuring SendGrid or FCM actually delivers the alerts people
    subscribed to instead of waiting for the next escalation. A `failed` row
    is retried in place until the attempt ceiling.
    """
    if row is None:
        return True
    if row.status == DELIVERY_FAILED:
        return row.attempts < settings.NOTIFICATION_MAX_ATTEMPTS
    if row.status == DELIVERY_SKIPPED:
        return channel_ready
    return False


def _record(
    db: AsyncSession,
    existing: Optional[AlertNotification],
    *,
    alert: Alert,
    channel: str,
    recipient: str,
    user_id: Optional[str],
    result: channels.DeliveryResult,
) -> None:
    """Write or update the ledger row for one attempt."""
    now = utcnow()
    if existing is not None:
        if existing.status == DELIVERY_SKIPPED and result.status != DELIVERY_SKIPPED:
            # The skip was never a delivery attempt; count this one as the first.
            existing.attempts = 0
        existing.status = result.status
        existing.attempts += 1
        existing.error = result.error
        existing.detail = result.detail or None
        existing.sent_at = now if result.sent else existing.sent_at
        return

    db.add(
        AlertNotification(
            alert_id=alert.alert_id,
            severity=alert.severity,
            channel=channel,
            recipient=recipient,
            user_id=user_id,
            status=result.status,
            attempts=1,
            error=result.error,
            detail=result.detail or None,
            sent_at=now if result.sent else None,
        )
    )


async def dispatch_notifications(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Deliver active alerts that have not been delivered yet.

    Runs as a cascade stage after the alert stages. Safe to re-run: the ledger,
    not a queue, decides what still needs sending, so a repeated cycle sends
    nothing twice.
    """
    result = StageResult(stage=STAGE)
    reference_date = reference_date or datetime.now(timezone.utc).date()
    cutoff = reference_date - timedelta(days=settings.NOTIFICATION_MAX_AGE_DAYS)

    status = channels.channel_status()
    email_ready = status["email"]["configured"]
    push_ready = status["push"]["configured"]

    alerts = (
        await db.execute(
            select(Alert)
            .where(
                Alert.status == alert_rules.STATUS_ACTIVE,
                # Never notify about an alert whose validity window has passed.
                or_(Alert.expires_at.is_(None), Alert.expires_at > day_start(reference_date)),
                # A backfill or a long outage must not mail out weeks of history
                # the first time a channel is configured.
                Alert.reference_date >= cutoff,
            )
            .order_by(Alert.reference_date.desc(), Alert.score.desc())
            .limit(MAX_ALERTS_PER_CYCLE)
        )
    ).scalars().all()
    result.records_in = len(alerts)

    if not alerts:
        result.details = {
            "note": "no active alerts within the notification window",
            "email_configured": email_ready,
            "push_configured": push_ready,
        }
        return result

    ledger = await _existing_ledger(db, [a.alert_id for a in alerts])
    subscribers = await load_subscribers(db)
    retired_tokens: dict[str, str] = {}

    if not subscribers:
        # Nothing to do, and worth saying: subscriptions are opt-in, so an empty
        # table is the normal state of a fresh deployment rather than a fault.
        result.details = {
            "note": "no user has opted in to alert notifications",
            "alerts_considered": len(alerts),
            "email_configured": email_ready,
            "push_configured": push_ready,
        }
        return result

    sent = failed = skipped = 0
    considered = 0
    assigned_districts = await load_assigned_districts(
        db, [user.id for _sub, user, _tokens in subscribers if user.role in DISTRICT_SCOPED_ROLES]
    )

    for alert in alerts:
        recipients = recipients_for(
            subscribers,
            hazard=alert.hazard,
            severity=alert.severity,
            province=alert.province,
            region_id=alert.region_id,
            assigned_districts=assigned_districts,
        )
        if not recipients:
            continue

        message = render_message(alert)
        data = push_data(alert)

        for recipient in recipients:
            if recipient.email_enabled:
                key = (alert.alert_id, alert.severity, CHANNEL_EMAIL, recipient.email)
                row = ledger.get(key)
                if _should_attempt(row, email_ready):
                    considered += 1
                    if email_ready:
                        outcome = await channels.send_email(
                            to_email=recipient.email,
                            subject=message["subject"],
                            text_body=message["text"],
                            html_body=message["html"],
                        )
                    else:
                        outcome = channels.DeliveryResult(
                            status=DELIVERY_SKIPPED,
                            error="; ".join(status["email"]["missing_configuration"])
                            + " is not configured",
                        )
                    _record(
                        db,
                        row,
                        alert=alert,
                        channel=CHANNEL_EMAIL,
                        recipient=recipient.email,
                        user_id=recipient.user_id,
                        result=outcome,
                    )
                    sent += outcome.status == DELIVERY_SENT
                    failed += outcome.status == DELIVERY_FAILED
                    skipped += outcome.status == DELIVERY_SKIPPED

            if not recipient.push_enabled:
                continue

            for token in recipient.device_tokens:
                if token in retired_tokens:
                    continue
                key = (alert.alert_id, alert.severity, CHANNEL_PUSH, token)
                row = ledger.get(key)
                if not _should_attempt(row, push_ready):
                    continue
                considered += 1
                if push_ready:
                    outcome = await channels.send_push(
                        token=token,
                        title=message["push_title"],
                        body=message["push_body"],
                        data=data,
                    )
                else:
                    outcome = channels.DeliveryResult(
                        status=DELIVERY_SKIPPED,
                        error="; ".join(status["push"]["missing_configuration"])
                        + " is not configured",
                    )
                _record(
                    db,
                    row,
                    alert=alert,
                    channel=CHANNEL_PUSH,
                    recipient=token,
                    user_id=recipient.user_id,
                    result=outcome,
                )
                sent += outcome.status == DELIVERY_SENT
                failed += outcome.status == DELIVERY_FAILED
                skipped += outcome.status == DELIVERY_SKIPPED

                if outcome.permanent_failure:
                    # An uninstalled app or a rotated token. Retiring it stops a
                    # nightly retry that can never succeed.
                    retired_tokens[token] = (
                        outcome.detail.get("fcm_error") or "permanent delivery failure"
                    )

    if retired_tokens:
        for row in (
            await db.execute(
                select(DeviceToken).where(DeviceToken.token.in_(list(retired_tokens)))
            )
        ).scalars().all():
            row.is_active = False
            row.retired_reason = retired_tokens[row.token][:128]

    await db.commit()

    result.records_out = sent
    result.details = {
        "alerts_considered": len(alerts),
        "deliveries_attempted": considered,
        "sent": sent,
        "failed": failed,
        "skipped": skipped,
        "tokens_retired": len(retired_tokens),
        "email_configured": email_ready,
        "push_configured": push_ready,
    }
    # A cycle that could not deliver is not a successful cycle, and must not be
    # reported as one on the pipeline page.
    if failed or skipped:
        result.status = "partial"
    logger.info("notifications: %s", result.details)
    return result
