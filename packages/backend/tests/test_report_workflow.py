# packages/backend/tests/test_report_workflow.py
"""Triage and escalation: field officer -> operator -> administrator.

The state machine is tested on its own, then through the HTTP endpoints with a
fake session, so the role checks, notes, audit entries and the final alert are
all exercised the way a reviewer's request reaches them.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints import field_reports as fr
from app.core.deps import get_current_user
from app.databases.timestampdb.events import FieldReport
from app.databases.timestampdb.field import FieldReportRead
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.db.database import get_db
from app.db.models import User
from app.main import app
from app.services import report_workflow as wf
from app.services.district_scope import district_scope

T0 = datetime(2026, 12, 6, 9, 0, tzinfo=timezone.utc)


def _user(role: str, name: str = "reviewer1") -> User:
    return User(id=f"id-{name}", username=name, email=f"{name}@ndma.gov.pk", role=role,
                is_active=True, created_at=T0)


def _report(status: str = wf.PENDING_OPERATOR, severity: str = "high", **kw) -> FieldReport:
    return FieldReport(
        report_id=kw.pop("report_id", "FR-20261206-abcd1234"), region_id="23666",
        reported_by="officer1", reported_at=T0, updated_at=kw.pop("updated_at", T0),
        observation="Water over the road", severity=severity, category="flood_observation",
        hazard_type="flood", report_kind="incident", verification_status=status, **kw,
    )


# --- the state machine ---------------------------------------------------------------


@pytest.mark.parametrize("status, role, expected", [
    (wf.PENDING_OPERATOR, "operator", ["start_review"]),
    (wf.IN_REVIEW, "operator", ["escalate", "resolve"]),
    (wf.ESCALATED, "operator", []),
    (wf.ESCALATED, "admin", ["confirm", "reject", "return"]),
    (wf.ESCALATED, "super_admin", ["confirm", "reject", "return"]),
    # Separation of duties: administrators do not triage.
    (wf.PENDING_OPERATOR, "admin", []),
    (wf.IN_REVIEW, "super_admin", []),
    (wf.CONFIRMED, "admin", []),
    (wf.RESOLVED, "operator", []),
    (wf.PENDING_OPERATOR, "user", []),
])
def test_available_actions_follow_role_and_state(status, role, expected):
    assert wf.available_actions(status, role) == expected


@pytest.mark.parametrize("legacy, state", [
    ("PENDING", wf.PENDING_OPERATOR),
    ("NEEDS_INVESTIGATION", wf.IN_REVIEW),
    ("CONFIRMED", wf.CONFIRMED),
    ("REJECTED", wf.REJECTED),
    ("escalated_to_admin", wf.ESCALATED),
])
def test_pre_workflow_states_are_mapped(legacy, state):
    assert wf.normalise(legacy) == state


def test_the_full_happy_path_is_legal():
    state = wf.PENDING_OPERATOR
    for role, action in (("operator", "start_review"), ("operator", "escalate"), ("admin", "confirm")):
        state = wf.plan(state, role, action, "checked on street view").target
    assert state == wf.CONFIRMED


def test_return_sends_the_report_back_to_the_operators():
    assert wf.plan(wf.ESCALATED, "super_admin", "return", "need photos").target == wf.PENDING_OPERATOR


@pytest.mark.parametrize("status, role, action, code", [
    (wf.IN_REVIEW, "operator", "confirm", 403),  # operators do not decide
    (wf.ESCALATED, "admin", "escalate", 403),  # administrators do not triage
    (wf.PENDING_OPERATOR, "operator", "escalate", 409),  # review must start first
    (wf.CONFIRMED, "admin", "reject", 409),  # terminal
    (wf.IN_REVIEW, "operator", "explode", 422),
])
def test_illegal_moves_are_refused(status, role, action, code):
    with pytest.raises(wf.TransitionError) as exc:
        wf.plan(status, role, action, "a note")
    assert exc.value.status_code == code


@pytest.mark.parametrize("status, role, action", [
    (wf.IN_REVIEW, "operator", "escalate"),
    (wf.IN_REVIEW, "operator", "resolve"),
    (wf.ESCALATED, "admin", "reject"),
    (wf.ESCALATED, "admin", "return"),
])
def test_decisions_that_need_a_reason_require_a_note(status, role, action):
    with pytest.raises(wf.TransitionError, match="needs a note"):
        wf.plan(status, role, action, "   ")


def test_confirm_needs_no_note():
    assert wf.plan(wf.ESCALATED, "admin", "confirm", None).target == wf.CONFIRMED


# --- HTTP ---------------------------------------------------------------------------


class _Rows:
    def __init__(self, rows):
        self._rows = rows

    def all(self):
        return self._rows

    def scalars(self):
        return self


class _Session:
    def __init__(self, scalars=(), executes=()):
        self.scalars = list(scalars)
        self.executes = list(executes)
        self.added: list = []
        self.commits = 0

    async def scalar(self, _stmt):
        return self.scalars.pop(0) if self.scalars else None

    async def execute(self, _stmt):
        return _Rows(self.executes.pop(0) if self.executes else [])

    async def get(self, _model, _key):
        return None

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


def _as(user: User, session: _Session, district: str = "23666") -> None:
    async def fake_db():
        yield session

    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = fake_db
    # Operators are district-bound; these tests put them in the report's district.
    app.dependency_overrides[district_scope] = lambda: (district,) if user.role == "operator" else None


def _move(client, action, note=None, report_id="FR-20261206-abcd1234"):
    body = {"action": action}
    if note is not None:
        body["note"] = note
    return client.post(f"/api/v1/field/{report_id}/transition", json=body)


def test_an_operator_escalates_a_report_under_review(client):
    report = _report(wf.IN_REVIEW)
    session = _Session(scalars=[report])
    _as(_user("operator", "op1"), session)

    response = _move(client, "escalate", "Street view shows flooding at the bridge")

    assert response.status_code == 200, response.text
    assert report.verification_status == wf.ESCALATED
    assert report.triaged_by == "op1" and report.escalated_at is not None
    assert report.triage_notes == "Street view shows flooding at the bridge"
    (audit,) = [a for a in session.added if isinstance(a, AuditLog)]
    assert audit.action == "field_report.escalate"
    assert audit.detail["from"] == wf.IN_REVIEW and audit.detail["to"] == wf.ESCALATED
    # The operator has nothing left to do with it.
    assert response.json()["actions"] == []


def test_an_operator_cannot_confirm(client):
    report = _report(wf.ESCALATED)
    _as(_user("operator"), _Session(scalars=[report]))

    response = _move(client, "confirm")

    assert response.status_code == 403
    assert report.verification_status == wf.ESCALATED


def test_an_administrator_cannot_skip_the_operator(client):
    report = _report(wf.PENDING_OPERATOR)
    _as(_user("super_admin"), _Session(scalars=[report]))

    assert _move(client, "start_review").status_code == 403
    assert report.verification_status == wf.PENDING_OPERATOR


def test_confirming_raises_the_final_alert(client, monkeypatch):
    report = _report(wf.ESCALATED, severity="critical")
    session = _Session(scalars=[report])
    _as(_user("admin", "boss1"), session)
    raised = []

    async def fake_raise(db, rep, reviewer):
        raised.append((rep.report_id, reviewer))
        return "GV-FIELD-20261206-abc123"

    monkeypatch.setattr(fr.field_alerts, "raise_for_confirmed_report", fake_raise)

    response = _move(client, "confirm")

    assert response.status_code == 200
    assert response.json()["alert_id"] == "GV-FIELD-20261206-abc123"
    assert raised == [(report.report_id, "boss1")]
    assert report.verification_status == wf.CONFIRMED and report.reviewed_by == "boss1"


def test_returning_records_the_reason_and_reopens_for_operators(client):
    report = _report(wf.ESCALATED)
    _as(_user("admin", "boss1"), _Session(scalars=[report]))

    response = _move(client, "return", "Need a photo of the water level")

    assert response.status_code == 200
    assert report.verification_status == wf.PENDING_OPERATOR
    assert report.last_action == "return"
    assert report.review_notes == "Need a photo of the water level"


def test_a_missing_note_is_a_422_and_nothing_changes(client):
    report = _report(wf.ESCALATED)
    session = _Session(scalars=[report])
    _as(_user("admin"), session)

    assert _move(client, "reject").status_code == 422
    assert report.verification_status == wf.ESCALATED and session.commits == 0


def test_an_illegal_state_is_a_409(client):
    _as(_user("operator"), _Session(scalars=[_report(wf.PENDING_OPERATOR)]))
    assert _move(client, "escalate", "too early").status_code == 409


def test_an_unknown_report_is_a_404(client):
    _as(_user("operator"), _Session())
    assert _move(client, "start_review").status_code == 404


def test_the_old_free_form_review_route_is_gone(client):
    """Writing any status directly would bypass the chain of command."""
    _as(_user("admin"), _Session(scalars=[_report(wf.PENDING_OPERATOR)]))
    response = client.post(
        "/api/v1/field/FR-20261206-abcd1234/review", json={"verification_status": "confirmed"}
    )
    assert response.status_code in (404, 405)


def test_a_status_filter_accepts_several_states_and_refuses_unknown_ones(client):
    _as(_user("operator"), _Session())
    assert client.get("/api/v1/field", params={"status": "pending_operator,in_review"}).status_code == 200
    assert client.get("/api/v1/field", params={"status": "PENDING"}).status_code == 422


# --- notifications ---------------------------------------------------------------------


def test_operators_hear_about_new_severe_reports(client):
    report = _report(wf.PENDING_OPERATOR, severity="high", last_action="submit")
    _as(_user("operator"), _Session(executes=[[], [(report, None)], [("23666", "Lahore")]]))

    body = client.get("/api/v1/field/notifications").json()

    assert body["unread"] == 1
    (item,) = body["items"]
    assert item["message"] == "New High Severity Flood Incident in Lahore"
    assert item["read"] is False


def test_a_read_notification_is_unread_again_once_the_report_moves(client):
    report = _report(wf.PENDING_OPERATOR, last_action="return", updated_at=T0 + timedelta(hours=2))
    _as(_user("operator"), _Session(executes=[[], [(report, T0 + timedelta(hours=1))], []]))

    body = client.get("/api/v1/field/notifications").json()

    assert body["unread"] == 1
    assert body["items"][0]["message"].startswith("Returned by admin")


def test_a_notification_read_after_the_last_move_stays_read(client):
    report = _report(wf.ESCALATED, updated_at=T0)
    _as(_user("admin"), _Session(executes=[[], [(report, T0 + timedelta(minutes=5))], []]))

    body = client.get("/api/v1/field/notifications").json()

    assert body["unread"] == 0
    assert body["items"][0]["message"].startswith("Escalated:")


def test_a_role_with_no_queue_hears_about_alerts_only(client):
    alert = Alert(alert_id="A-1", hazard="drought", severity="WARNING", region_id="1", district="Thar", created_at=T0)
    _as(_user("viewer"), _Session(executes=[[(alert, None)]]))
    body = client.get("/api/v1/field/notifications").json()
    assert body["items"] == [] and body["unread"] == 0
    assert body["unread_alerts"] == 1 and body["alerts"][0]["district"] == "Thar"


@pytest.mark.parametrize("role, expected", [("operator", True), ("admin", True), ("super_admin", True), ("viewer", False)])
def test_who_has_a_notification_queue(role, expected):
    assert (fr._notification_filter(role) is not None) is expected


def test_marking_read_records_a_row_for_this_user(client):
    session = _Session(scalars=["23666"], executes=[[]])   # the report's district
    _as(_user("operator", "op1"), session)

    response = client.post("/api/v1/field/notifications/FR-20261206-abcd1234/read")

    assert response.status_code == 200
    (row,) = [a for a in session.added if isinstance(a, FieldReportRead)]
    assert (row.user_id, row.report_id) == ("id-op1", "FR-20261206-abcd1234")


def test_marking_read_again_refreshes_the_existing_row(client):
    earlier = datetime(2020, 1, 1, tzinfo=timezone.utc)
    existing = FieldReportRead(user_id="id-op1", report_id="FR-20261206-abcd1234", read_at=earlier)
    session = _Session(scalars=["23666"], executes=[[existing]])
    _as(_user("operator", "op1"), session)

    client.post("/api/v1/field/notifications/FR-20261206-abcd1234/read")

    assert existing.read_at > earlier
    assert not [a for a in session.added if isinstance(a, FieldReportRead)]


# --- the incident review page --------------------------------------------------------------


def test_the_detail_lists_the_moves_open_to_this_reviewer(client):
    report = _report(wf.IN_REVIEW)
    _as(_user("operator"), _Session(scalars=[report], executes=[[]]))

    body = client.get("/api/v1/field/FR-20261206-abcd1234").json()

    assert [a["action"] for a in body["actions"]] == ["escalate", "resolve"]
    assert all(a["note_required"] for a in body["actions"])
    assert body["report"]["verification_status"] == wf.IN_REVIEW
    assert body["history"] == []


# --- district isolation for operators ----------------------------------------------------


def test_an_operator_cannot_open_another_districts_report(client):
    _as(_user("operator"), _Session(scalars=[_report(wf.IN_REVIEW)]), district="99999")
    assert client.get("/api/v1/field/FR-20261206-abcd1234").status_code == 404


def test_an_operator_cannot_move_another_districts_report(client):
    report = _report(wf.IN_REVIEW)
    _as(_user("operator"), _Session(scalars=[report]), district="99999")
    assert _move(client, "escalate", "not mine").status_code == 404
    assert report.verification_status == wf.IN_REVIEW


class _Capture(_Session):
    """Records the SQL of each execute, to check the district filter."""

    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.sql: list[str] = []

    async def execute(self, stmt):
        self.sql.append(str(stmt.compile(compile_kwargs={"literal_binds": True})))
        return await super().execute(stmt)


def test_an_operators_queue_and_bell_hold_only_their_district(client):
    session = _Capture()
    _as(_user("operator"), session, district="23666")
    client.get("/api/v1/field")
    client.get("/api/v1/field/notifications")
    reports = [q for q in session.sql if "FROM gv_field_reports" in q]
    assert len(reports) == 2
    assert all("gv_field_reports.region_id IN ('23666')" in q for q in reports)
    assert any("gv_alerts.region_id IN ('23666')" in q for q in session.sql)


def test_an_unassigned_operator_sees_no_reports(client):
    session = _Capture()
    _as(_user("operator"), session)
    app.dependency_overrides[district_scope] = lambda: ()
    client.get("/api/v1/field")
    assert "'__no_district__'" in session.sql[0]


def test_administrators_still_see_every_district(client):
    session = _Capture()
    _as(_user("admin"), session)
    client.get("/api/v1/field")
    assert "region_id IN" not in session.sql[0]
