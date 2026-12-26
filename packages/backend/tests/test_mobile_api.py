# packages/backend/tests/test_mobile_api.py
"""What the field officer's phone app needs beyond the web dashboard."""

import pytest

from app.api.v1.endpoints import field_reports as fr
from app.core import deps
from app.databases.timestampdb.field import FieldReportDocument
from app.databases.timestampdb.intelligence import Alert
from app.databases.timestampdb.notifications import AlertSubscription
from app.services.notifications import service
from app.services import report_workflow as wf
from test_officer import _fake_storage, httpx, officer_client  # noqa: F401 (fixture)
from test_officer import _report as officer_report
from test_report_workflow import T0, _as, _move, _report, _Session, _user, client  # noqa: F401 (fixture)


@pytest.mark.parametrize("path,allowed", [
    ("/notifications/devices", True), ("/notifications/devices/tok-1", True), ("/notifications/subscription", True),
    ("/notifications/status", False), ("/notifications/alerts/A-1", False), ("/notifications/test", False),
])
def test_an_officer_may_set_up_push_and_nothing_else_there(path, allowed):
    assert deps.field_officer_may_call("/api/v1" + path) is allowed


@pytest.mark.parametrize("districts,heard", [({"1"}, True), ({"2"}, False), (set(), False)])
def test_an_officer_is_only_pushed_alerts_of_their_districts(districts, heard):
    subscription = AlertSubscription(user_id="id-fo", min_severity="WATCH", email_enabled=False, push_enabled=True)
    found = service.recipients_for([(subscription, _user("field_officer", "fo"), ["tok"])], hazard="drought", severity="WARNING",
                                   province="Punjab", region_id="1", assigned_districts={"id-fo": districts})
    assert bool(found) is heard


def test_the_author_is_told_when_a_report_moves(client, monkeypatch):  # noqa: F811
    told = []

    async def fake_push(_db, user_id, **message):
        told.append((user_id, message))

    monkeypatch.setattr(fr, "push_to_user", fake_push)
    report = _report(wf.ESCALATED, title="Canal breach", severity="low", reporter_user_id="u-9")
    _as(_user("admin"), _Session(scalars=[report]))
    assert _move(client, "reject", "Duplicate").status_code == 200
    ((user_id, message),) = told
    assert user_id == "u-9" and message["title"] == "Canal breach was rejected" and message["body"] == "Duplicate"
    assert message["data"] == {"kind": "report", "report_id": report.report_id}


@pytest.mark.asyncio
async def test_a_failing_push_never_breaks_the_review(monkeypatch):
    monkeypatch.setattr(service.channels, "channel_status", lambda: {"push": {"configured": True}})

    class Broken:
        async def execute(self, _stmt):
            raise RuntimeError("connection lost")

    await service.push_to_user(Broken(), "u-1", title="t", body="", data={})


def test_an_officer_removes_their_own_document_while_pending(officer_client, monkeypatch):  # noqa: F811
    calls = []
    _fake_storage(monkeypatch, lambda r: calls.append(r.method) or httpx.Response(200, json={}))
    document = FieldReportDocument(id=4, report_id="FR-1", storage_path="FR-1/a.pdf", filename="a.pdf")
    officer_client.session.scalars = [officer_report(), document]
    assert officer_client.delete("/api/v1/officer/reports/FR-1/documents/4").json() == {"id": 4, "deleted": True}
    assert calls == ["DELETE"]
    reviewed = officer_report()
    reviewed.verification_status = wf.IN_REVIEW
    officer_client.session.scalars = [reviewed]
    assert officer_client.delete("/api/v1/officer/reports/FR-1/documents/4").status_code == 409


@pytest.mark.parametrize("region,code", [("PK-A", 200), ("PK-B", 404)])
def test_an_officer_opens_alerts_of_their_districts_only(officer_client, region, code):  # noqa: F811
    officer_client.session.scalars = [Alert(alert_id="A-1", region_id=region, hazard="drought", severity="WARNING", status="active"), T0]
    response = officer_client.get("/api/v1/officer/alerts/A-1")
    assert response.status_code == code
    if code == 200:
        assert response.json()["alert"]["read"] is True and response.json()["history"] == []
