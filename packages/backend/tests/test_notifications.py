# packages/backend/tests/test_notifications.py
"""Section 9.7 — flood severity mapping, predicted escalation, delivery dedup.

Pure unit tests, no database and no network, in the same style as the rest of the
suite. The delivery channels are exercised against a stubbed httpx transport
rather than SendGrid or FCM: a test that needs a real API key is a test that does
not run.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from typing import Any, Optional

import httpx
import pytest

from app.databases.timestampdb.notifications import (
    CHANNEL_EMAIL,
    DELIVERY_FAILED,
    DELIVERY_SENT,
    DELIVERY_SKIPPED,
)
from app.intelligence import alerts as rules
from app.intelligence import flood as flood_engine
from app.intelligence.hazards import (
    HAZARD_DROUGHT,
    HAZARD_FLOOD,
    HazardResult,
    LEVEL_EXTREME,
    LEVEL_MODERATE,
    LEVEL_NORMAL,
    LEVEL_SEVERE,
    LEVEL_WATCH,
)
from app.services.notifications import channels, service

TODAY = date(2026, 9, 23)


# ===========================================================================
# Flood detection alerts
# ===========================================================================
#
# Flood speaks NONE < MINOR < MODERATE < MAJOR < SEVERE. Two of those bands are
# absent from the single-hazard scale, and an unmapped level is read as "below
# the alerting floor" — so MAJOR, the second-worst flood there is, raised nothing.


def flood_result(level: str, score: float = 70.0, confidence: float = 0.8):
    return HazardResult(
        hazard=HAZARD_FLOOD, score=score, level=level, confidence=confidence,
        contributors=[], primary_driver="New surface water extent",
        reason="test", status="ok",
    )


@pytest.mark.parametrize(
    "level,expected",
    [
        (flood_engine.NONE, None),
        (flood_engine.MINOR, rules.SEVERITY_WATCH),
        (flood_engine.MODERATE, rules.SEVERITY_ADVISORY),
        (flood_engine.MAJOR, rules.SEVERITY_WARNING),
        (flood_engine.SEVERE, rules.SEVERITY_CRITICAL),
    ],
)
def test_every_flood_band_maps_to_a_severity(level, expected):
    assert rules.severity_for(level, HAZARD_FLOOD) == expected


def test_major_flood_raises_an_alert():
    """The regression this fixes: MAJOR produced no alert at all."""
    decision = rules.evaluate(
        flood_result(flood_engine.MAJOR), region_id="R1", reference_date=TODAY,
        consecutive_periods=1,
    )
    assert decision.action == "raise"
    assert decision.severity == rules.SEVERITY_WARNING


def test_major_flood_does_not_close_an_open_alert():
    """It used to read as 'returned to normal' and resolve a live flood alert."""
    decision = rules.evaluate(
        flood_result(flood_engine.MAJOR), region_id="R1", reference_date=TODAY,
        consecutive_periods=1, existing_severity=rules.SEVERITY_ADVISORY,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "escalate"


def test_minor_flood_alerts_at_watch():
    decision = rules.evaluate(
        flood_result(flood_engine.MINOR, score=12.0), region_id="R1",
        reference_date=TODAY, consecutive_periods=1,
    )
    assert decision.action == "raise"
    assert decision.severity == rules.SEVERITY_WATCH


def test_flood_returning_to_none_still_closes_the_alert():
    decision = rules.evaluate(
        flood_result(flood_engine.NONE, score=0.0), region_id="R1",
        reference_date=TODAY, consecutive_periods=1,
        existing_severity=rules.SEVERITY_WARNING, existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "deescalate"


def test_same_flood_band_updates_rather_than_re_raising():
    """The same flood event on the next cycle is one event, not two."""
    decision = rules.evaluate(
        flood_result(flood_engine.MAJOR), region_id="R1", reference_date=TODAY,
        consecutive_periods=4, existing_severity=rules.SEVERITY_WARNING,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "update"


def test_flood_mapping_does_not_change_the_other_hazards():
    """SEVERE means WARNING for drought and CRITICAL for flood; both must hold."""
    assert rules.severity_for(LEVEL_SEVERE) == rules.SEVERITY_WARNING
    assert rules.severity_for(LEVEL_SEVERE, HAZARD_DROUGHT) == rules.SEVERITY_WARNING
    assert rules.severity_for(LEVEL_SEVERE, HAZARD_FLOOD) == rules.SEVERITY_CRITICAL
    assert rules.severity_for(LEVEL_EXTREME, HAZARD_DROUGHT) == rules.SEVERITY_CRITICAL


# ===========================================================================
# ML-predicted escalation
# ===========================================================================


def forecast(
    predicted: str,
    current: Optional[str],
    confidence: float = 0.8,
    **kwargs,
):
    return rules.evaluate_forecast(
        region_id="R1",
        reference_date=TODAY,
        predicted_level=predicted,
        current_level=current,
        confidence=confidence,
        lead_time_weeks=2,
        forecast_target_date=date(2026, 10, 7),
        model_version="v1",
        **kwargs,
    )


def test_predicted_escalation_raises_a_forecast_alert():
    decision = forecast(LEVEL_SEVERE, LEVEL_MODERATE)
    assert decision.action == "raise"
    assert decision.hazard == rules.HAZARD_DROUGHT_FORECAST
    assert decision.severity == rules.SEVERITY_WARNING
    assert decision.rule_id == "drought_forecast.predicted_escalation"


def test_forecast_alert_is_separate_from_the_current_state_alert():
    """Predicted SEVERE and current MODERATE are two situations, not one."""
    decision = forecast(LEVEL_SEVERE, LEVEL_MODERATE)
    assert decision.hazard != HAZARD_DROUGHT
    assert rules.dedupe_key(decision.hazard, "R1", decision.severity) != rules.dedupe_key(
        HAZARD_DROUGHT, "R1", decision.severity
    )


def test_no_predicted_escalation_produces_no_alert():
    decision = forecast(LEVEL_SEVERE, LEVEL_SEVERE)
    assert decision.action == "none"
    assert decision.suppressed_by == "no_predicted_escalation"


def test_predicted_improvement_produces_no_alert():
    decision = forecast(LEVEL_WATCH, LEVEL_EXTREME)
    assert decision.action == "none"
    assert decision.suppressed_by == "no_predicted_escalation"


def test_escalation_from_an_unscored_region_still_alerts():
    """No current score and a predicted SEVERE is exactly the case to warn on."""
    decision = forecast(LEVEL_SEVERE, None)
    assert decision.action == "raise"


def test_trivial_predicted_step_is_below_the_forecast_floor():
    """NORMAL -> WATCH is inside the model's error bars."""
    decision = forecast(LEVEL_WATCH, LEVEL_NORMAL)
    assert decision.action == "none"
    assert decision.suppressed_by == "below_forecast_floor"


def test_low_model_confidence_does_not_alert():
    decision = forecast(LEVEL_EXTREME, LEVEL_MODERATE, confidence=0.4)
    assert decision.action == "none"
    assert decision.suppressed_by == "low_confidence"


def test_forecast_confidence_floor_is_stricter_than_the_score_floor():
    """A model's own class probability is not a data-coverage confidence."""
    assert rules.MIN_FORECAST_CONFIDENCE > rules.MIN_ALERT_CONFIDENCE


def test_unknown_predicted_level_is_rejected_not_guessed():
    decision = forecast("SOMEWHAT_DRY", LEVEL_NORMAL)
    assert decision.action == "none"
    assert decision.suppressed_by == "insufficient_data"


def test_forecast_evidence_records_what_the_model_said():
    decision = forecast(LEVEL_EXTREME, LEVEL_MODERATE, confidence=0.91)
    assert decision.evidence["predicted_level"] == LEVEL_EXTREME
    assert decision.evidence["current_level"] == LEVEL_MODERATE
    assert decision.evidence["model_confidence"] == 0.91
    assert decision.evidence["model_version"] == "v1"
    assert decision.evidence["is_forecast"] is True


def test_forecast_reason_states_the_lead_time():
    decision = forecast(LEVEL_SEVERE, LEVEL_MODERATE)
    assert "2 week(s)" in decision.reason
    assert "2026-10-07" in decision.reason


def test_ongoing_forecast_updates_rather_than_re_raising():
    decision = forecast(
        LEVEL_SEVERE,
        LEVEL_MODERATE,
        existing_severity=rules.SEVERITY_WARNING,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "update"


def test_worsening_forecast_escalates():
    decision = forecast(
        LEVEL_EXTREME,
        LEVEL_MODERATE,
        existing_severity=rules.SEVERITY_WARNING,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "escalate"
    assert decision.severity == rules.SEVERITY_CRITICAL


def test_forecast_does_not_wait_for_a_confirmation_cycle():
    """Lead time is the whole point; a persistence gate would spend it."""
    assert rules.PERSISTENCE_REQUIRED[rules.HAZARD_DROUGHT_FORECAST] == 1


# ===========================================================================
# Multi-hazard threshold crossing (existing behaviour, asserted for 9.7)
# ===========================================================================


def risk(level: str, score: float):
    return HazardResult(
        hazard="multi_hazard", score=score, level=level, confidence=0.8,
        contributors=[], reason="test", status="ok",
    )


def test_risk_crossing_into_a_higher_category_alerts():
    decision = rules.evaluate(
        risk("HIGH", 62.0), region_id="R1", reference_date=TODAY,
        consecutive_periods=2, existing_severity=rules.SEVERITY_WATCH,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "escalate"
    assert decision.severity == rules.SEVERITY_WARNING


def test_risk_staying_in_the_same_category_does_not_duplicate():
    decision = rules.evaluate(
        risk("HIGH", 65.0), region_id="R1", reference_date=TODAY,
        consecutive_periods=9, existing_severity=rules.SEVERITY_WARNING,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "update"


def test_risk_low_closes_rather_than_alerts():
    decision = rules.evaluate(
        risk("LOW", 10.0), region_id="R1", reference_date=TODAY,
        consecutive_periods=3, existing_severity=rules.SEVERITY_WARNING,
        existing_status=rules.STATUS_ACTIVE,
    )
    assert decision.action == "deescalate"


# ===========================================================================
# Subscription matching
# ===========================================================================


@dataclass
class FakeSubscription:
    min_severity: str = rules.SEVERITY_WARNING
    hazards: Optional[list] = None
    provinces: Optional[list] = None
    email_enabled: bool = True
    push_enabled: bool = False


def matches(sub, hazard=HAZARD_DROUGHT, severity=rules.SEVERITY_WARNING, province="Sindh"):
    return service.subscription_matches(
        sub, hazard=hazard, severity=severity, province=province
    )


def test_severity_below_the_floor_is_not_delivered():
    sub = FakeSubscription(min_severity=rules.SEVERITY_WARNING)
    assert not matches(sub, severity=rules.SEVERITY_ADVISORY)
    assert matches(sub, severity=rules.SEVERITY_WARNING)
    assert matches(sub, severity=rules.SEVERITY_CRITICAL)


def test_null_filters_mean_everything():
    sub = FakeSubscription(hazards=None, provinces=None)
    assert matches(sub, hazard=HAZARD_FLOOD, province="Punjab")


def test_an_empty_filter_list_means_nothing_not_everything():
    """The subscriber narrowed it to none; honouring that is the whole point."""
    assert not matches(FakeSubscription(hazards=[]))
    assert not matches(FakeSubscription(provinces=[]))


def test_hazard_filter_is_respected():
    sub = FakeSubscription(hazards=[HAZARD_FLOOD])
    assert matches(sub, hazard=HAZARD_FLOOD)
    assert not matches(sub, hazard=HAZARD_DROUGHT)


def test_province_filter_is_respected():
    sub = FakeSubscription(provinces=["Sindh"])
    assert matches(sub, province="Sindh")
    assert not matches(sub, province="Punjab")


def test_alert_with_no_province_is_not_guessed_into_a_filtered_subscription():
    assert not matches(FakeSubscription(provinces=["Sindh"]), province=None)


def test_unknown_min_severity_never_matches():
    """A corrupted preference must fail closed, not deliver everything."""
    assert not matches(FakeSubscription(min_severity="URGENT"))


@dataclass
class FakeUser:
    id: str = "u1"
    username: str = "operator"
    email: str = "operator@example.org"
    role: str = "operator"
    is_active: bool = True


def test_recipients_are_filtered_from_one_preloaded_set():
    """The stage loads subscribers once, not once per alert."""
    subscribers = [
        (FakeSubscription(min_severity=rules.SEVERITY_WARNING), FakeUser(), []),
        (
            FakeSubscription(min_severity=rules.SEVERITY_CRITICAL),
            FakeUser(id="u2", email="ndma@example.org"),
            [],
        ),
    ]
    warning = service.recipients_for(
        subscribers, hazard=HAZARD_DROUGHT, severity=rules.SEVERITY_WARNING,
        province="Sindh",
    )
    assert [r.email for r in warning] == ["operator@example.org"]

    critical = service.recipients_for(
        subscribers, hazard=HAZARD_DROUGHT, severity=rules.SEVERITY_CRITICAL,
        province="Sindh",
    )
    assert {r.email for r in critical} == {"operator@example.org", "ndma@example.org"}


def test_a_recipient_carries_their_device_tokens():
    subscribers = [
        (
            FakeSubscription(push_enabled=True),
            FakeUser(),
            ["tok-a", "tok-b"],
        )
    ]
    recipients = service.recipients_for(
        subscribers, hazard=HAZARD_DROUGHT, severity=rules.SEVERITY_CRITICAL,
        province="Sindh",
    )
    assert recipients[0].device_tokens == ["tok-a", "tok-b"]


# ===========================================================================
# Notification-level deduplication
# ===========================================================================


@dataclass
class FakeLedgerRow:
    status: str
    attempts: int = 1


def test_never_attempted_is_attempted():
    assert service._should_attempt(None)


def test_an_already_sent_delivery_is_not_repeated():
    """The nightly refresh of an ongoing alert must not re-send it."""
    assert not service._should_attempt(FakeLedgerRow(status=DELIVERY_SENT))


def test_a_skipped_delivery_is_not_churned_every_cycle():
    assert not service._should_attempt(FakeLedgerRow(status=DELIVERY_SKIPPED))


def test_a_failed_delivery_is_retried_up_to_the_ceiling():
    from app.core.config import settings

    assert service._should_attempt(FakeLedgerRow(status=DELIVERY_FAILED, attempts=1))
    assert not service._should_attempt(
        FakeLedgerRow(
            status=DELIVERY_FAILED, attempts=settings.NOTIFICATION_MAX_ATTEMPTS
        )
    )


def test_escalation_is_a_new_delivery_identity():
    """Dedup is per severity band, so an escalation notifies again."""
    sent = {("A1", rules.SEVERITY_WARNING, CHANNEL_EMAIL, "a@b.c"): FakeLedgerRow(DELIVERY_SENT)}
    assert not service._should_attempt(
        sent.get(("A1", rules.SEVERITY_WARNING, CHANNEL_EMAIL, "a@b.c"))
    )
    assert service._should_attempt(
        sent.get(("A1", rules.SEVERITY_CRITICAL, CHANNEL_EMAIL, "a@b.c"))
    )


# ===========================================================================
# Message rendering
# ===========================================================================


@dataclass
class FakeAlert:
    alert_id: str = "GV-DROUGHT-20260923-abc123"
    hazard: str = HAZARD_DROUGHT
    region_id: str = "40308"
    region_name: str = "Nasirabad"
    province: Optional[str] = "Balochistan"
    district: Optional[str] = "Nasirabad District"
    severity: str = rules.SEVERITY_WARNING
    previous_severity: Optional[str] = rules.SEVERITY_ADVISORY
    score: Optional[float] = 67.0
    confidence: Optional[float] = 0.82
    reason: str = "Rainfall 2.1 SD below the seasonal baseline for 3 cycles."
    rule_id: Optional[str] = "drought.escalation"
    first_detected: date = date(2026, 9, 20)
    reference_date: date = date(2026, 9, 23)


def test_message_carries_the_alert_facts():
    message = service.render_message(FakeAlert())
    assert "WARNING" in message["subject"]
    assert "Nasirabad" in message["subject"]
    for expected in ("GV-DROUGHT-20260923-abc123", "Balochistan", "67/100", "82%"):
        assert expected in message["text"]
    assert "Rainfall 2.1 SD below" in message["text"]


def test_every_channel_carries_the_disclaimer():
    """An alert forwarded out of the dashboard has to carry its own caveat."""
    message = service.render_message(FakeAlert())
    assert "not an official disaster warning" in message["text"].lower()
    assert "not an official disaster warning" in message["html"].lower()


def test_message_invents_no_operational_detail():
    """No population figures, no recommended actions — the system has none."""
    text = service.render_message(FakeAlert())["text"].lower()
    for invented in ("evacuat", "population affected", "casualt", "recommend"):
        assert invented not in text


def test_missing_score_and_confidence_are_omitted_not_zeroed():
    message = service.render_message(FakeAlert(score=None, confidence=None))
    assert "Score:" not in message["text"]
    assert "Confidence:" not in message["text"]


def test_html_body_escapes_interpolated_values():
    alert = FakeAlert(region_name="<script>x</script>", reason="a & b")
    html = service.render_message(alert)["html"]
    assert "<script>" not in html
    assert "&amp;" in html


def test_push_data_values_are_all_strings():
    """FCM rejects a data payload containing anything else."""
    data = service.push_data(FakeAlert())
    assert all(isinstance(v, str) for v in data.values())
    assert data["is_official_warning"] == "false"


# ===========================================================================
# Channels: unconfigured, failure, success
# ===========================================================================


@pytest.fixture
def no_channel_config(monkeypatch):
    from app.core.config import settings

    for name in (
        "SENDGRID_API_KEY",
        "SENDGRID_FROM_EMAIL",
        "FCM_PROJECT_ID",
        "FCM_CREDENTIALS",
    ):
        monkeypatch.setattr(settings, name, None, raising=False)


async def test_unconfigured_email_is_skipped_never_reported_as_sent(no_channel_config):
    result = await channels.send_email(
        to_email="a@b.c", subject="s", text_body="t"
    )
    assert result.status == DELIVERY_SKIPPED
    assert not result.sent
    assert "SENDGRID_API_KEY" in result.error


async def test_unconfigured_push_is_skipped_never_reported_as_sent(no_channel_config):
    result = await channels.send_push(token="t" * 20, title="x", body="y")
    assert result.status == DELIVERY_SKIPPED
    assert not result.sent
    assert "FCM_PROJECT_ID" in result.error


def test_channel_status_names_what_is_missing(no_channel_config):
    status = channels.channel_status()
    assert status["email"]["configured"] is False
    assert "SENDGRID_API_KEY" in status["email"]["missing_configuration"]
    assert status["push"]["configured"] is False
    assert "FCM_CREDENTIALS" in status["push"]["missing_configuration"]


def _stub_transport(monkeypatch, response: httpx.Response, captured: dict):
    """Replace httpx's network layer, so no test touches a real API."""
    original_init = httpx.AsyncClient.__init__

    def init(self, *args, **kwargs):
        def handler(request: httpx.Request) -> httpx.Response:
            captured["url"] = str(request.url)
            captured["headers"] = dict(request.headers)
            captured["body"] = request.content.decode("utf-8")
            return response

        kwargs["transport"] = httpx.MockTransport(handler)
        original_init(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", init)


async def test_configured_email_posts_to_sendgrid(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "SENDGRID_API_KEY", "sg-test-key", raising=False)
    monkeypatch.setattr(
        settings, "SENDGRID_FROM_EMAIL", "alerts@example.org", raising=False
    )

    captured: dict[str, Any] = {}
    _stub_transport(
        monkeypatch,
        httpx.Response(202, headers={"X-Message-Id": "mid-1"}),
        captured,
    )

    result = await channels.send_email(
        to_email="operator@example.org",
        subject="[WARNING] drought",
        text_body="body",
        html_body="<p>body</p>",
    )
    assert result.status == DELIVERY_SENT
    assert result.detail["message_id"] == "mid-1"
    assert captured["url"] == channels.SENDGRID_URL
    assert captured["headers"]["authorization"] == "Bearer sg-test-key"
    assert "operator@example.org" in captured["body"]


async def test_sendgrid_rejection_is_a_recorded_failure_not_an_exception(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "SENDGRID_API_KEY", "sg-test-key", raising=False)
    monkeypatch.setattr(
        settings, "SENDGRID_FROM_EMAIL", "alerts@example.org", raising=False
    )
    _stub_transport(monkeypatch, httpx.Response(403, text="unverified sender"), {})

    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_FAILED
    assert "403" in result.error
    # Permanent: retrying an unverified sender nightly cannot help.
    assert result.permanent_failure


async def test_network_error_is_a_recorded_failure(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "SENDGRID_API_KEY", "sg-test-key", raising=False)
    monkeypatch.setattr(
        settings, "SENDGRID_FROM_EMAIL", "alerts@example.org", raising=False
    )

    original_init = httpx.AsyncClient.__init__

    def init(self, *args, **kwargs):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("no route to host")

        kwargs["transport"] = httpx.MockTransport(handler)
        original_init(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", init)

    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_FAILED
    assert "ConnectError" in result.error


async def test_push_posts_to_fcm_http_v1(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "FCM_PROJECT_ID", "gv-project", raising=False)
    monkeypatch.setattr(settings, "FCM_CREDENTIALS", "{}", raising=False)
    monkeypatch.setattr(
        channels, "_mint_access_token", lambda: "ya29.fake-token", raising=True
    )

    captured: dict[str, Any] = {}
    _stub_transport(
        monkeypatch, httpx.Response(200, json={"name": "projects/x/messages/1"}), captured
    )

    result = await channels.send_push(
        token="d" * 40, title="WARNING", body="drought", data={"alert_id": "A1"}
    )
    assert result.status == DELIVERY_SENT
    assert "gv-project" in captured["url"]
    assert captured["headers"]["authorization"] == "Bearer ya29.fake-token"
    assert '"alert_id":"A1"' in captured["body"]


async def test_unregistered_token_is_a_permanent_failure(monkeypatch):
    """An uninstalled app must be retired, not retried every night forever."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "FCM_PROJECT_ID", "gv-project", raising=False)
    monkeypatch.setattr(settings, "FCM_CREDENTIALS", "{}", raising=False)
    monkeypatch.setattr(channels, "_mint_access_token", lambda: "tok", raising=True)
    _stub_transport(
        monkeypatch,
        httpx.Response(
            404,
            json={
                "error": {
                    "status": "NOT_FOUND",
                    "details": [{"errorCode": "UNREGISTERED"}],
                }
            },
        ),
        {},
    )

    result = await channels.send_push(token="d" * 40, title="t", body="b")
    assert result.status == DELIVERY_FAILED
    assert result.permanent_failure
    assert result.detail["fcm_error"] == "UNREGISTERED"


async def test_a_bad_fcm_key_fails_the_delivery_not_the_cycle(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "FCM_PROJECT_ID", "gv-project", raising=False)
    monkeypatch.setattr(settings, "FCM_CREDENTIALS", "not-json", raising=False)

    result = await channels.send_push(token="d" * 40, title="t", body="b")
    assert result.status == DELIVERY_FAILED
    assert not result.sent


def test_credential_material_is_never_echoed_in_an_error(monkeypatch):
    from app.core.config import settings

    secret = "c3VwZXItc2VjcmV0LW5vdC1qc29u"  # base64 of a non-JSON string
    monkeypatch.setattr(settings, "FCM_CREDENTIALS", secret, raising=False)
    with pytest.raises(ValueError) as exc:
        channels._credentials_json()
    assert secret not in str(exc.value)


def test_provider_error_bodies_are_truncated_for_the_ledger():
    assert len(channels._truncate("x" * 5000)) <= 300


# ===========================================================================
# Module 9.7 completion: transient retries and delivery once configured
# ===========================================================================


@pytest.fixture(autouse=True)
def _no_backoff_sleep(monkeypatch):
    """Transient retries back off with real sleeps; tests need not wait."""
    monkeypatch.setattr(channels, "TRANSIENT_BACKOFF_SECONDS", 0.0)
    monkeypatch.setattr(channels, "MAX_RETRY_AFTER_SECONDS", 0.0)


def _sequence_transport(monkeypatch, responses: list, calls: list):
    """Serve `responses` in order (an exception instance is raised)."""
    original_init = httpx.AsyncClient.__init__

    def init(self, *args, **kwargs):
        def handler(request: httpx.Request) -> httpx.Response:
            item = responses[min(len(calls), len(responses) - 1)]
            calls.append(str(request.url))
            if isinstance(item, Exception):
                raise item
            return item

        kwargs["transport"] = httpx.MockTransport(handler)
        original_init(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", init)


@pytest.fixture
def sendgrid_configured(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "SENDGRID_API_KEY", "sg-test-key", raising=False)
    monkeypatch.setattr(settings, "SENDGRID_FROM_EMAIL", "alerts@example.org", raising=False)


async def test_transient_5xx_is_retried_then_delivered(monkeypatch, sendgrid_configured):
    calls: list = []
    _sequence_transport(monkeypatch, [httpx.Response(503), httpx.Response(202)], calls)
    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_SENT
    assert result.detail["tries"] == 2 and len(calls) == 2


async def test_rate_limit_that_persists_is_a_failure_after_bounded_tries(monkeypatch, sendgrid_configured):
    calls: list = []
    _sequence_transport(monkeypatch, [httpx.Response(429, headers={"Retry-After": "30"})], calls)
    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_FAILED
    assert len(calls) == channels.TRANSIENT_ATTEMPTS
    assert not result.permanent_failure  # the nightly cycle may try again


async def test_permanent_rejection_is_not_retried(monkeypatch, sendgrid_configured):
    calls: list = []
    _sequence_transport(monkeypatch, [httpx.Response(400, text="bad address")], calls)
    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_FAILED and len(calls) == 1


async def test_network_blip_is_retried(monkeypatch, sendgrid_configured):
    calls: list = []
    _sequence_transport(monkeypatch, [httpx.ConnectError("reset"), httpx.Response(202)], calls)
    result = await channels.send_email(to_email="a@b.c", subject="s", text_body="t")
    assert result.status == DELIVERY_SENT and len(calls) == 2


def test_skipped_delivery_is_sent_once_the_channel_is_configured():
    skipped = FakeLedgerRow(status=DELIVERY_SKIPPED, attempts=1)
    assert not service._should_attempt(skipped, False)
    assert service._should_attempt(skipped, True)


def test_first_real_attempt_after_a_skip_counts_as_attempt_one():
    from types import SimpleNamespace

    row = SimpleNamespace(status=DELIVERY_SKIPPED, attempts=1, error="x", detail=None, sent_at=None)
    service._record(None, row, alert=None, channel=CHANNEL_EMAIL, recipient="a@b.c", user_id="u",
                    result=channels.DeliveryResult(status=DELIVERY_FAILED, error="HTTP 503"))
    assert (row.status, row.attempts) == (DELIVERY_FAILED, 1)
