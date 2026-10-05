"""Module 9.3 — Sentinel-1 flood detection: pre-flood vs during-flood change.

No Earth Engine and no database. The Earth Engine client is a MagicMock, so the
tests pin WHICH operations are built (the −15 dB cut from the registry, median
reference vs minimum event composite, during AND NOT pre), not their numbers.
"""
from __future__ import annotations

import asyncio
from datetime import date, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence import event_service
from app.intelligence import flood as flood_engine
from app.main import app
from app.services import flood_extent as fx


# ---------------------------------------------------------------------------
# Threshold: one documented value, one place
# ---------------------------------------------------------------------------


def test_the_documented_minus_15_db_cut_comes_from_the_registry():
    assert fx.water_spec().threshold == -15.0
    # The flood engine's provenance value is read from the same spec.
    assert flood_engine.DEFAULT_PARAMETERS.water_threshold_db == fx.water_spec().threshold


# ---------------------------------------------------------------------------
# Windows
# ---------------------------------------------------------------------------


def test_reference_window_ends_the_day_before_the_event_window():
    w = fx.plan_windows(date(2026, 8, 30), during_days=12, pre_days=30)
    assert (w.during_start, w.during_end) == (date(2026, 8, 18), date(2026, 8, 30))
    assert w.pre_end == date(2026, 8, 17)
    assert (w.pre_end - w.pre_start).days + 1 == 30


def test_an_earlier_event_onset_moves_the_reference_before_the_flood():
    """Water that arrived before the event window must not become 'normal'."""
    w = fx.plan_windows(date(2026, 8, 30), during_days=12, onset=date(2026, 8, 5))
    assert w.pre_end == date(2026, 8, 4)


def test_a_later_onset_does_not_overlap_the_event_window():
    w = fx.plan_windows(date(2026, 8, 30), during_days=12, onset=date(2026, 8, 25))
    assert w.pre_end == date(2026, 8, 17)


@pytest.mark.parametrize("during,pre", [(0, 30), (12, 0)])
def test_rejects_empty_windows(during, pre):
    with pytest.raises(ValueError):
        fx.plan_windows(date(2026, 8, 30), during_days=during, pre_days=pre)


# ---------------------------------------------------------------------------
# Invalid geometry is dropped, valid kept
# ---------------------------------------------------------------------------

_SQUARE = [[[70, 30], [70.1, 30], [70.1, 30.1], [70, 30.1], [70, 30]]]


def _feature(geometry):
    return {"type": "Feature", "geometry": geometry, "properties": {}}


def test_clean_polygons_keeps_valid_and_drops_broken():
    features = [
        _feature({"type": "Polygon", "coordinates": _SQUARE}),
        _feature({"type": "MultiPolygon", "coordinates": [_SQUARE]}),
        _feature({"type": "Polygon", "coordinates": [[[70, 30], [70.1, 30], [70, 30]]]}),  # too few points
        _feature({"type": "Polygon", "coordinates": [[[70, 30], [70.1, 30], [70.1, 30.1], [70, 30.2]]]}),  # open ring
        _feature({"type": "Polygon", "coordinates": [[[70, 30], [float("nan"), 30], [70.1, 30.1], [70, 30]]]}),
        _feature({"type": "Point", "coordinates": [70, 30]}),
        _feature(None),
        "not a feature",
    ]
    clean, dropped = fx.clean_polygons(features)
    assert [f["geometry"]["type"] for f in clean] == ["Polygon", "MultiPolygon"]
    assert dropped == 6


# ---------------------------------------------------------------------------
# Temporal progression
# ---------------------------------------------------------------------------


def _pt(day, area, status="ok"):
    return {"observation_date": date(2026, 8, day), "status": status, "inundation_area_km2": area}


def test_progression_labels_each_phase_without_interpolating():
    points = [
        _pt(1, 0.2),            # before the flood
        _pt(6, 12.0),           # first real inundation
        _pt(11, 40.0),          # growing
        _pt(16, None, "no_pre_reference"),
        _pt(21, 95.0),          # peak
        _pt(26, 30.0),          # shrinking
        _pt(30, 0.5),           # gone
    ]
    phases = [p["phase"] for p in fx.progression_phases(points)]
    assert phases == [
        "no_inundation", "initial", "expanding", "unavailable", "peak", "receding", "receded",
    ]


def test_progression_with_no_flood_never_claims_a_peak():
    phases = [p["phase"] for p in fx.progression_phases([_pt(1, 0.0), _pt(6, 0.4)])]
    assert phases == ["no_inundation", "no_inundation"]


# ---------------------------------------------------------------------------
# Earth Engine change detection (mocked)
# ---------------------------------------------------------------------------


class _Client:
    """Stand-in EarthEngineClient: records the graph, returns canned payloads."""

    def __init__(self, payloads):
        self.ee = MagicMock()
        self.payloads = list(payloads)

    def initialise(self):
        return None

    def with_retry(self, fn, description=""):
        return self.payloads.pop(0)


def _counts(**per_region):
    return {"features": [
        {"properties": {"region_id": rid, "pre": pre, "during": during}}
        for rid, (pre, during) in per_region.items()
    ]}


def _run(monkeypatch, payloads, region_ids):
    client = _Client(payloads)
    monkeypatch.setattr(fx, "EarthEngineClient", lambda settings: client)
    windows = fx.plan_windows(date(2026, 8, 30), during_days=12)
    return fx._vectorise(SimpleNamespace(GEE_ROI_ASSET_ID="FAO/GAUL/2015/level2",
                                         GEE_ROI_ID_PROPERTY="ADM2_CODE"),
                         region_ids, windows), client


def test_new_inundation_is_during_water_and_not_pre_flood_water(monkeypatch):
    square = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _SQUARE}, "properties": {}}
    change = {"features": [{"properties": {
        "region_id": "40308",
        "areas": {"water": 150.0, "permanent": 60.0, "inundation": 95.5,
                  "low_lying": 800.0, "inundation_low": 80.0},
        "water": {"features": [square]},
        "polygon_count": 1,
    }}]}
    extents, client = _run(monkeypatch, [_counts(**{"40308": (5, 3)}), change], ["40308"])

    collection = client.ee.ImageCollection.return_value.filterDate.return_value \
        .filterBounds.return_value.filter.return_value.filter.return_value.select.return_value
    # Median for the reference, minimum for the event, both speckle-filtered,
    # both thresholded at the registry's -15 dB.
    reference = collection.median.return_value.focal_median.return_value
    event = collection.min.return_value.focal_median.return_value
    reference.lt.assert_called_with(-15.0)
    event.lt.assert_called_with(-15.0)
    # inundation = during_water AND NOT pre_water
    pre_water = reference.lt.return_value.And.return_value
    during_water = event.lt.return_value.And.return_value
    during_water.And.assert_any_call(pre_water.Not.return_value)

    e = extents["40308"]
    assert e.status == fx.STATUS_OK
    assert (e.inundation_area_km2, e.permanent_water_area_km2, e.water_area_km2) == (95.5, 60.0, 150.0)
    assert (e.low_lying_area_km2, e.inundation_low_lying_km2) == (800.0, 80.0)
    assert e.geometry["features"] == [square]
    assert (e.pre_scene_count, e.during_scene_count) == (5, 3)


def test_missing_reference_never_turns_all_water_into_flood(monkeypatch):
    extents, client = _run(monkeypatch, [_counts(**{"1": (0, 4), "2": (3, 0)})], ["1", "2"])
    assert extents["1"].status == fx.STATUS_NO_PRE
    assert extents["2"].status == fx.STATUS_NO_DURING
    assert all(e.geometry is None and e.inundation_area_km2 is None for e in extents.values())
    # Change detection was never built for an empty collection.
    collection = client.ee.ImageCollection.return_value.filterDate.return_value \
        .filterBounds.return_value.filter.return_value.filter.return_value.select.return_value
    collection.median.assert_not_called()


def test_invalid_polygons_from_earth_engine_are_dropped_and_counted(monkeypatch):
    bad = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[70, 30], [70, 30]]]}}
    change = {"features": [{"properties": {
        "region_id": "7", "areas": {"inundation": 0.0}, "water": {"features": [bad]}, "polygon_count": 1,
    }}]}
    extents, _ = _run(monkeypatch, [_counts(**{"7": (2, 2)}), change], ["7"])
    assert extents["7"].geometry is None
    assert extents["7"].dropped_invalid == 1


# ---------------------------------------------------------------------------
# The alert engine consumes pixel-level detection through the flood stage
# ---------------------------------------------------------------------------


class _Features:
    async def execute(self, _stmt):
        return self

    def scalars(self):
        return self

    def all(self):
        return []  # no stored water_fraction features this cycle


def test_pixel_change_extent_becomes_a_flood_hazard_score(monkeypatch):
    extent = SimpleNamespace(
        region_id="40308", status="ok", observation_date=date(2026, 8, 30),
        pre_window_start=date(2026, 7, 19), pre_window_end=date(2026, 8, 17),
        permanent_water_area_km2=60.0, inundation_area_km2=300.0,
    )
    written = {}

    async def fake_extents(db, reference_date):
        return {"40308": extent}

    async def fake_stats(db):
        return {"40308": SimpleNamespace(area_km2=1000.0)}

    async def fake_upsert(db, model, rows, constraint):
        written["rows"] = rows

    monkeypatch.setattr(event_service, "_recent_change_extents", fake_extents)
    monkeypatch.setattr(event_service, "load_geometry_stats", fake_stats)
    monkeypatch.setattr(event_service, "_upsert", fake_upsert)

    result = asyncio.run(event_service.detect_floods(_Features(), reference_date=date(2026, 8, 30)))
    (row,) = written["rows"]
    # 300 km² of new water in a 1000 km² district = 0.30 → MAJOR (0.20–0.35).
    assert row["level"] == flood_engine.MAJOR
    assert row["confidence"] == event_service.PIXEL_CHANGE_CONFIDENCE
    assert row["contributors"]["items"][0]["component"] == "sar_change_detection"
    assert row["contributors"]["assessment"]["new_water_fraction"] == pytest.approx(0.30)
    assert "pre-flood vs during-flood" in row["reason"]
    assert result.details["from_pixel_change"] == 1
    # ...and that level is one the alert engine raises an alert for.
    assert alert_rules.FLOOD_LEVEL_TO_SEVERITY[row["level"]] == alert_rules.SEVERITY_WARNING


def test_no_features_and_no_extents_reports_why(monkeypatch):
    async def none(db, reference_date):
        return {}

    monkeypatch.setattr(event_service, "_recent_change_extents", none)
    result = asyncio.run(event_service.detect_floods(_Features(), reference_date=date(2026, 8, 30)))
    assert result.status == "partial"
    assert "pixel-change flood extents" in result.details["note"]


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------


class _Empty(_Features):
    def __init__(self):
        self.added = []

    async def scalar(self, _stmt=None):
        return None

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        return None


@pytest.fixture
def client():
    def user(role):
        return User(id=f"id-{role}", username=role, email=f"{role}@x.org", role=role,
                    is_active=True, hashed_password="$2b$12$x")

    def as_role(role):
        async def fake_db():
            yield _Empty()
        app.dependency_overrides[get_current_user] = lambda: user(role)
        app.dependency_overrides[get_db] = fake_db

    yield TestClient(app), as_role
    app.dependency_overrides.clear()


def test_progression_endpoint_says_when_there_is_nothing(client):
    http, as_role = client
    as_role("viewer")
    body = http.get("/api/v1/intelligence/flood/extent/40308/progression").json()
    assert body["count"] == 0 and body["points"] == []
    assert body["detail"] == "no flood extent stored for this district"


def test_history_mode_is_selected_by_a_date_range(client):
    http, as_role = client
    as_role("viewer")
    body = http.get("/api/v1/intelligence/flood/extent?start=2026-08-01&end=2026-08-31").json()
    assert body["mode"] == "history"


def test_explicit_unknown_district_is_a_404_not_an_earth_engine_call(client):
    http, as_role = client
    as_role("operator")
    response = http.post("/api/v1/intelligence/flood/extent?region_id=nowhere")
    assert response.status_code == 404
    assert "nowhere" in response.json()["detail"]
