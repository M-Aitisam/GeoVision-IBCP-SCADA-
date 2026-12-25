# packages/backend/tests/test_admin_overview.py
"""The admin dashboard's figures and the account detail."""
from datetime import datetime, timezone

import pytest

from app.core.deps import get_current_user
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.db.database import get_db
from app.db.models import User
from app.main import app
from app.services.district_scope import district_scope
from test_report_workflow import _Session, client  # noqa: F401 (fixture)

NOW = datetime(2026, 12, 25, 8, tzinfo=timezone.utc)


def _user(role, name="boss1"):
    return User(id=f"id-{name}", username=name, email=f"{name}@x.test", role=role, is_active=True,
                hashed_password="secret-hash", created_at=NOW)


class _S(_Session):
    account = None

    async def execute(self, stmt):
        rows = await super().execute(stmt)
        rows.one = lambda: rows.all()[0]
        return rows

    async def get(self, _model, _key):
        return self.account


class _Capture(_S):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.sql = []

    async def execute(self, stmt):
        self.sql.append(str(stmt.compile(compile_kwargs={"literal_binds": True})) if "gv_audit_logs" in str(stmt) else "")
        return await super().execute(stmt)


def _sign_in(user, session):
    async def fake_db():
        yield session

    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = fake_db
    app.dependency_overrides[district_scope] = lambda: ("1",) if user.role == "operator" else None


TODAY = datetime.now(timezone.utc).date()


def _alert(alert_id, severity):
    return Alert(alert_id=alert_id, hazard="drought", severity=severity, region_id="1", district="Thar",
                 first_detected=TODAY, score=50.0)


COUNTS = [
    [("confirmed", "crop_damage", 3), ("PENDING", None, 1)], [("WARNING", 2)], [(TODAY, 2)],
    [_alert("a", "ADVISORY"), _alert("b", "CRITICAL")], [(NOW.date(), NOW)],
]
AUDIT = AuditLog(id=7, occurred_at=NOW, actor="op1", actor_role="operator", action="alert.acknowledge", outcome="success")


def test_an_administrator_sees_every_count(client):  # noqa: F811
    accounts = [("operator", True, 2), ("operator", False, 1), ("super_admin", True, 1)]
    _sign_in(_user("admin"), _S(scalars=[119, 5, 2, None], executes=[*COUNTS, [AUDIT], accounts]))
    body = client.get("/api/v1/admin/overview").json()
    assert body["districts"] == 119
    assert body["users"] == {"total": 4, "active": 3, "by_role": {"operator": 3, "super_admin": 1}}
    # A pre-workflow status counts under the state it maps to.
    assert body["reports"]["total"] == 4 and body["reports"]["by_status"]["pending_operator"] == 1
    assert body["reports"]["by_category"] == {"crop_damage": 3, "other_environmental": 1}
    assert body["reports"]["confirmed_today"] == 2
    assert body["alerts"]["active"] == 2 and body["alerts"]["past"] == 3
    assert body["alerts"]["by_severity"]["CRITICAL"] == 0
    assert [d["count"] for d in body["alerts"]["raised_by_day"]] == [0, 0, 0, 0, 0, 0, 2]
    assert [a["severity"] for a in body["alerts"]["top"]] == ["CRITICAL", "ADVISORY"]
    assert body["activity"][0]["action"] == "alert.acknowledge"


def test_an_operator_gets_no_accounts_and_only_their_districts_activity(client):  # noqa: F811
    session = _Capture(scalars=[1, 2, None], executes=[*COUNTS, [AUDIT]])
    _sign_in(_user("operator"), session)
    body = client.get("/api/v1/admin/overview").json()
    assert body["users"] is None and [a["action"] for a in body["activity"]] == ["alert.acknowledge"]
    trail = next(q for q in session.sql if "FROM gv_audit_logs" in q)
    assert "gv_field_reports.region_id IN ('1')" in trail and "gv_alerts.region_id IN ('1')" in trail


@pytest.mark.parametrize("role,path", [
    ("viewer", "overview"), ("field_officer", "overview"), ("operator", "users/id-x"),
])
def test_other_roles_are_refused(client, role, path):  # noqa: F811
    _sign_in(_user(role), _S())
    assert client.get(f"/api/v1/admin/{path}").status_code == 403


def test_user_detail_never_carries_the_password_hash(client):  # noqa: F811
    session = _S(executes=[[], [AUDIT], [("id-op1", "1", "Lahore District", "Punjab")]])
    session.account = _user("operator", "op1")
    _sign_in(_user("admin"), session)
    response = client.get("/api/v1/admin/users/id-op1")
    body = response.json()
    assert body["user"]["username"] == "op1" and body["reports"] == []
    assert body["districts"] == [{"region_id": "1", "district": "Lahore District", "province": "Punjab"}]
    assert "secret-hash" not in response.text


def test_an_unknown_user_is_404(client):  # noqa: F811
    _sign_in(_user("admin"), _S())
    assert client.get("/api/v1/admin/users/nope").status_code == 404
