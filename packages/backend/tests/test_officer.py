# packages/backend/tests/test_officer.py
"""Field officer role: confinement to /officer, district scoping, reports, photos.

The confinement tests use a real signed token and the real get_current_user,
because overriding that dependency would bypass the very check under test.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints import auth as auth_api
from app.api.v1.endpoints import officer
from app.core import deps
from app.core.config import settings
from app.core.deps import get_current_user
from app.core.security import create_access_token
from app.databases.timestampdb.events import FieldReport
from app.db.database import get_db
from app.db.models import User
from app.main import app
from app.services import field_photos

JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


def _user(role: str, name: str = "officer1", uid: str = "u-1") -> User:
    return User(id=uid, username=name, email=f"{name}@x.test", role=role, is_active=True,
                created_at=datetime(2026, 1, 1, tzinfo=timezone.utc))


class _Session:
    """Answers db.scalar with a queue of values; records adds and commits."""

    def __init__(self, scalars=()):
        self.scalars = list(scalars)
        self.added: list = []
        self.commits = 0

    async def scalar(self, _stmt):
        return self.scalars.pop(0) if self.scalars else None

    async def execute(self, _stmt):
        return SimpleNamespace(all=lambda: [], scalars=lambda: SimpleNamespace(all=lambda: []))

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1


@pytest.fixture
def client():
    yield TestClient(app)
    app.dependency_overrides.clear()


# --------------------------------------------------------- confinement
@pytest.mark.parametrize("path,allowed", [
    ("/api/v1/auth/me", True), ("/api/v1/auth/logout", True),
    ("/api/v1/officer/overview", True), ("/api/v1/officer", True),
    ("/api/v1/auth/users", False), ("/api/v1/geovision/regions", False),
    ("/api/v1/intelligence/alerts", False), ("/api/v1/field", False),
    ("/api/v1/officerx", False), ("/api/v1/ml/admin/train", False),
])
def test_field_officer_path_allowlist(path, allowed):
    assert deps.field_officer_may_call(path) is allowed


def _token_client(client, role):
    user = _user(role)

    async def fake_db():
        yield _Session([user] * 10)

    app.dependency_overrides[get_db] = fake_db
    token = create_access_token(data={"sub": user.username, "role": role, "team": ""})
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.parametrize("path", [
    "/api/v1/auth/users", "/api/v1/geovision/regions", "/api/v1/intelligence/alerts",
    "/api/v1/field", "/api/v1/ml/predict-all", "/api/v1/intelligence/audit-logs",
])
def test_field_officer_token_is_refused_outside_officer_routes(client, path):
    headers = _token_client(client, "field_officer")
    response = client.get(path, headers=headers)
    assert response.status_code == 403
    assert "field officer" in response.json()["detail"].lower()


def test_field_officer_token_still_reads_its_own_profile(client):
    headers = _token_client(client, "field_officer")
    response = client.get("/api/v1/auth/me", headers=headers)
    assert response.status_code == 200 and response.json()["role"] == "field_officer"


def test_other_roles_are_not_confined(client):
    headers = _token_client(client, "admin")
    assert client.get("/api/v1/auth/me", headers=headers).status_code == 200


@pytest.mark.parametrize("role", ["user", "viewer", "operator", "admin", "super_admin"])
def test_officer_routes_are_for_field_officers_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.get("/api/v1/officer/overview").status_code == 403
    assert client.post("/api/v1/officer/reports", json={}).status_code in (403, 422)


def test_admins_may_grant_the_field_officer_role():
    assert "field_officer" in auth_api.ADMIN_GRANTABLE_ROLES
    assert "field_officer" in auth_api.VALID_ROLES
    assert auth_api.CreateUserRequest(username="fo_one1", email="fo@example.com",
                                      password="Str0ng!Passw0rd", role="field_officer").role == "field_officer"


# --------------------------------------------------------- district scoping
@pytest.fixture
def officer_client(client, monkeypatch):
    officer_user = _user("field_officer")
    app.dependency_overrides[get_current_user] = lambda: officer_user
    session = _Session()

    async def fake_db():
        yield session

    app.dependency_overrides[get_db] = fake_db

    async def assigned(_db, _user):
        return ["PK-A"]

    monkeypatch.setattr(officer, "assigned_region_ids", assigned)
    client.session = session
    return client


@pytest.mark.parametrize("path", [
    "/api/v1/officer/districts/PK-B",
    "/api/v1/officer/districts/PK-B/timeseries?metric=ndvi",
    "/api/v1/officer/districts/PK-B/hazard-history",
])
def test_unassigned_district_is_forbidden(officer_client, path):
    response = officer_client.get(path)
    assert response.status_code == 403
    assert "not assigned" in response.json()["detail"]


def _report_body(**over):
    body = {"report_kind": "incident", "category": "flood_observation", "title": "Water over road",
            "description": "Standing water across the canal road", "region_id": "PK-A",
            "severity": "high", "location_description": "Canal road near the bridge"}
    body.update(over)
    return body


def test_report_for_an_unassigned_district_is_forbidden(officer_client):
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(region_id="PK-B"))
    assert response.status_code == 403
    assert officer_client.session.added == []


def test_report_is_stored_with_its_author_and_pending(officer_client):
    response = officer_client.post("/api/v1/officer/reports", json=_report_body())
    assert response.status_code == 201, response.text
    report = next(o for o in officer_client.session.added if isinstance(o, FieldReport))
    assert report.reporter_user_id == "u-1" and report.reported_by == "officer1"
    assert report.verification_status == "pending_operator"
    assert report.report_kind == "incident" and report.hazard_type == "flood"
    assert officer_client.session.commits == 1
    body = response.json()["report"]
    assert body["title"] == "Water over road" and body["category"] == "flood_observation"


@pytest.mark.parametrize("over", [
    {"category": "alien_sighting"}, {"report_kind": "rumour"}, {"severity": "apocalyptic"},
    {"title": ""}, {"latitude": 123.0},
    {"observed_at": (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()},
])
def test_invalid_reports_are_rejected(officer_client, over):
    assert officer_client.post("/api/v1/officer/reports", json=_report_body(**over)).status_code == 422


def test_report_linked_to_an_alert_in_another_district_is_rejected(officer_client):
    officer_client.session.scalars = ["PK-Z"]   # the alert's region
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(alert_id="AL-1"))
    assert response.status_code == 422


def _where(monkeypatch, status, at_district=None):
    async def settings_(_db):
        return {"border_margin_m": 500}

    async def containment(_db, _rid, _lat, _lon, _margin):
        return {"status": status, "distance_m": None, "at_region": None, "at_district": at_district}

    monkeypatch.setattr(officer.fieldops_repo, "get_settings", settings_)
    monkeypatch.setattr(officer.fieldops_repo, "containment", containment)


def test_report_with_gps_in_another_district_is_rejected(officer_client, monkeypatch):
    # The map draws a report at its GPS point: an "Abbottabad" report taken in
    # Islamabad would show in Islamabad.
    _where(monkeypatch, "other_district", "Islamabad District")
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(latitude=33.713, longitude=73.023))
    assert response.status_code == 422
    assert "Islamabad District" in response.json()["detail"]
    assert officer_client.session.added == []


def test_report_with_gps_outside_every_district_is_rejected(officer_client, monkeypatch):
    _where(monkeypatch, "outside")
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(latitude=25.0, longitude=60.0))
    assert response.status_code == 422
    assert officer_client.session.added == []


@pytest.mark.parametrize("status", ["inside", "border_margin"])
def test_report_with_gps_in_its_district_is_stored(officer_client, monkeypatch, status):
    _where(monkeypatch, status)
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(latitude=29.6, longitude=73.0))
    assert response.status_code == 201, response.text


def test_report_with_only_one_coordinate_is_rejected(officer_client):
    response = officer_client.post("/api/v1/officer/reports", json=_report_body(latitude=29.6))
    assert response.status_code == 422
    assert officer_client.session.added == []


def test_marking_an_alert_read_outside_the_assignment_is_forbidden(officer_client):
    officer_client.session.scalars = [SimpleNamespace(region_id="PK-B")]
    assert officer_client.post("/api/v1/officer/alerts/AL-9/read").status_code == 403


# --------------------------------------------------------- report visibility
def _report(owner: str = "u-1") -> FieldReport:
    return FieldReport(report_id="FR-1", region_id="PK-A", reported_by="x", reporter_user_id=owner,
                       observation="obs", verification_status="pending_operator")


@pytest.mark.asyncio
async def test_an_officer_cannot_read_another_officers_report():
    with pytest.raises(officer.HTTPException) as exc:
        await officer._readable_report(_Session([_report(owner="u-2")]), _user("field_officer"), "FR-1")
    assert exc.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["admin", "super_admin"])
async def test_administrators_can_read_any_report(role):
    report = await officer._readable_report(_Session([_report(owner="u-2")]), _user(role), "FR-1")
    assert report.report_id == "FR-1"


@pytest.mark.asyncio
async def test_an_operator_reads_reports_from_their_own_district(monkeypatch):
    async def assigned(_db, _user):
        return ["PK-A"]

    monkeypatch.setattr(officer, "assigned_region_ids", assigned)
    report = await officer._readable_report(_Session([_report(owner="u-2")]), _user("operator"), "FR-1")
    assert report.region_id == "PK-A"


@pytest.mark.asyncio
async def test_an_operator_cannot_read_another_districts_report(monkeypatch):
    async def assigned(_db, _user):
        return ["PK-B"]

    monkeypatch.setattr(officer, "assigned_region_ids", assigned)
    with pytest.raises(officer.HTTPException) as exc:
        await officer._readable_report(_Session([_report(owner="u-2")]), _user("operator"), "FR-1")
    assert exc.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["user", "viewer"])
async def test_plain_users_cannot_read_reports(role):
    with pytest.raises(officer.HTTPException):
        await officer._readable_report(_Session([_report()]), _user(role), "FR-1")


# --------------------------------------------------------- photos
def test_photo_types_are_sniffed_from_bytes():
    assert field_photos.sniff_image_type(JPEG) == "image/jpeg"
    assert field_photos.sniff_image_type(PNG) == "image/png"
    assert field_photos.sniff_image_type(b"RIFF\x00\x00\x00\x00WEBPVP8 ") == "image/webp"
    assert field_photos.sniff_image_type(b"<svg onload=alert(1)>") is None
    with pytest.raises(field_photos.InvalidPhoto):
        field_photos.validate(b"GIF89a....")
    with pytest.raises(field_photos.InvalidPhoto):
        field_photos.validate(JPEG + b"\x00" * field_photos.MAX_PHOTO_BYTES)


@pytest.mark.asyncio
async def test_upload_without_storage_configuration_is_unavailable(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", None)
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
    with pytest.raises(field_photos.PhotoStorageUnavailable):
        await field_photos.upload("FR-1", JPEG)


@pytest.mark.asyncio
async def test_upload_goes_to_the_private_bucket_with_the_server_key(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers["authorization"]
        seen["type"] = request.headers["content-type"]
        return httpx.Response(200, json={"Key": "ok"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        stored = await field_photos.upload("FR-1", PNG, client=http)
    assert seen["url"].startswith("https://example.supabase.co/storage/v1/object/field-report-photos/FR-1/")
    assert seen["url"].endswith(".png") and seen["type"] == "image/png"
    assert seen["auth"] == "Bearer test-service-key"
    assert stored.content_type == "image/png" and stored.size_bytes == len(PNG)


@pytest.mark.asyncio
async def test_storage_errors_do_not_leak_the_response_body(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    transport = httpx.MockTransport(lambda r: httpx.Response(400, text="secret detail"))
    async with httpx.AsyncClient(transport=transport) as http:
        with pytest.raises(field_photos.PhotoStorageUnavailable) as exc:
            await field_photos.upload("FR-1", JPEG, client=http)
    assert "secret" not in str(exc.value) and "400" in str(exc.value)


# ------------------------------------------------ photo upload endpoint, end to end
def _fake_storage(monkeypatch, handler):
    """Point the photo service at a fake Supabase Storage answering with handler."""
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    real = httpx.AsyncClient
    monkeypatch.setattr(field_photos.httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(handler), **kw))


def test_photo_upload_endpoint_stores_the_file_and_records_it(officer_client, monkeypatch):
    uploads: list[httpx.Request] = []

    def storage(request: httpx.Request) -> httpx.Response:
        uploads.append(request)
        return httpx.Response(200, json={"Key": "ok"})

    _fake_storage(monkeypatch, storage)
    report = _report()
    officer_client.session.scalars = [report, 0]   # the report, then its photo count

    response = officer_client.post(
        "/api/v1/officer/reports/FR-1/photos",
        files={"file": ("damage.jpg", JPEG, "image/jpeg")},
    )

    assert response.status_code == 201, response.text   # 201 Created: a 2xx success
    # The bytes reached the private bucket under the report's folder.
    assert len(uploads) == 1 and uploads[0].method == "POST"
    assert str(uploads[0].url).startswith(
        "https://example.supabase.co/storage/v1/object/field-report-photos/FR-1/")
    assert uploads[0].content == JPEG
    # A gv_field_report_photos row links the stored object to the report.
    photo = next(o for o in officer_client.session.added if isinstance(o, officer.FieldReportPhoto))
    assert photo.report_id == "FR-1" and photo.storage_path.startswith("FR-1/")
    assert photo.content_type == "image/jpeg" and photo.size_bytes == len(JPEG)
    assert photo.uploaded_by == "officer1"
    assert report.photo_reference == photo.storage_path
    assert officer_client.session.commits == 1
    assert response.json()["photo"]["url"].startswith("/officer/reports/FR-1/photos/")


def test_photo_upload_rejects_a_non_image_and_stores_nothing(officer_client, monkeypatch):
    _fake_storage(monkeypatch, lambda r: pytest.fail("storage must not be called"))
    officer_client.session.scalars = [_report(), 0]
    response = officer_client.post("/api/v1/officer/reports/FR-1/photos",
                                   files={"file": ("x.jpg", b"<svg/>", "image/jpeg")})
    assert response.status_code == 422
    assert officer_client.session.added == [] and officer_client.session.commits == 0


def test_photo_upload_without_storage_answers_503(officer_client, monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", None)
    officer_client.session.scalars = [_report(), 0]
    response = officer_client.post("/api/v1/officer/reports/FR-1/photos",
                                   files={"file": ("d.jpg", JPEG, "image/jpeg")})
    assert response.status_code == 503 and "not configured" in response.json()["detail"]
    assert officer_client.session.added == []


class _DetailSession(_Session):
    def __init__(self, report, photos):
        super().__init__([report])
        self.photos = photos

    async def execute(self, _stmt):
        photos, self.photos = self.photos, []   # the photos, then no documents
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: photos))


@pytest.mark.parametrize("role", ["operator", "admin"])
def test_reviewers_get_signed_photo_urls(client, monkeypatch, role):
    def storage(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/storage/v1/object/sign/field-report-photos"
        body = __import__("json").loads(request.content)
        assert body["expiresIn"] == settings.FIELD_PHOTO_SIGNED_URL_TTL
        return httpx.Response(200, json=[
            {"path": p, "signedURL": f"/object/sign/field-report-photos/{p}?token=t", "error": None}
            for p in body["paths"]])

    _fake_storage(monkeypatch, storage)
    photo = officer.FieldReportPhoto(id=7, report_id="FR-1", storage_path="FR-1/a.jpg", content_type="image/jpeg",
                                     size_bytes=10, uploaded_by="officer1",
                                     uploaded_at=datetime(2026, 1, 1, tzinfo=timezone.utc))
    report = _report(owner="u-2")
    report.reported_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
    session = _DetailSession(report, [photo])

    async def fake_db():
        yield session

    app.dependency_overrides[get_db] = fake_db
    app.dependency_overrides[get_current_user] = lambda: _user(role, "rev", "u-9")

    async def assigned(_db, _user):
        return ["PK-A"]   # the report's district

    monkeypatch.setattr(officer, "assigned_region_ids", assigned)
    response = client.get("/api/v1/officer/reports/FR-1")
    assert response.status_code == 200, response.text
    [p] = response.json()["report"]["photos"]
    assert p["signed_url"] == ("https://example.supabase.co/storage/v1/object/sign/"
                               "field-report-photos/FR-1/a.jpg?token=t")
    assert p["url"] == "/officer/reports/FR-1/photos/7"   # the proxy fallback stays


@pytest.mark.asyncio
async def test_signing_failure_falls_back_quietly(monkeypatch):
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(500))) as http:
        assert await field_photos.signed_urls(["FR-1/a.jpg"], client=http) == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("existing,expected", [
    (None, "created"), ({"id": "field-report-photos", "public": False}, "exists"),
    ({"id": "field-report-photos", "public": True}, "made_private"),
])
async def test_ensure_bucket_creates_or_privatises(monkeypatch, existing, expected):
    monkeypatch.setattr(settings, "SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "test-service-key")
    writes: list[dict] = []

    def storage(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json=existing) if existing else httpx.Response(404, json={})
        writes.append(__import__("json").loads(request.content))
        return httpx.Response(200, json={})

    async with httpx.AsyncClient(transport=httpx.MockTransport(storage)) as http:
        assert await field_photos.ensure_bucket(client=http) == expected
    assert all(w["public"] is False for w in writes)


def test_supabase_url_is_derived_from_a_pooler_database_url():
    s = settings.__class__(DATABASE_URL="postgresql://postgres.abcdefghijklmnopqrst:pw@aws-0-x.pooler.supabase.com:5432/postgres",
                           SUPABASE_URL=None)
    assert s.SUPABASE_URL == "https://abcdefghijklmnopqrst.supabase.co"


# --------------------------------------------------------- administration
@pytest.mark.parametrize("role", ["operator", "user", "field_officer"])
def test_assignment_is_admin_only(client, role):
    app.dependency_overrides[get_current_user] = lambda: _user(role)
    assert client.put("/api/v1/officer/admin/assignments/u-2", json={"region_ids": ["PK-A"]}).status_code == 403


def test_districts_can_only_be_assigned_to_district_bound_roles(client):
    app.dependency_overrides[get_current_user] = lambda: _user("admin", "boss", "u-0")
    session = _Session([_user("viewer", "vw", "u-2")])

    async def fake_db():
        yield session

    app.dependency_overrides[get_db] = fake_db
    response = client.put("/api/v1/officer/admin/assignments/u-2", json={"region_ids": ["PK-A"]})
    assert response.status_code == 409
    assert session.commits == 0


# --------------------------------------------------------- weekly drought index note
class _SpanResult:
    def __init__(self, first, last):
        self._row = (first, last)

    def one(self):
        return self._row


class _SpanSession:
    def __init__(self, first, last, archived=None):
        self.first, self.last, self.archived = first, last, archived

    async def execute(self, _stmt):
        return _SpanResult(self.first, self.last)

    async def scalar(self, _stmt):  # earliest archived rainfall day (gv_history_observations)
        return self.archived


def _no_score(monkeypatch):
    async def missing(*_a, **_k):
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="no drought score computed yet")

    monkeypatch.setattr(officer.drought_api, "get_drought_score", missing)


@pytest.mark.asyncio
async def test_missing_drought_index_names_the_short_rainfall_record(monkeypatch):
    from datetime import date
    _no_score(monkeypatch)
    score, note = await officer._drought_score(_SpanSession(date(2024, 1, 1), date(2026, 9, 30)), _user("field_officer"), "R1")
    assert score is None
    assert "2024-01-01 to 2026-09-30" in note and "about 2.7 years" in note
    assert str(officer.settings.DROUGHT_SPI_MIN_YEARS) in note


@pytest.mark.asyncio
async def test_missing_drought_index_counts_archived_rainfall(monkeypatch):
    from datetime import date
    _no_score(monkeypatch)
    session = _SpanSession(date(2024, 1, 1), date(2026, 9, 30), archived=date(2020, 1, 1))
    score, note = await officer._drought_score(session, _user("field_officer"), "R1")
    assert score is None
    assert "2020-01-01 to 2026-09-30" in note and "about 6.7 years" in note


@pytest.mark.asyncio
async def test_missing_drought_index_with_no_rainfall_says_so(monkeypatch):
    _no_score(monkeypatch)
    score, note = await officer._drought_score(_SpanSession(None, None), _user("field_officer"), "R1")
    assert score is None and "none is stored" in note


@pytest.mark.asyncio
async def test_stored_drought_index_is_returned_unchanged(monkeypatch):
    async def stored(*_a, **_k):
        return {"drought_score": 61.0, "severity": "MODERATE"}

    monkeypatch.setattr(officer.drought_api, "get_drought_score", stored)
    score, note = await officer._drought_score(_SpanSession(None, None), _user("field_officer"), "R1")
    assert score == {"drought_score": 61.0, "severity": "MODERATE"} and note is None


def test_flood_note_for_officers_names_the_radar_date_not_a_cli_command():
    note = officer._flood_note({"regions": [], "detail": "Run POST /intelligence/flood/extent ..."},
                               [{"dataset": "sentinel1", "latest_observation": "2026-08-16"}])
    assert "2026-08-16" in note and "POST" not in note and "cli" not in note.lower()
    assert "No Sentinel-1 radar" in officer._flood_note({"regions": []}, [])
    assert officer._flood_note({"regions": [{"x": 1}], "detail": "kept"}, []) == "kept"


def test_an_operator_is_assigned_exactly_one_district(client):
    app.dependency_overrides[get_current_user] = lambda: _user("admin", "boss", "u-0")
    session = _Session([_user("operator", "op", "u-2")])

    async def fake_db():
        yield session

    app.dependency_overrides[get_db] = fake_db
    two = client.put("/api/v1/officer/admin/assignments/u-2", json={"region_ids": ["PK-A", "PK-B"]})
    assert two.status_code == 422 and "exactly one" in two.json()["detail"]
    assert session.commits == 0
