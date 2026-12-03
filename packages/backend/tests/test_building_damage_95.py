"""Module 9.5 — building-level damage assessment.

No Earth Engine and no database: the extraction and the flood-extent lookup
are replaced, and a minimal session records what would be written. The tests
pin the methodology (linear-intensity change, project thresholds, never-SAFE
for missing data, count-based aggregation) and every status path.
"""
from __future__ import annotations

import asyncio
import math
from datetime import date
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence import building_damage as bd
from app.intelligence import damage as area_engine
from app.intelligence import event_service
from app.main import app
from app.services import building_damage as service


def _db_for_change(pre_db: float, pct: float, brighter: bool = True) -> float:
    lin = 10 ** (pre_db / 10) * (1 + pct / 100 if brighter else 1 - pct / 100)
    return 10 * math.log10(lin)


# ---------------------------------------------------------------------------
# Methodology
# ---------------------------------------------------------------------------


def test_change_is_on_linear_intensity_not_decibels():
    # +3.0103 dB doubles the power: a 100% change, not "30%" of the dB value.
    assert bd.backscatter_change_pct(-10.0, -10.0 + 3.0103) == pytest.approx(100.0, abs=0.01)
    assert bd.backscatter_change_pct(-12.0, -12.0) == 0.0


def test_darkening_counts_like_brightening():
    """Loss of double bounce darkens a damaged building; |change| catches it."""
    darker = _db_for_change(-8.0, 60, brighter=False)
    assert bd.backscatter_change_pct(-8.0, darker) == pytest.approx(60.0, abs=0.01)


@pytest.mark.parametrize(
    "pct,expected",
    [(0, bd.SAFE), (24.99, bd.SAFE), (25.0, bd.PARTIAL), (40, bd.PARTIAL),
     (50.0, bd.PARTIAL), (50.01, bd.DESTROYED), (90, bd.DESTROYED)],
)
def test_project_scope_thresholds(pct, expected):
    assert bd.classify(pct) == expected


def test_thresholds_are_configuration_not_literals():
    stricter = bd.BuildingDamageParameters(destroyed_change_pct=70, partial_change_pct=40)
    assert bd.classify(60, stricter) == bd.PARTIAL
    with pytest.raises(ValueError):
        bd.BuildingDamageParameters(destroyed_change_pct=20, partial_change_pct=30)


def test_water_cut_comes_from_the_registry():
    from app.services.flood_extent import water_spec

    assert bd.DEFAULT_PARAMETERS.water_threshold_db == water_spec().threshold == -15.0


@pytest.mark.parametrize(
    "kwargs,reason",
    [
        ({"pre_db": -8, "post_db": -2, "pixel_count": 1}, bd.REASON_TOO_SMALL),
        ({"pre_db": None, "post_db": -2, "pixel_count": 9}, bd.REASON_NO_PRE),
        ({"pre_db": -8, "post_db": None, "pixel_count": 9}, bd.REASON_NO_POST),
        ({"pre_db": float("nan"), "post_db": -2, "pixel_count": 9}, bd.REASON_INVALID),
        ({"pre_db": -8, "post_db": -20, "pixel_count": 9, "post_water_fraction": 0.9}, bd.REASON_STILL_FLOODED),
    ],
)
def test_missing_or_unjudgeable_data_is_never_safe(kwargs, reason):
    result = bd.assess_building(**kwargs)
    assert result.classification == bd.INSUFFICIENT_DATA
    assert result.reason == reason
    assert not result.assessed


def test_a_measurable_building_is_classified():
    r = bd.assess_building(pre_db=-8.0, post_db=_db_for_change(-8.0, -60), pixel_count=6, post_water_fraction=0.0)
    assert (r.classification, r.change_pct) == (bd.DESTROYED, pytest.approx(60.0, abs=0.01))


def test_aggregates_are_count_based_and_exclude_insufficient():
    counts = bd.DamageCounts()
    for cls, n in ((bd.DESTROYED, 2), (bd.PARTIAL, 4), (bd.SAFE, 14)):
        counts.add(cls, n=n)
    counts.add(bd.INSUFFICIENT_DATA, bd.REASON_TOO_SMALL, n=30)
    j = counts.to_json()
    assert (j["assessed"], j["total_buildings"]) == (20, 50)
    assert j["damage_density_pct"] == 30.0          # (2+4)/20
    assert j["destroyed_share_pct"] == 10.0
    assert j["partial_share_pct"] == 20.0
    assert j["damage_index"] == 20.0                # (2 + 0.5*4)/20
    assert j["insufficient_reasons"] == {bd.REASON_TOO_SMALL: 30}


def test_district_totals_merge_counts_not_percentages():
    small = bd.DamageCounts(destroyed=1, safe=1)        # 50% density
    large = bd.DamageCounts(destroyed=1, safe=99)       # 1% density
    merged = small.merge(large)
    assert merged.damage_density == pytest.approx(2 / 102 * 100, abs=0.01)  # not (50+1)/2


def test_nothing_assessed_gives_no_density_rather_than_zero():
    assert bd.DamageCounts(insufficient=5).damage_density is None


# ---------------------------------------------------------------------------
# Service status paths (Earth Engine replaced)
# ---------------------------------------------------------------------------


class _Session:
    def __init__(self):
        self.added: list = []

    async def get(self, model, key):
        return SimpleNamespace(province="Balochistan", district="Nasirabad District")

    def add(self, obj):
        self.added.append(obj)

    def add_all(self, objs):
        self.added.extend(objs)

    async def flush(self):
        return None

    async def commit(self):
        return None


_SQ = [[[68.10, 28.59], [68.1002, 28.59], [68.1002, 28.5902], [68.10, 28.5902], [68.10, 28.59]]]


def _extent(**over):
    return SimpleNamespace(**{
        "status": "ok", "observation_date": date(2026, 8, 30), "event_id": "GV-FLOOD-1",
        "pre_window_start": date(2026, 7, 19), "pre_window_end": date(2026, 8, 17),
        "geometry": {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": _SQ}}]},
        **over,
    })


def _run(monkeypatch, *, extent=None, extraction=None, error=None, today=date(2026, 10, 1)):
    async def fake_extent(db, region_id, event_id, extent_date):
        return extent

    def fake_extract(*a, **k):
        if error:
            raise error
        return extraction

    monkeypatch.setattr(service, "_flood_extent", fake_extent)
    monkeypatch.setattr(service, "_extract", fake_extract)
    session = _Session()
    row = asyncio.run(service.run_assessment(session, region_id="40308", today=today))
    buildings = [o for o in session.added if type(o).__name__ == "BuildingDamage"]
    return row, buildings


def _building(lon, pre_db, post_db, pixels=6, water=0.0):
    ring = [[lon, 28.59], [lon + 0.0002, 28.59], [lon + 0.0002, 28.5902], [lon, 28.5902], [lon, 28.59]]
    return {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [ring]},
            "properties": {"pre_mean": 10 ** (pre_db / 10), "post_mean": 10 ** (post_db / 10),
                           "pre_count": pixels, "post_count": pixels, "water_mean": water, "area_m2": 440.0}}


def test_no_flood_extent_is_an_explicit_status(monkeypatch):
    row, buildings = _run(monkeypatch, extent=None)
    assert row.status == service.STATUS_NO_EXTENT and buildings == []
    assert row.destroyed is None and row.safe is None  # no fake zeros


def test_missing_sar_is_insufficient_not_safe(monkeypatch):
    row, buildings = _run(monkeypatch, extent=_extent(), extraction=service.Extraction(0, 3, 120))
    assert row.status == service.STATUS_INSUFFICIENT_SAR
    assert "pre 0 scene" in row.status_detail and buildings == []


def test_post_window_in_the_future_is_insufficient(monkeypatch):
    row, _ = _run(monkeypatch, extent=_extent(), extraction=None, today=date(2026, 8, 30))
    assert row.status == service.STATUS_INSUFFICIENT_SAR
    assert "has not happened yet" in row.status_detail


def test_missing_footprint_asset_is_reported(monkeypatch):
    error = service.AssessmentError(service.STATUS_NO_FOOTPRINTS, "asset not readable")
    row, buildings = _run(monkeypatch, extent=_extent(), error=error)
    assert row.status == service.STATUS_NO_FOOTPRINTS and buildings == []


def test_earth_engine_failure_is_failed_never_safe(monkeypatch):
    row, buildings = _run(monkeypatch, extent=_extent(), error=RuntimeError("quota"))
    assert row.status == service.STATUS_FAILED
    assert "quota" in row.status_detail and buildings == [] and row.safe is None


def test_buildings_are_classified_persisted_and_counted(monkeypatch):
    feats = [
        _building(68.100, -8.0, _db_for_change(-8.0, -70)),                # DESTROYED (darkened)
        _building(68.101, -8.0, _db_for_change(-8.0, -30)),                # PARTIAL (darkened)
        _building(68.102, -8.0, _db_for_change(-8.0, 5)),                  # SAFE
        _building(68.103, -8.0, -8.0, pixels=1),                           # too small
        _building(68.104, -8.0, -21.0, water=0.95),                        # still flooded
        {"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[68, 28], [68, 28]]]}, "properties": {}},
    ]
    row, buildings = _run(monkeypatch, extent=_extent(), extraction=service.Extraction(5, 3, 6, feats))
    assert row.status == service.STATUS_OK
    assert (row.destroyed, row.partial, row.safe, row.insufficient) == (1, 1, 1, 2)
    assert row.invalid_geometries == 1
    assert row.damage_density_pct == pytest.approx(66.67, abs=0.01)
    assert row.event_id == "GV-FLOOD-1" and row.flood_extent_date == date(2026, 8, 30)
    assert (row.pre_window_start, row.post_window_start) == (date(2026, 7, 19), date(2026, 8, 31))
    assert len(buildings) == 5 and len({b.building_id for b in buildings}) == 5
    assert {b.classification for b in buildings} == set(bd.ALL_STATES)
    assert row.population_status.startswith("unavailable")


def test_a_capped_run_is_partial_and_says_so(monkeypatch):
    params = bd.BuildingDamageParameters(max_buildings=1)
    monkeypatch.setattr(bd, "parameters_from_settings", lambda: params)
    row, _ = _run(monkeypatch, extent=_extent(),
                  extraction=service.Extraction(5, 3, 40, [_building(68.1, -8.0, -8.0)]))
    assert row.status == service.STATUS_PARTIAL
    assert "1 of 40" in row.status_detail


def test_building_ids_are_stable():
    assert service.building_id("MS", 28.59, 68.1) == service.building_id("MS", 28.59, 68.1)
    assert service.building_id("MS", 28.59, 68.1) != service.building_id("MS", 28.59, 68.10001)


# ---------------------------------------------------------------------------
# Risk (9.6) and alert (9.7) integration
# ---------------------------------------------------------------------------


def _assessment(index, destroyed=6, partial=4, safe=10):
    return SimpleNamespace(
        id="a" * 36, region_id="40308", event_id="GV-FLOOD-1", post_window_end=date(2026, 9, 20),
        damage_index=index, damage_density_pct=50.0, destroyed_share_pct=30.0, partial_share_pct=20.0,
        destroyed=destroyed, partial=partial, safe=safe, insufficient=3,
    )


def test_building_level_result_becomes_the_damage_hazard_score():
    row = event_service._building_level_row(_assessment(60.0), date(2026, 9, 21))
    assert (row["hazard"], row["score"], row["level"]) == ("building_damage", 60.0, area_engine.DESTROYED)
    assert row["contributors"]["assessment"]["unit_of_assessment"] == "building"
    assert row["confidence"] == event_service.BUILDING_LEVEL_CONFIDENCE


def test_damage_levels_now_reach_the_alert_engine():
    assert alert_rules.severity_for(area_engine.DESTROYED, "building_damage") == alert_rules.SEVERITY_CRITICAL
    assert alert_rules.severity_for(area_engine.PARTIAL, "building_damage") == alert_rules.SEVERITY_WARNING
    assert alert_rules.severity_for(area_engine.SAFE, "building_damage") is None
    assert alert_rules.PERSISTENCE_REQUIRED["building_damage"] == 1


def test_damage_stage_uses_building_level_without_stored_sar(monkeypatch):
    written = {}

    async def none(db, *, start, end):
        return {}

    async def recent(db, reference_date):
        return {"40308": _assessment(35.0)}

    async def stats(db):
        return {}

    async def upsert(db, model, rows, constraint):
        written["rows"] = rows

    monkeypatch.setattr(event_service, "_mean_vv", none)
    monkeypatch.setattr(event_service, "_recent_building_assessments", recent)
    monkeypatch.setattr(event_service, "load_geometry_stats", stats)
    monkeypatch.setattr(event_service, "_upsert", upsert)
    result = asyncio.run(event_service.assess_building_damage(None, reference_date=date(2026, 9, 21)))
    (row,) = written["rows"]
    assert (row["level"], row["score"]) == (area_engine.PARTIAL, 35.0)
    assert result.details["from_building_level"] == 1


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------


class _Empty:
    async def execute(self, _stmt):
        return self

    def scalars(self):
        return self

    def all(self):
        return []

    def first(self):
        return None

    def one(self):
        return (0, 0, 0)

    async def scalar(self, _stmt=None):
        return 0

    async def get(self, model, key):
        return None


@pytest.fixture
def client():
    def as_role(role):
        async def fake_db():
            yield _Empty()
        app.dependency_overrides[get_current_user] = lambda: User(
            id=f"id-{role}", username=role, email=f"{role}@x.org", role=role, is_active=True)
        app.dependency_overrides[get_db] = fake_db
    yield TestClient(app), as_role
    app.dependency_overrides.clear()


BASE = "/api/v1/intelligence/damage/buildings"


def test_summary_without_assessments_says_so_without_zeros(client):
    http, as_role = client
    as_role("viewer")
    body = http.get(f"{BASE}/summary").json()
    assert body["detail"] == "No building damage assessment is available for this event."
    assert body["totals"] is None


def test_unknown_classification_is_rejected(client):
    http, as_role = client
    as_role("viewer")
    assert http.get(f"{BASE}?region_id=40308&classification=RUBBLE").status_code == 422


def test_building_list_needs_a_district_or_assessment(client):
    http, as_role = client
    as_role("viewer")
    assert http.get(BASE).status_code == 422


def test_assessing_and_status_are_operator_only(client):
    http, as_role = client
    as_role("viewer")
    assert http.post(f"{BASE}/assess?region_id=40308").status_code == 403
    assert http.get(f"{BASE}/status").status_code == 403


def test_reads_require_sign_in():
    app.dependency_overrides.clear()
    assert TestClient(app).get(f"{BASE}/summary").status_code == 401



# --- bd2 safeguards (found on the first real run) ---------------------------


def test_brightening_beside_flood_water_is_never_destroyed():
    """Water beside a standing wall raises backscatter (double bounce)."""
    r = bd.assess_building(pre_db=-8.0, post_db=_db_for_change(-8.0, 80), pixel_count=6, post_water_fraction=0.0)
    assert r.classification == bd.INSUFFICIENT_DATA and r.reason == bd.REASON_BRIGHTENED


def test_change_within_control_noise_is_safe():
    r = bd.assess_building(pre_db=-8.0, post_db=_db_for_change(-8.0, -15), pixel_count=6,
                           post_water_fraction=0.0, noise_floor=20.0)
    assert (r.classification, r.reason) == (bd.SAFE, bd.REASON_WITHIN_NOISE)


def test_darkening_beyond_noise_is_damage():
    r = bd.assess_building(pre_db=-8.0, post_db=_db_for_change(-8.0, -70), pixel_count=6,
                           post_water_fraction=0.0, noise_floor=40.0)
    assert r.classification == bd.DESTROYED


def test_noise_floor_needs_enough_controls():
    assert bd.noise_floor_pct([10.0] * (bd.MIN_CONTROL_BUILDINGS - 1)) is None
    floor = bd.noise_floor_pct([float(i) for i in range(101)])
    assert floor == pytest.approx(95.0)
    assert bd.noise_floor_pct([-50.0, 50.0] * 20) == 50.0  # magnitude, both directions


def test_control_floor_ignores_wet_and_tiny_controls():
    lin = lambda db: 10 ** (db / 10)  # noqa: E731
    dry = {"pre_mean": lin(-8.0), "post_mean": lin(-8.0) * 1.2, "pre_count": 5, "post_count": 5, "water_mean": 0}
    wet = {**dry, "water_mean": 0.4, "post_mean": lin(-8.0) * 3}
    tiny = {**dry, "pre_count": 1, "post_mean": lin(-8.0) * 3}
    floor, n = service.control_noise_floor([dry] * 40 + [wet] * 10 + [tiny] * 10, bd.DEFAULT_PARAMETERS)
    assert n == 40 and floor == pytest.approx(20.0, abs=0.05)


def test_missing_controls_are_stated_on_the_assessment(monkeypatch):
    feats = [_building(68.100, -8.0, _db_for_change(-8.0, -70))]
    row, _ = _run(monkeypatch, extent=_extent(), extraction=service.Extraction(5, 3, 1, feats))
    assert "no speckle noise floor" in row.status_detail
    assert row.parameters["noise_floor_change_pct"] is None


def test_noise_above_the_partial_cut_gives_no_verdict_not_safe():
    """When intact buildings already change more than the damage cuts, 'no change' proves nothing."""
    r = bd.assess_building(pre_db=-8.0, post_db=_db_for_change(-8.0, -10), pixel_count=6,
                           post_water_fraction=0.0, noise_floor=130.0)
    assert (r.classification, r.reason) == (bd.INSUFFICIENT_DATA, bd.REASON_BELOW_DETECTION)
