# packages/backend/app/services/notifications/__init__.py
"""Section 9.7 — alert notification delivery.

`channels` holds the two outbound transports (SendGrid email, FCM push);
`service` decides who gets told and records what was attempted. Import from here
rather than reaching into the submodules.
"""
from app.services.notifications.channels import (
    DeliveryResult,
    channel_status,
    send_email,
    send_push,
)
from app.services.notifications.service import (
    dispatch_notifications,
    load_subscribers,
    recipients_for,
    render_message,
    subscription_matches,
)

__all__ = [
    "DeliveryResult",
    "channel_status",
    "send_email",
    "send_push",
    "dispatch_notifications",
    "load_subscribers",
    "recipients_for",
    "render_message",
    "subscription_matches",
]
