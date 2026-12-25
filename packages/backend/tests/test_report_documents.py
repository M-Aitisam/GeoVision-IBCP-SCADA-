# packages/backend/tests/test_report_documents.py
"""Documents, edit/withdraw, bulk decisions, assignment, performance and the 7-day table."""
from __future__ import annotations

import io
import zipfile
from datetime import datetime, timedelta, timezone

import pytest

from app.api.v1.endpoints import field_reports as fr
from app.api.v1.endpoints import officer
from app.databases.timestampdb.field import FieldReportDocument
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.services import field_documents as docs
from app.services import report_workflow as wf
from test_officer import _fake_storage, _report_body, httpx, officer_client  # noqa: F401 (fixture)
from test_officer import _report as officer_report
from test_report_workflow import T0, _as, _report, _Session, _user, client  # noqa: F401 (fixture)

PDF = b"%PDF-1.7\n"


def _zip(*names: str) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        for name in names:
            z.writestr(name, "x")
    return out.getvalue()


@pytest.mark.parametrize("data,expected", [
    (PDF, docs.PDF),
    (_zip("word/document.xml"), docs.DOCX),
    (_zip("word/document.xml", "word/vbaProject.bin"), None),  # macros
    (_zip("xl/workbook.xml"), None),
    (b"PK\x03\x04 not a zip", None),
    (docs._OLE + "WordDocument".encode("utf-16-le"), docs.DOC),
    (docs._OLE + "Workbook".encode("utf-16-le"), None),
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"<html><script>", None),
])
def test_documents_are_judged_by_their_bytes(data, expected):
    assert docs.sniff(data) == expected


@pytest.mark.parametrize("name,content_type,expected", [
    ("..\\..\\survey.pdf", docs.PDF, "survey.pdf"),
    ("photo.JPEG", "image/jpeg", "photo.JPEG"),
    ("fake.pdf", "image/png", "fake.png"),
    ("v1.2 notes", docs.PDF, "v1.2 notes.pdf"),
    ('a"\r\nb.docx', docs.DOCX, "ab.docx"),
    (None, docs.PDF, "document.pdf"),
])
def test_file_names_are_cleaned(name, content_type, expected):
    assert docs.clean_filename(name, content_type) == expected


def test_a_document_is_stored_in_its_own_bucket(officer_client, monkeypatch):  # noqa: F811
    seen = []
    _fake_storage(monkeypatch, lambda r: seen.append(r) or httpx.Response(200, json=[]))
    officer_client.session.scalars = [officer_report(), 0]
    response = officer_client.post("/api/v1/officer/reports/FR-1/documents", files={"file": ("a.pdf", PDF)})
    assert response.status_code == 201, response.text
    assert "/object/field-report-documents/FR-1/" in str(seen[0].url)
    row = next(o for o in officer_client.session.added if isinstance(o, FieldReportDocument))
    assert (row.filename, row.content_type, row.size_bytes) == ("a.pdf", docs.PDF, len(PDF))


def test_a_sixth_document_is_refused(officer_client):  # noqa: F811
    officer_client.session.scalars = [officer_report(), docs.MAX_DOCUMENTS_PER_REPORT]
    assert officer_client.post("/api/v1/officer/reports/FR-1/documents",
                               files={"file": ("a.pdf", PDF)}).status_code == 409


# --- edit and withdraw ---------------------------------------------------------------


def test_an_officer_corrects_a_pending_report(officer_client):  # noqa: F811
    report = officer_report()
    report.reported_at = T0
    officer_client.session.scalars = [report]
    response = officer_client.put("/api/v1/officer/reports/FR-1", json=_report_body(title="Two roads under water"))
    assert response.status_code == 200, response.text
    assert report.title == "Two roads under water" and report.last_action == "edit"
    (audit,) = [o for o in officer_client.session.added if isinstance(o, AuditLog)]
    assert "title" in audit.detail["changed"]


@pytest.mark.parametrize("method", ["put", "delete"])
@pytest.mark.parametrize("change,code", [
    ({"verification_status": wf.IN_REVIEW}, 409), ({"reporter_user_id": "u-2"}, 404),
])
def test_only_the_author_changes_a_report_and_only_while_pending(officer_client, method, change, code):  # noqa: F811
    report = officer_report()
    for key, value in change.items():
        setattr(report, key, value)
    officer_client.session.scalars = [report]
    kwargs = {"json": _report_body()} if method == "put" else {}
    assert getattr(officer_client, method)("/api/v1/officer/reports/FR-1", **kwargs).status_code == code
    assert officer_client.session.commits == 0


def test_a_report_an_operator_already_handled_cannot_be_withdrawn(officer_client):  # noqa: F811
    report = officer_report()
    report.triaged_at = T0   # returned by an administrator, so pending again
    officer_client.session.scalars = [report]
    assert officer_client.delete("/api/v1/officer/reports/FR-1").status_code == 409


# --- bulk decisions ------------------------------------------------------------------


@pytest.mark.parametrize("status,role,decision,steps", [
    (wf.PENDING_OPERATOR, "operator", "approve", ["start_review", "escalate"]),
    (wf.IN_REVIEW, "operator", "reject", ["resolve"]),
    (wf.ESCALATED, "admin", "approve", ["confirm"]),
    (wf.ESCALATED, "super_admin", "reject", ["reject"]),
])
def test_what_a_bulk_decision_means_for_each_role(status, role, decision, steps):
    assert wf.bulk_steps(status, role, decision) == steps


def _bulk(client, ids, decision, note=None):  # noqa: F811
    return client.post("/api/v1/field/bulk-decision", json={"report_ids": ids, "decision": decision, "note": note})


def test_a_bulk_decision_moves_what_it_can_and_names_the_rest(client):  # noqa: F811
    good, closed = _report(report_id="FR-1"), _report(wf.CONFIRMED, report_id="FR-2")
    _as(_user("operator", "op1"), _Session(scalars=[good, closed, None]))
    body = _bulk(client, ["FR-1", "FR-2", "FR-3", "FR-1"], "approve", "checked").json()
    assert body["updated"] == [{"report_id": "FR-1", "status": wf.ESCALATED}]
    assert [f["report_id"] for f in body["failed"]] == ["FR-2", "FR-3"]


def test_a_bulk_decision_without_its_note_leaves_the_report_untouched(client):  # noqa: F811
    report = _report()
    session = _Session(scalars=[report])
    _as(_user("operator"), session)
    assert _bulk(client, ["FR-1"], "approve").json()["updated"] == []
    assert report.verification_status == wf.PENDING_OPERATOR and session.commits == 0


# --- assignment ----------------------------------------------------------------------


def test_a_report_goes_only_to_an_operator_of_its_district(client):  # noqa: F811
    report = _report()
    _as(_user("operator", "op1"), _Session(scalars=[report], executes=[[_user("operator", "op2")]]))
    assert client.post("/api/v1/field/FR-1/assign", json={"username": "op9"}).status_code == 422
    _as(_user("operator", "op1"), _Session(scalars=[report], executes=[[_user("operator", "op2")]]))
    assert client.post("/api/v1/field/FR-1/assign", json={"username": "op2"}).status_code == 200
    assert report.assigned_to == "op2" and report.updated_at == T0


def test_an_operators_own_moves_do_not_ring_their_bell():
    report = _report(wf.IN_REVIEW, updated_at=T0 + timedelta(hours=3), assigned_to="op1", assigned_at=T0)
    assert fr._notification_stamp(report, "op1") == T0


# --- alerts, performance, forecast -----------------------------------------------------


@pytest.mark.parametrize("role,code", [("operator", 403), ("admin", 403), ("super_admin", 200)])
def test_only_a_super_admin_resolves_an_alert(client, role, code):  # noqa: F811
    alert = Alert(alert_id="A-1", region_id="23666", status="INVESTIGATING", severity="WARNING")
    _as(_user(role), _Session(scalars=[alert]))
    assert client.post("/api/v1/field/alerts/A-1/transition", json={"to_status": "RESOLVED"}).status_code == code


def test_performance_counts_each_report_once():
    now = datetime(2026, 12, 20, tzinfo=timezone.utc)
    escalate, resolve = "field_report.escalate", "field_report.resolve"
    row = fr.performance_row("op1", [
        (escalate, "FR-1", T0 + timedelta(hours=2), T0, wf.CONFIRMED),
        (escalate, "FR-2", T0 + timedelta(hours=4), T0, wf.RESOLVED),   # returned, then
        (resolve, "FR-2", now - timedelta(days=1), T0, wf.RESOLVED),    # closed by the operator
    ], now)
    assert (row["reviewed"], row["reviewed_7d"], row["escalated"], row["resolved"]) == (2, 1, 1, 1)
    assert row["confirmed"] == 1 and row["median_hours"] == 3.0
    assert fr.performance_row("op2", [], now)["median_hours"] is None


def test_the_combined_risk_is_broken_down_by_hazard():
    hazards = [{"hazard": "drought", "score": 0.3, "contributors": [{"component": "spi", "contribution": 9}]},
               {"hazard": "multi_hazard", "score": 4.0, "contributors": [
                   {"component": "crop_stress", "contribution": 2.6}, {"component": "flood", "contribution": None}]}]
    assert officer._hazard_summary({"hazards": hazards, "reference_date": "2026-09-30"})["breakdown"] == {"crop_stress": 2.6}
    assert officer._hazard_summary(None)["breakdown"] == {}


def test_days_the_model_did_not_forecast_stay_empty():
    rows = officer.forecast_days([
        {"data_as_of": "2026-09-30", "prediction_date": "2026-10-07", "class_name": "Watch", "confidence": 0.88},
    ])
    assert [r["day"] for r in rows] == [1, 2, 3, 4, 5, 6, 7] and rows[0]["date"] == "2026-10-01"
    assert [r["class_name"] for r in rows] == [None] * 6 + ["Watch"]
    assert officer.forecast_days([]) == []
