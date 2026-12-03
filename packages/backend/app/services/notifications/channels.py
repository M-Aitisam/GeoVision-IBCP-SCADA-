# packages/backend/app/services/notifications/channels.py
"""Section 9.7 — the two outbound delivery channels: SendGrid email, FCM push.

Both are plain HTTPS calls made with `httpx`, which the project already depends
on. Neither vendor SDK is installed: `sendgrid` would add a dependency for one
POST, and `firebase-admin` would add a large one for another, on a serverless
deployment where cold-start size is the cost that matters.

Three rules hold for both channels:

**Unconfigured is a reported state, never a silent success.** Every send returns
a `DeliveryResult`, and a missing key produces `status="skipped"` with the
variable that is absent named in the error. Nothing here can make an
undelivered alert look delivered.

**A failure is data, not an exception.** One bad address or one dead device
token must not abort a cycle that still has alerts to deliver, so network and
API errors are caught here and returned. Only genuinely unexpected errors
propagate.

**Credentials are never logged.** Keys are read, used and not echoed — not in a
log line, not in an error message, not in the stored ledger row.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Optional

import httpx

from app.core.config import settings

logger = logging.getLogger(__name__)

SENDGRID_URL = "https://api.sendgrid.com/v3/mail/send"
FCM_URL_TEMPLATE = "https://fcm.googleapis.com/v1/projects/{project}/messages:send"
FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"

# Both APIs answer in well under a second in normal operation. A cycle
# delivering to many recipients must not be able to hang on one of them.
REQUEST_TIMEOUT_SECONDS = 15.0

# Transient failures (network errors, timeouts, HTTP 429 and 5xx) are retried
# within the same send, briefly: the nightly cycle retries a failed row again
# later, so this only absorbs a momentary blip without waiting a whole day.
TRANSIENT_ATTEMPTS = 3
TRANSIENT_BACKOFF_SECONDS = 1.0
MAX_RETRY_AFTER_SECONDS = 10.0
TRANSIENT_HTTP_STATUS = frozenset({429, 500, 502, 503, 504})

STATUS_SENT = "sent"
STATUS_FAILED = "failed"
STATUS_SKIPPED = "skipped"


@dataclass
class DeliveryResult:
    """Outcome of one delivery attempt to one recipient."""

    status: str
    error: Optional[str] = None
    detail: dict[str, Any] = field(default_factory=dict)
    # Set when the provider says this recipient will never be deliverable — an
    # FCM token for an app that has been uninstalled. The caller retires it
    # instead of retrying nightly forever.
    permanent_failure: bool = False

    @property
    def sent(self) -> bool:
        return self.status == STATUS_SENT


def _skipped(reason: str) -> DeliveryResult:
    return DeliveryResult(status=STATUS_SKIPPED, error=reason)


async def _post_with_retry(
    url: str, *, json_body: dict[str, Any], headers: dict[str, str]
) -> tuple[httpx.Response, int]:
    """POST, retrying transient failures; returns the last response and attempts.

    A network error on the final attempt propagates (httpx.HTTPError) for the
    caller to record. The headers carry credentials and are never logged.
    """
    attempt = 0
    while True:
        attempt += 1
        try:
            async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
                response = await client.post(url, json=json_body, headers=headers)
        except httpx.HTTPError as exc:
            if attempt >= TRANSIENT_ATTEMPTS:
                raise
            logger.info("delivery attempt %d failed (%s); retrying", attempt, type(exc).__name__)
            await asyncio.sleep(TRANSIENT_BACKOFF_SECONDS * 2 ** (attempt - 1))
            continue
        if response.status_code not in TRANSIENT_HTTP_STATUS or attempt >= TRANSIENT_ATTEMPTS:
            return response, attempt
        wait = TRANSIENT_BACKOFF_SECONDS * 2 ** (attempt - 1)
        try:
            wait = max(wait, float(response.headers.get("Retry-After", 0)))
        except ValueError:
            pass
        logger.info("delivery attempt %d got HTTP %d; retrying", attempt, response.status_code)
        await asyncio.sleep(min(wait, MAX_RETRY_AFTER_SECONDS))


# ---------------------------------------------------------------------------
# Email — SendGrid v3 Mail Send
# ---------------------------------------------------------------------------


async def send_email(
    *,
    to_email: str,
    subject: str,
    text_body: str,
    html_body: Optional[str] = None,
) -> DeliveryResult:
    """Send one alert email. Never raises for an API or network failure."""
    if not settings.SENDGRID_API_KEY:
        return _skipped("SENDGRID_API_KEY is not configured")
    if not settings.SENDGRID_FROM_EMAIL:
        return _skipped("SENDGRID_FROM_EMAIL is not configured")

    content: list[dict[str, str]] = [{"type": "text/plain", "value": text_body}]
    if html_body:
        # SendGrid requires text/plain first, then text/html.
        content.append({"type": "text/html", "value": html_body})

    payload = {
        "personalizations": [{"to": [{"email": to_email}]}],
        "from": {
            "email": settings.SENDGRID_FROM_EMAIL,
            "name": settings.SENDGRID_FROM_NAME,
        },
        "subject": subject,
        "content": content,
    }

    try:
        response, tries = await _post_with_retry(
            SENDGRID_URL,
            json_body=payload,
            headers={
                "Authorization": f"Bearer {settings.SENDGRID_API_KEY}",
                "Content-Type": "application/json",
            },
        )
    except httpx.HTTPError as exc:
        return DeliveryResult(
            status=STATUS_FAILED,
            error=f"{type(exc).__name__}: {exc}",
            detail={"tries": TRANSIENT_ATTEMPTS},
        )

    if response.status_code in (200, 202):
        return DeliveryResult(
            status=STATUS_SENT,
            detail={
                "http_status": response.status_code,
                "tries": tries,
                # SendGrid's own id for the batch, for support tickets.
                "message_id": response.headers.get("X-Message-Id"),
            },
        )

    # 400 on a malformed address and 403 on an unverified sender are permanent:
    # retrying them nightly cannot help.
    permanent = response.status_code in (400, 403, 413)
    return DeliveryResult(
        status=STATUS_FAILED,
        error=f"SendGrid HTTP {response.status_code}: {_truncate(response.text)}",
        detail={"http_status": response.status_code, "tries": tries},
        permanent_failure=permanent,
    )


# ---------------------------------------------------------------------------
# Push — Firebase Cloud Messaging HTTP v1
# ---------------------------------------------------------------------------


def _credentials_json() -> str:
    """FCM service-account JSON from FCM_CREDENTIALS.

    Accepts the raw JSON, a path to the downloaded .json, or base64 of either —
    the same three shapes `app.ingestion.config.service_account_key` accepts, so
    the project has one convention for supplying a Google key. The value itself
    is never echoed; errors describe its shape.
    """
    raw = (settings.FCM_CREDENTIALS or "").strip().strip('"').strip("'")
    if not raw:
        raise ValueError("FCM_CREDENTIALS is not configured")

    if raw.startswith("{"):
        return raw

    try:
        candidate = Path(raw)
        if candidate.is_file():
            text = candidate.read_text(encoding="utf-8").strip()
            if not text.startswith("{"):
                raise ValueError(
                    f"FCM_CREDENTIALS points at {candidate}, but that file is not "
                    "a JSON service-account key."
                )
            return text
    except OSError:
        # Not a usable path (too long, illegal characters); fall through.
        pass

    try:
        decoded = base64.b64decode(raw, validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError) as exc:
        raise ValueError(
            "FCM_CREDENTIALS is neither JSON, a path to a key file, nor valid "
            f"base64 (got {len(raw)} characters)."
        ) from exc
    if not decoded.lstrip().startswith("{"):
        raise ValueError(
            "FCM_CREDENTIALS decoded from base64 but is not a JSON object."
        )
    return decoded


def _mint_access_token() -> str:
    """Blocking OAuth2 token mint for FCM. Called off the event loop.

    google-auth is already a dependency (Earth Engine uses it), so no new
    package is needed for this. The token is short-lived and is not cached here:
    a cycle sends its pushes within seconds of each other, and caching a
    credential across serverless invocations is how stale-token bugs happen.
    """
    from google.auth.transport.requests import Request
    from google.oauth2 import service_account

    info = json.loads(_credentials_json())
    creds = service_account.Credentials.from_service_account_info(
        info, scopes=[FCM_SCOPE]
    )
    creds.refresh(Request())
    if not creds.token:
        raise ValueError("FCM credentials refreshed but produced no access token")
    return str(creds.token)


async def send_push(
    *,
    token: str,
    title: str,
    body: str,
    data: Optional[dict[str, str]] = None,
) -> DeliveryResult:
    """Send one push to one device token. Never raises for an API failure."""
    if not settings.FCM_PROJECT_ID:
        return _skipped("FCM_PROJECT_ID is not configured")
    if not settings.FCM_CREDENTIALS:
        return _skipped("FCM_CREDENTIALS is not configured")

    try:
        access_token = await asyncio.to_thread(_mint_access_token)
    except Exception as exc:  # noqa: BLE001 - a bad key must not abort the cycle
        # Deliberately not logging the exception object at error level with the
        # credential in scope; the message names the shape, never the material.
        logger.warning("FCM token mint failed: %s", type(exc).__name__)
        return DeliveryResult(
            status=STATUS_FAILED,
            error=f"could not mint an FCM access token: {type(exc).__name__}: {exc}",
        )

    # FCM data values must all be strings; anything else is rejected outright.
    payload = {
        "message": {
            "token": token,
            "notification": {"title": title, "body": body},
            "data": {k: str(v) for k, v in (data or {}).items()},
        }
    }

    url = FCM_URL_TEMPLATE.format(project=settings.FCM_PROJECT_ID)
    try:
        response, tries = await _post_with_retry(
            url,
            json_body=payload,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json",
            },
        )
    except httpx.HTTPError as exc:
        return DeliveryResult(
            status=STATUS_FAILED,
            error=f"{type(exc).__name__}: {exc}",
            detail={"tries": TRANSIENT_ATTEMPTS},
        )

    if response.status_code == 200:
        name = None
        try:
            name = response.json().get("name")
        except ValueError:
            pass
        return DeliveryResult(status=STATUS_SENT, detail={"message_name": name, "tries": tries})

    # UNREGISTERED (404) means the app was uninstalled or the token rotated;
    # INVALID_ARGUMENT (400) means the token is malformed. Both are permanent
    # for this token, and the caller retires it.
    fcm_error = _fcm_error_status(response)
    permanent = response.status_code in (400, 404) or fcm_error in (
        "UNREGISTERED",
        "INVALID_ARGUMENT",
    )
    return DeliveryResult(
        status=STATUS_FAILED,
        error=f"FCM HTTP {response.status_code}: {_truncate(response.text)}",
        detail={"http_status": response.status_code, "fcm_error": fcm_error, "tries": tries},
        permanent_failure=permanent,
    )


def _fcm_error_status(response: httpx.Response) -> Optional[str]:
    """The FCM error enum, when the body carries one."""
    try:
        body = response.json()
    except ValueError:
        return None
    if not isinstance(body, dict):
        return None
    error = body.get("error")
    if not isinstance(error, dict):
        return None
    for item in error.get("details") or []:
        if isinstance(item, dict) and item.get("errorCode"):
            return str(item["errorCode"])
    status = error.get("status")
    return str(status) if status else None


def _truncate(text: str, limit: int = 300) -> str:
    """Provider error bodies can be long; the ledger column is not a log file."""
    text = (text or "").strip().replace("\n", " ")
    return text if len(text) <= limit else text[: limit - 1] + "…"


# ---------------------------------------------------------------------------
# Configuration visibility
# ---------------------------------------------------------------------------


def channel_status() -> dict[str, dict[str, Any]]:
    """What each channel can actually do right now, and why not if it cannot.

    Read by `GET /notifications/status` so the dashboard can tell an operator
    that email delivery is unconfigured rather than leaving them to wonder why
    nothing arrives.
    """
    email_missing = [
        name
        for name, value in (
            ("SENDGRID_API_KEY", settings.SENDGRID_API_KEY),
            ("SENDGRID_FROM_EMAIL", settings.SENDGRID_FROM_EMAIL),
        )
        if not value
    ]
    push_missing = [
        name
        for name, value in (
            ("FCM_PROJECT_ID", settings.FCM_PROJECT_ID),
            ("FCM_CREDENTIALS", settings.FCM_CREDENTIALS),
        )
        if not value
    ]
    return {
        "email": {
            "provider": "SendGrid",
            "configured": not email_missing,
            "missing_configuration": email_missing,
            "from_email": settings.SENDGRID_FROM_EMAIL,
        },
        "push": {
            "provider": "Firebase Cloud Messaging (HTTP v1)",
            "configured": not push_missing,
            "missing_configuration": push_missing,
            "project_id": settings.FCM_PROJECT_ID,
        },
    }
