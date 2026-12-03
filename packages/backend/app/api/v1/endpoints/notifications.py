# packages/backend/app/api/v1/endpoints/notifications.py
"""Section 9.7 — notification preferences, device registration, delivery record.

Alerts themselves stay where they were: `/intelligence/alerts` lists them and
`/field/alerts/{id}/transition` moves them. Nothing here duplicates either. This
router owns only the delivery side — who has asked to be told, where to push, and
what was actually sent.

Every route is scoped to the calling user's own preferences and devices, with one
exception: the per-alert delivery record is operator-gated, because it lists other
people's email addresses.

`GET /notifications/status` exists so the dashboard can state plainly that email
or push delivery is unconfigured on the server, rather than leaving an operator to
work out why a subscription they saved produces nothing.
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, limiter, require_operator
from app.databases.timestampdb.models import utcnow
from app.databases.timestampdb.notifications import (
    CHANNELS,
    AlertNotification,
    AlertSubscription,
    DeviceToken,
)
from app.db.database import get_db
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence.hazards import (
    HAZARD_CROP,
    HAZARD_DROUGHT,
    HAZARD_FLOOD,
    HAZARD_HEAT,
    HAZARD_MULTI,
)
from app.services.notifications import channels

router = APIRouter()

# Hazards a subscription may name. The alert engine's own keys plus the forecast
# hazard, so a subscriber can opt out of predictive alerts while keeping
# current-state ones — they are different in kind and some operators will want
# only one.
SUBSCRIBABLE_HAZARDS = (
    HAZARD_DROUGHT,
    HAZARD_FLOOD,
    HAZARD_HEAT,
    HAZARD_CROP,
    HAZARD_MULTI,
    alert_rules.HAZARD_DROUGHT_FORECAST,
)

PLATFORMS = ("android", "ios", "web")

# Defaults for a user who has never saved preferences. Both channels off: an
# account must opt in before anything is sent to it.
DEFAULT_SUBSCRIPTION: dict[str, Any] = {
    "email_enabled": False,
    "push_enabled": False,
    "min_severity": alert_rules.SEVERITY_WARNING,
    "hazards": None,
    "provinces": None,
}


# ---------------------------------------------------------------------------
# Subscriptions
# ---------------------------------------------------------------------------


class SubscriptionRequest(BaseModel):
    email_enabled: bool = False
    push_enabled: bool = False
    min_severity: str = alert_rules.SEVERITY_WARNING
    # null means every hazard / every province. An empty list means none, and is
    # stored as such rather than being coerced to "all", which would deliver the
    # opposite of what was asked for.
    hazards: Optional[list[str]] = None
    provinces: Optional[list[str]] = None

    @field_validator("min_severity")
    @classmethod
    def _known_severity(cls, v: str) -> str:
        v = v.strip().upper()
        if v not in alert_rules.SEVERITY_RANK:
            raise ValueError(
                f"min_severity must be one of {sorted(alert_rules.SEVERITY_RANK)}"
            )
        return v

    @field_validator("hazards")
    @classmethod
    def _known_hazards(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is None:
            return None
        unknown = sorted({h for h in v if h not in SUBSCRIBABLE_HAZARDS})
        if unknown:
            raise ValueError(
                f"unknown hazard(s) {unknown}; expected any of "
                f"{list(SUBSCRIBABLE_HAZARDS)}"
            )
        # De-duplicated but order-stable, so the saved value reads back as sent.
        return list(dict.fromkeys(v))

    @field_validator("provinces")
    @classmethod
    def _tidy_provinces(cls, v: Optional[list[str]]) -> Optional[list[str]]:
        if v is None:
            return None
        return list(dict.fromkeys(p.strip() for p in v if p and p.strip()))


def _subscription_json(row: Optional[AlertSubscription]) -> dict[str, Any]:
    if row is None:
        return {**DEFAULT_SUBSCRIPTION, "exists": False, "updated_at": None}
    return {
        "email_enabled": row.email_enabled,
        "push_enabled": row.push_enabled,
        "min_severity": row.min_severity,
        "hazards": row.hazards,
        "provinces": row.provinces,
        "exists": True,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/subscription")
async def get_subscription(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The caller's own notification preferences.

    A user who has never saved any gets the defaults with `exists: false`, so the
    UI can distinguish "not set up" from "deliberately switched off".
    """
    row = await db.scalar(
        select(AlertSubscription).where(AlertSubscription.user_id == user.id)
    )
    return {
        "status": "success",
        "subscription": _subscription_json(row),
        "email": user.email,
        "severities": list(alert_rules.SEVERITY_RANK),
        "hazards": list(SUBSCRIBABLE_HAZARDS),
        "channels": channel_availability(),
    }


@router.put("/subscription")
async def put_subscription(
    request: SubscriptionRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Save the caller's own preferences. Upsert: one row per user."""
    row = await db.scalar(
        select(AlertSubscription).where(AlertSubscription.user_id == user.id)
    )
    if row is None:
        row = AlertSubscription(user_id=user.id)
        db.add(row)

    row.email_enabled = request.email_enabled
    row.push_enabled = request.push_enabled
    row.min_severity = request.min_severity
    row.hazards = request.hazards
    row.provinces = request.provinces
    row.updated_at = utcnow()

    await db.commit()
    await db.refresh(row)

    warnings = []
    availability = channel_availability()
    if request.email_enabled and not availability["email"]["configured"]:
        warnings.append(
            "Email delivery is not configured on the server, so email alerts "
            "will be recorded as skipped rather than sent."
        )
    if request.push_enabled and not availability["push"]["configured"]:
        warnings.append(
            "Push delivery is not configured on the server, so push alerts "
            "will be recorded as skipped rather than sent."
        )
    if request.push_enabled:
        devices = await db.scalar(
            select(DeviceToken).where(
                DeviceToken.user_id == user.id, DeviceToken.is_active.is_(True)
            )
        )
        if devices is None:
            warnings.append(
                "Push is enabled but no device is registered to this account, so "
                "there is nowhere to send to. Register one from the mobile app."
            )

    return {
        "status": "success",
        "subscription": _subscription_json(row),
        # Saved is saved; these say what saving will and will not achieve rather
        # than pretending the preference is fully operational.
        "warnings": warnings,
    }


# ---------------------------------------------------------------------------
# Device tokens (FCM)
# ---------------------------------------------------------------------------


class DeviceRequest(BaseModel):
    token: str = Field(min_length=16, max_length=255)
    platform: str = "android"

    @field_validator("platform")
    @classmethod
    def _known_platform(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in PLATFORMS:
            raise ValueError(f"platform must be one of {list(PLATFORMS)}")
        return v


@router.post("/devices", status_code=201)
async def register_device(
    request: DeviceRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Register (or re-register) an FCM token for the calling user.

    Re-registering an existing token reassigns it to the caller and reactivates
    it. That is deliberate: the same device can be handed to a different person,
    and leaving the previous owner attached would send them alerts they are no
    longer entitled to.
    """
    row = await db.scalar(select(DeviceToken).where(DeviceToken.token == request.token))
    if row is None:
        row = DeviceToken(token=request.token, user_id=user.id)
        db.add(row)
    row.user_id = user.id
    row.platform = request.platform
    row.is_active = True
    row.retired_reason = None
    row.last_seen_at = utcnow()

    await db.commit()
    return {
        "status": "success",
        "device": {"platform": row.platform, "is_active": row.is_active},
        "push_configured": channel_availability()["push"]["configured"],
    }


@router.get("/devices")
async def list_devices(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """The caller's registered devices.

    Tokens are not returned in full: they are push credentials, and the UI only
    needs to show that a device exists and whether it is still live.
    """
    rows = (
        await db.execute(
            select(DeviceToken)
            .where(DeviceToken.user_id == user.id)
            .order_by(desc(DeviceToken.last_seen_at))
        )
    ).scalars().all()
    return {
        "status": "success",
        "count": len(rows),
        "devices": [
            {
                "token_suffix": r.token[-8:],
                "platform": r.platform,
                "is_active": r.is_active,
                "retired_reason": r.retired_reason,
                "registered_at": r.registered_at.isoformat(),
                "last_seen_at": r.last_seen_at.isoformat(),
            }
            for r in rows
        ],
    }


@router.delete("/devices/{token}")
async def unregister_device(
    token: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Remove one of the caller's own device tokens."""
    row = await db.scalar(
        select(DeviceToken).where(
            DeviceToken.token == token, DeviceToken.user_id == user.id
        )
    )
    if row is None:
        raise HTTPException(status_code=404, detail="no such device for this account")
    await db.delete(row)
    await db.commit()
    return {"status": "success"}


# ---------------------------------------------------------------------------
# Delivery record and channel status
# ---------------------------------------------------------------------------


def channel_availability() -> dict[str, Any]:
    return channels.channel_status()


@router.get("/status")
async def notification_status(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Whether delivery can actually happen, and the caller's own setup.

    Deliberately honest about unconfigured channels. A preferences panel that
    looks functional while the server cannot send is worse than one that says so.
    """
    subscription = await db.scalar(
        select(AlertSubscription).where(AlertSubscription.user_id == user.id)
    )
    devices = (
        await db.execute(
            select(DeviceToken).where(
                DeviceToken.user_id == user.id, DeviceToken.is_active.is_(True)
            )
        )
    ).scalars().all()

    return {
        "status": "success",
        "channels": channel_availability(),
        # The dashboard reads gv_alerts directly, so there is no delivery to
        # configure or to fail for the web channel. Stated rather than omitted so
        # the UI does not have to assume it.
        "web": {"configured": True, "detail": "The Alert Center reads alerts directly."},
        "subscription": _subscription_json(subscription),
        "active_devices": len(devices),
    }


@router.get("/alerts/{alert_id}")
async def alert_deliveries(
    alert_id: str,
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(require_operator),
):
    """Every delivery attempt recorded for one alert.

    Operator-gated: the rows name other users' email addresses. Push tokens are
    truncated for the same reason they are in /devices.
    """
    rows = (
        await db.execute(
            select(AlertNotification)
            .where(AlertNotification.alert_id == alert_id)
            .order_by(AlertNotification.created_at)
        )
    ).scalars().all()

    return {
        "status": "success",
        "alert_id": alert_id,
        "count": len(rows),
        "channels": list(CHANNELS),
        "deliveries": [
            {
                "channel": r.channel,
                "severity": r.severity,
                "recipient": (
                    r.recipient if r.channel == "email" else f"…{r.recipient[-8:]}"
                ),
                "status": r.status,
                "attempts": r.attempts,
                "error": r.error,
                "created_at": r.created_at.isoformat(),
                "sent_at": r.sent_at.isoformat() if r.sent_at else None,
            }
            for r in rows
        ],
    }


@router.post("/test")
@limiter.limit("3/minute")
async def send_test_notification(
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """Send a clearly labelled test message to the caller, and only the caller.

    Confirms end to end that SendGrid / FCM are configured and reachable.
    Never addresses anyone else (the recipient is the authenticated user's own
    email and active devices, not a request parameter), never touches the
    alert ledger, and reports each channel's outcome, including "skipped"
    with the missing setting named, rather than claiming success.
    """
    subject = "[TEST] GeoVision AI alert delivery check"
    text_body = (
        "This is a test message requested from the GeoVision AI dashboard to "
        "confirm that alert delivery works. It is not an alert.\n\n"
        + alert_rules.DISCLAIMER
    )
    outcomes: dict[str, Any] = {}
    if not user.email:
        outcomes["email"] = {"status": "skipped", "error": "your account has no email address"}
    else:
        r = await channels.send_email(to_email=user.email, subject=subject, text_body=text_body)
        outcomes["email"] = {"status": r.status, "error": r.error, "tries": r.detail.get("tries")}

    tokens = (
        await db.execute(
            select(DeviceToken.token).where(
                DeviceToken.user_id == user.id, DeviceToken.is_active.is_(True)
            )
        )
    ).scalars().all()
    pushes = []
    for token in tokens:
        r = await channels.send_push(
            token=token, title="GeoVision AI test", body="Alert delivery check (not an alert)",
            data={"is_test": "true", "is_official_warning": "false"},
        )
        pushes.append({"status": r.status, "error": r.error})
    outcomes["push"] = pushes or [{"status": "skipped", "error": "no active device registered"}]

    delivered = outcomes["email"]["status"] == "sent" or any(p["status"] == "sent" for p in pushes)
    return {"status": "success" if delivered else "not_delivered", "channels": outcomes}
