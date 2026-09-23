# packages/backend/app/databases/timestampdb/notifications.py
"""Section 9.7 — alert notification delivery: who wants what, and what was sent.

Three tables, each answering one question the alert engine cannot:

  gv_alert_subscriptions  who wants to be told, about what, through which channel
  gv_device_tokens        where to push, per user and device
  gv_alert_notifications  what was actually attempted, and what happened

The last is not a log for its own sake. It is the **notification-level**
deduplication key, and it is separate from the alert-level one for a reason:
`gv_alerts.dedupe_key` stops an ongoing hazard becoming a new alert every
night, but an alert that is merely refreshed must also not be re-sent. Identity
of a delivery is (alert, severity band, channel, recipient) — so an ongoing
WARNING sends once, and an escalation to CRITICAL sends again because the band
changed.

Alert history itself stays in `gv_alerts` / `gv_alert_history`. Nothing here
duplicates it; these tables only describe delivery.
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.database import Base
from app.databases.timestampdb.models import utcnow

# Channel names. `web` is deliberately absent: the dashboard reads gv_alerts
# directly, so there is no delivery to record or to fail.
CHANNEL_EMAIL = "email"
CHANNEL_PUSH = "push"
CHANNELS = (CHANNEL_EMAIL, CHANNEL_PUSH)

DELIVERY_SENT = "sent"
DELIVERY_FAILED = "failed"
DELIVERY_SKIPPED = "skipped"


class AlertSubscription(Base):
    """One user's notification preferences. Opt-in.

    Absent row means no notifications, which is the only safe default: mailing
    every registered account the moment a district crosses WATCH would train
    people to filter the sender, and the engine's own suppression work would be
    wasted downstream.

    `hazards` and `provinces` are null for "all". An empty list is a different
    thing — the user narrowed it to nothing — and is preserved as such rather
    than being read back as "all".
    """

    __tablename__ = "gv_alert_subscriptions"

    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )

    email_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    push_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    # Alert-engine severity (WATCH | ADVISORY | WARNING | CRITICAL). Anything
    # ranked below this is not delivered to this user.
    min_severity: Mapped[str] = mapped_column(String(16), nullable=False, default="WARNING")

    hazards: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)
    provinces: Mapped[Optional[list]] = mapped_column(JSONB, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


class DeviceToken(Base):
    """An FCM registration token for one device belonging to one user.

    The token is the primary key, not (user, device): FCM reissues tokens and
    the same token can move between accounts on a shared device, in which case
    the row's `user_id` is simply updated. Keying by user would leave the stale
    owner able to receive the new owner's alerts.
    """

    __tablename__ = "gv_device_tokens"

    token: Mapped[str] = mapped_column(String(255), primary_key=True)
    user_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    platform: Mapped[str] = mapped_column(String(16), nullable=False, default="android")
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)

    # Set when FCM answers UNREGISTERED/INVALID_ARGUMENT for this token, so a
    # dead device is retired rather than retried nightly forever.
    retired_reason: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)

    registered_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )

    __table_args__ = (Index("ix_device_token_user", "user_id", "is_active"),)


class AlertNotification(Base):
    """One delivery attempt of one alert to one recipient on one channel.

    The unique constraint is the deduplication mechanism, so re-running the
    cascade cannot re-send. A failed row is retried in place (attempts
    increments) rather than inserted again, which is why retries do not need a
    separate queue table.
    """

    __tablename__ = "gv_alert_notifications"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)

    alert_id: Mapped[str] = mapped_column(String(64), nullable=False)
    # The severity band the alert held when this was sent. Part of the identity
    # so an escalation notifies again and a refresh does not.
    severity: Mapped[str] = mapped_column(String(16), nullable=False)
    channel: Mapped[str] = mapped_column(String(16), nullable=False)
    # Email address or FCM token. Kept so a delivery can be traced without
    # joining through a token table row that may since have been retired.
    recipient: Mapped[str] = mapped_column(String(255), nullable=False)
    user_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)

    status: Mapped[str] = mapped_column(String(16), nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    detail: Mapped[Optional[dict]] = mapped_column(JSONB, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, nullable=False
    )
    sent_at: Mapped[Optional[datetime]] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    __table_args__ = (
        UniqueConstraint(
            "alert_id",
            "severity",
            "channel",
            "recipient",
            name="uq_alert_notification_identity",
        ),
        Index("ix_alert_notification_alert", "alert_id", "created_at"),
        Index("ix_alert_notification_status", "status", "created_at"),
    )
