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
    # fx3: inundation = during_water AND NOT (pre_water OR JRC permanent water)
    pre_water = reference.lt.return_value.And.return_value
    during_water = event.lt.return_value.And.return_value
    permanent = pre_water.Or.return_value
    during_water.And.assert_any_call(permanent.Not.return_value)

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


# ---------------------------------------------------------------------------
# fx3: permanent water, backscatter drop, minimum mapping unit
# ---------------------------------------------------------------------------


def test_fx3_requires_a_real_backscatter_drop_and_excludes_jrc_permanent_water(monkeypatch):
    change = {"features": [{"properties": {
        "region_id": "40308", "areas": {"inundation": 0.0}, "water": {"features": []}, "polygon_count": 0,
    }}]}
    _, client = _run(monkeypatch, [_counts(**{"40308": (4, 2)}), change], ["40308"])
    ee = client.ee

    # JRC Global Surface Water occurrence, unmasked, at the permanent cut.
    ee.Image.assert_any_call("JRC/GSW1_4/GlobalSurfaceWater")
    jrc = ee.Image.return_value.select.return_value.unmask.return_value
    jrc.gte.assert_called_with(fx.JRC_PERMANENT_OCCURRENCE_PCT)

    collection = ee.ImageCollection.return_value.filterDate.return_value \
        .filterBounds.return_value.filter.return_value.filter.return_value.select.return_value
    reference = collection.median.return_value.focal_median.return_value
    event = collection.min.return_value.focal_median.return_value
    # Permanent = pre-flood water OR JRC permanent water.
    reference.lt.return_value.And.return_value.Or.assert_called_with(jrc.gte.return_value)
    # The event must be darker than the reference by the documented margin.
    event.subtract.assert_called_with(reference)
    event.subtract.return_value.lte.assert_called_with(-fx.MIN_BACKSCATTER_DROP_DB)


def test_fx4_is_the_stored_calculation_version():
    assert fx.EXTENT_VERSION == "fx4"
    assert fx.MIN_BACKSCATTER_DROP_DB > 0 and fx.MIN_CLUSTER_PIXELS >= 2


# ---------------------------------------------------------------------------
# fx4: same-season recurrence separates paddy-like water from unusual water
# ---------------------------------------------------------------------------


def test_recurrence_windows_shift_the_event_window_back_by_whole_years():
    windows = fx.plan_windows(date(2026, 8, 30), during_days=12)
    past = fx.recurrence_windows(windows, years=3)
    assert past == [
        (date(2025, 8, 18), date(2025, 8, 30)),
        (date(2024, 8, 18), date(2024, 8, 30)),
        (date(2023, 8, 18), date(2023, 8, 30)),
    ]
    assert [(b - a) for a, b in past] == [windows.during_end - windows.during_start] * 3


def test_recurrence_windows_stop_before_the_sentinel1_record_and_handle_leap_days():
    windows = fx.ChangeWindows(during_start=date(2020, 2, 20), during_end=date(2020, 2, 29),
                               pre_start=date(2020, 1, 1), pre_end=date(2020, 2, 19))
    past = fx.recurrence_windows(windows, years=6)
    assert past[0] == (date(2019, 2, 20), date(2019, 2, 28))      # 29 Feb -> 28 Feb
    assert all(a >= fx.RECURRENCE_EARLIEST for a, _ in past)
    assert len(past) == 5                                         # 2019..2015; 2014 left out


def test_seasonal_split_is_reported_and_never_subtracted(monkeypatch):
    square = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _SQUARE},
              "properties": {"seasonal_share": 0.8}}
    change = {"features": [{"properties": {
        "region_id": "40308",
        "areas": {"water": 150.0, "permanent": 60.0, "inundation": 100.0, "inundation_crop": 90.0,
                  "inundation_seasonal": 70.0, "inundation_seasonal_crop": 65.0,
                  "inundation_recurrence_unknown": 5.0},
        "water": [square],
        "polygon_count": 1,
    }}]}
    extents, client = _run(monkeypatch, [_counts(**{"40308": (5, 3)}), change], ["40308"])
    e = extents["40308"]
    assert e.inundation_area_km2 == 100.0                         # detection unchanged
    assert (e.inundation_seasonal_km2, e.inundation_seasonal_cropland_km2,
            e.inundation_recurrence_unknown_km2) == (70.0, 65.0, 5.0)
    assert e.recurrence_years == fx.RECURRENCE_YEARS
    summary = e.geometry["summary"]
    assert summary["inundation_seasonal_km2"] == 70.0
    assert len(summary["method"]["recurrence_windows"]) == fx.RECURRENCE_YEARS
    assert e.geometry["features"][0]["properties"]["seasonal_share"] == 0.8


def test_hazard_caveat_uses_recurrence_evidence_when_present():
    from app.intelligence.event_service import cropland_caveat

    def extent(**summary):
        return SimpleNamespace(inundation_area_km2=100.0, geometry={"summary": summary})

    text = cropland_caveat(extent(inundation_cropland_km2=90.0, inundation_seasonal_km2=70.0,
                                  inundation_seasonal_cropland_km2=65.0))
    assert "70% of the new water also appeared in the same season" in text and "65% on cropland" in text
    # Mostly unusual water: no paddy caveat, even though it is on cropland.
    assert cropland_caveat(extent(inundation_cropland_km2=90.0, inundation_seasonal_km2=10.0)) is None
    # fx3 rows (no recurrence) keep the land-cover caveat.
    assert "lies on cropland" in cropland_caveat(extent(inundation_cropland_km2=90.0))


# ---------------------------------------------------------------------------
# Rainfall screening: only chooses where to look; SAR decides
# ---------------------------------------------------------------------------


def test_rain_screen_keeps_wet_districts_wettest_first_and_bounded():
    totals = {"a": 80.0, "b": 200.0, "c": 74.9, "d": None, "e": 120.0, "f": 120.0}
    assert fx.select_rain_candidates(totals, min_mm=75.0, limit=10) == ["b", "e", "f", "a"]
    assert fx.select_rain_candidates(totals, min_mm=75.0, limit=2) == ["b", "e"]
    assert fx.select_rain_candidates({}, min_mm=75.0) == []


class _NoScores:
    """AsyncSession stand-in: no flood scores, no events."""

    async def scalar(self, _stmt=None):
        return None

    async def execute(self, _stmt):
        return self

    def scalars(self):
        return self

    def all(self):
        return []


def test_without_flood_scores_rainfall_screening_selects_districts(monkeypatch):
    calls = {}

    async def fake_totals(db, end, **kw):
        return ({"40308": 140.0, "40407": 20.0}, date(2026, 8, 29),
                {"40308": date(2026, 8, 12), "40407": date(2026, 8, 20)})

    async def fake_store(db, *, regions, window_start, window_end, **kw):
        calls["regions"] = list(regions)
        calls["onset"] = kw.get("onset")
        return fx.ExtentResult(regions_requested=len(calls["regions"]), regions_vectorised=1)

    monkeypatch.setattr(fx, "rainfall_totals", fake_totals)
    monkeypatch.setattr(fx, "vectorise_and_store", fake_store)
    out = asyncio.run(fx.detect_for_date(_NoScores(), reference_date=date(2026, 8, 30)))

    # Only the wet district is examined, with no severity attached: rain is a
    # screen, not a detection.
    assert calls["regions"] == [("40308", None, None)]
    assert out["selection"]["method"] == "rainfall_screen"
    assert out["selection"]["rain_mm"] == {"40308": 140.0}
    # The pre-flood reference is anchored before the rain began, so standing
    # flood water cannot become part of the "normal" reference.
    assert calls["onset"] == date(2026, 8, 12)


def test_missing_rainfall_data_is_reported_not_treated_as_no_rain(monkeypatch):
    async def no_data(db, end, **kw):
        return {}, None, {}

    async def must_not_run(*a, **k):
        raise AssertionError("no district should be sent to Earth Engine")

    monkeypatch.setattr(fx, "rainfall_totals", no_data)
    monkeypatch.setattr(fx, "vectorise_and_store", must_not_run)
    out = asyncio.run(fx.detect_for_date(_NoScores(), reference_date=date(2026, 12, 1)))
    assert out["regions_requested"] == 0
    assert "rainfall data unavailable" in out["detail"]


def test_wettest_spell_finds_the_heaviest_window_and_its_start():
    d = date(2026, 8, 1)
    daily = {"r": {d + timedelta(days=i): mm for i, mm in enumerate([0, 5, 60, 40, 0, 0, 0, 0, 0, 0, 0, 30])}}
    total, start = fx.wettest_spells(daily, window_days=3)["r"]
    assert (total, start) == (105.0, d + timedelta(days=1))
    # Missing days are absent observations, not zero: a lone day still counts.
    assert fx.wettest_spells({"x": {d: 12.0}}, window_days=10)["x"] == (12.0, d)


def test_polygons_returned_as_a_list_are_kept(monkeypatch):
    """Earth Engine returns the polygons as an ee.List (a FeatureCollection held
    as a property serialises without its features)."""
    square = {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _SQUARE}, "properties": {}}
    change = {"features": [{"properties": {
        "region_id": "9", "areas": {"inundation": 12.0}, "water": [square, square], "polygon_count": 2,
    }}]}
    extents, _ = _run(monkeypatch, [_counts(**{"9": (3, 2)}), change], ["9"])
    assert extents["9"].geometry["features"] == [square, square]
    assert extents["9"].polygon_count == 2


def test_cropland_dominated_extent_carries_the_paddy_caveat_without_changing_score():
    paddy = SimpleNamespace(inundation_area_km2=100.0,
                            geometry={"type": "FeatureCollection", "features": [],
                                      "summary": {"inundation_cropland_km2": 95.0}})
    town = SimpleNamespace(inundation_area_km2=100.0,
                           geometry={"type": "FeatureCollection", "features": [],
                                     "summary": {"inundation_cropland_km2": 10.0}})
    assert "95%" in event_service.cropland_caveat(paddy)
    assert "paddy" in event_service.cropland_caveat(paddy)
    assert event_service.cropland_caveat(town) is None
    # fx2 rows have no summary: no caveat, no error.
    assert event_service.cropland_caveat(SimpleNamespace(inundation_area_km2=5.0, geometry=None)) is None
