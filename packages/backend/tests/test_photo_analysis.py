# packages/backend/tests/test_photo_analysis.py
"""The colour heuristic, and the endpoint that stores its result."""
import io

import httpx
import pytest
from PIL import Image

from app.api.v1.endpoints import officer
from app.core import deps
from app.services import photo_analysis
from test_officer import JPEG, _fake_storage, _report, client, officer_client  # noqa: F401 (fixtures)

SKY, WATER, DRY, CROP = (110, 170, 235), (50, 100, 170), (175, 130, 70), (60, 140, 50)


def _photo(top, ground, fmt="JPEG", size=(600, 450), **save) -> bytes:
    img = Image.new("RGB", size, ground)
    img.paste(top, (0, 0, size[0], size[1] // 3))
    out = io.BytesIO()
    img.save(out, fmt, **save)
    return out.getvalue()


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP"])
@pytest.mark.parametrize("ground,label", [(WATER, "flood"), (DRY, "drought"), (CROP, "normal")])
def test_label_follows_the_ground_not_the_sky(fmt, ground, label):
    result = photo_analysis.analyse(_photo(SKY, ground, fmt))
    assert result["label"] == label
    assert 0 <= result["water_share"] <= 1 and 0 <= result["drought_share"] <= 1


@pytest.mark.parametrize("ground,is_water", [
    ((20, 45, 15), False),   # dark green leaves
    ((30, 30, 30), False),   # neutral shadow
    ((45, 38, 34), False),   # brownish shadow
    ((36, 38, 45), True),    # dark, greyish, leaning blue
    ((15, 25, 48), True),    # dark, clearly blue
    ((150, 165, 180), False),  # pale blue-grey, under 30% saturation
])
def test_dark_pixels_are_water_only_when_bluish(ground, is_water):
    share = photo_analysis.analyse(_photo(SKY, ground, "PNG"))["water_share"]
    assert share > 0.9 if is_water else share < 0.05


@pytest.mark.parametrize("water_part,label", [(0.45, "normal"), (0.55, "flood")])
def test_flood_needs_half_the_ground(water_part, label):
    img = Image.new("RGB", (600, 450), CROP)
    img.paste(WATER, (0, 0, int(600 * water_part), 450))
    out = io.BytesIO()
    img.save(out, "PNG")
    assert photo_analysis.analyse(out.getvalue())["label"] == label


def test_exif_rotation_is_applied_before_the_sky_is_cut():
    # Stored sideways, as phones do: upright, the sky is on top.
    img = Image.open(io.BytesIO(_photo(SKY, CROP, "PNG"))).rotate(90, expand=True)
    exif = Image.Exif()
    exif[0x0112] = 6
    out = io.BytesIO()
    img.save(out, "JPEG", exif=exif)
    assert photo_analysis.analyse(out.getvalue())["water_share"] < 0.05


def test_unreadable_image_raises():
    with pytest.raises(photo_analysis.PhotoNotAnalysable):
        photo_analysis.analyse(JPEG)


@pytest.mark.parametrize("prefix", ["/officer", "/field"])
def test_endpoint_stores_photo_and_analysis(officer_client, monkeypatch, prefix):  # noqa: F811
    _fake_storage(monkeypatch, lambda r: httpx.Response(200, json={}))
    officer_client.session.scalars = [_report(), 0]
    response = officer_client.post(f"/api/v1{prefix}/reports/FR-1/analyze-photo",
                                   files={"file": ("a.jpg", _photo(SKY, WATER), "image/jpeg")})
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["label"] == "flood" and body["water_share"] > 0.9
    photo = next(o for o in officer_client.session.added if isinstance(o, officer.FieldReportPhoto))
    assert photo.analysis["label"] == "flood" and body["photo"]["analysis"] == photo.analysis


def test_unreadable_photo_is_still_kept(officer_client, monkeypatch):  # noqa: F811
    _fake_storage(monkeypatch, lambda r: httpx.Response(200, json={}))
    officer_client.session.scalars = [_report(), 0]
    response = officer_client.post("/api/v1/officer/reports/FR-1/analyze-photo",
                                   files={"file": ("a.jpg", JPEG, "image/jpeg")})
    assert response.status_code == 201 and response.json()["label"] is None
    assert officer_client.session.commits == 1


def test_only_the_analysis_route_opens_on_field():
    may = deps.field_officer_may_call
    assert may("/api/v1/field/reports/FR-1/analyze-photo")
    assert not may("/api/v1/field/reports/FR-1/x/analyze-photo")
    assert not may("/api/v1/field/FR-1/transition")
    assert not may("/api/v1/field/reports/FR-1")
