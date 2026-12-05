"""Confirmed high/critical field reports raise (or reinforce) a district alert."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.databases.timestampdb.events import AlertHistory, FieldReport
from app.databases.timestampdb.intelligence import Alert
from app.services import field_alerts


class FakeDB:
    """Just enough of AsyncSession: queued scalar() answers, recorded add()s."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.added = []

    async def scalar(self, _stmt):
        return self.answers.pop(0) if self.answers else None

    def add(self, obj):
        self.added.append(obj)


def _report(severity="high", hazard="flood", report_id="FR-1", alert_id=None) -> FieldReport:
    return FieldReport(
        report_id=report_id, region_id="40297", reported_by="officer1", observation="Water on road",
        title="Flooded road", severity=severity, hazard_type=hazard, category="flood_observation",
        verification_status="CONFIRMED", alert_id=alert_id,
    )


@pytest.mark.parametrize("severity", ["low", "moderate", None, ""])
async def test_minor_reports_raise_nothing(severity):
    db = FakeDB()
    assert await field_alerts.raise_for_confirmed_report(db, _report(severity), "sara") is None
    assert db.added == []


@pytest.mark.parametrize("severity, expected", [("high", "WARNING"), ("critical", "CRITICAL"), ("HIGH", "WARNING")])
async def test_a_severe_confirmed_report_raises_an_active_alert(severity, expected):
    geo = SimpleNamespace(district="Thatta", province="Sindh")
    db = FakeDB(None, geo)  # no open alert, then the district's geography
    report = _report(severity)
    alert_id = await field_alerts.raise_for_confirmed_report(db, report, "sara")

    alert = next(o for o in db.added if isinstance(o, Alert))
    assert alert.alert_id == alert_id and alert_id.startswith("GV-FIELD-")
    assert (alert.status, alert.severity, alert.hazard, alert.region_id) == ("active", expected, "flood", "40297")
    assert (alert.district, alert.province) == ("Thatta", "Sindh")
    assert alert.rule_id == "field_report.confirmed"
    assert alert.dedupe_key == "field|flood|40297"
    assert alert.evidence["reports"][0]["report_id"] == "FR-1"
    assert report.alert_id == alert_id
    history = next(o for o in db.added if isinstance(o, AlertHistory))
    assert (history.actor, history.to_status) == ("sara", "active")


async def test_a_second_report_reinforces_the_open_alert_and_escalates():
    open_alert = Alert(
        alert_id="GV-FIELD-20261201-abcdef", severity="WARNING", status="active",
        occurrence_count=1, escalation_count=0, evidence={"reports": [{"report_id": "FR-1"}]},
    )
    db = FakeDB(open_alert)
    report = _report("critical", report_id="FR-2")
    assert await field_alerts.raise_for_confirmed_report(db, report, "sara") == open_alert.alert_id

    assert not any(isinstance(o, Alert) for o in db.added)  # no duplicate
    assert (open_alert.severity, open_alert.previous_severity) == ("CRITICAL", "WARNING")
    assert open_alert.occurrence_count == 2 and open_alert.escalation_count == 1
    assert [r["report_id"] for r in open_alert.evidence["reports"]] == ["FR-1", "FR-2"]
    assert report.alert_id == open_alert.alert_id


async def test_reconfirming_a_linked_report_does_not_raise_again():
    db = FakeDB()
    report = _report(alert_id="GV-FIELD-20261201-abcdef")
    assert await field_alerts.raise_for_confirmed_report(db, report, "sara") == "GV-FIELD-20261201-abcdef"
    assert db.added == []


async def test_a_category_without_a_hazard_still_alerts():
    db = FakeDB(None, None)
    await field_alerts.raise_for_confirmed_report(db, _report(hazard=None), "sara")
    alert = next(o for o in db.added if isinstance(o, Alert))
    assert alert.hazard == "field_incident" and alert.region_name == "40297"
