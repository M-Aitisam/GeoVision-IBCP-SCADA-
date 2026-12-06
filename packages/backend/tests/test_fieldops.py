"""Field operations: lifecycle table, geometry checks, request validation, confinement.

Offline. The database half (containment, triggers, RLS, the three workflows end
to end) is exercised against the real Supabase project by
scripts/smoke_fieldops.py, inside a transaction that is rolled back.
"""
from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.api.v1.endpoints import field_operations as api
from app.core import deps
from app.main import app
from app.services.fieldops import geo, lifecycle, repo

MIGRATION = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "0025_field_operations.py"


def _migration():
    spec = importlib.util.spec_from_file_location("m0025", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ------------------------------------------------------------ lifecycle
def test_python_and_database_transition_tables_agree():
    m = _migration()
    assert m.STATUSES == lifecycle.STATUSES
    assert {k: tuple(v) for k, v in m.TRANSITIONS.items()} == lifecycle.TRANSITIONS


@pytest.mark.parametrize("old,new,ok", [
    ("pending_approval", "assigned", True),
    ("assigned", "accepted", True),
    ("accepted", "in_progress", True),
    ("in_progress", "submitted", True),
    ("submitted", "under_review", True),
    ("under_review", "verified", True),
    ("under_review", "in_progress", True),    # returned for more evidence
    ("assigned", "assigned", True),           # reassignment
    ("assigned", "submitted", False),         # cannot skip the field work
    ("verified", "assigned", False),          # terminal
    ("rejected", "pending_approval", False),
    ("cancelled", "assigned", False),
    ("created", "verified", False),
])
def test_transitions(old, new, ok):
    assert lifecycle.can_transition(old, new) is ok


def test_terminal_and_officer_actions():
    assert lifecycle.TERMINAL == {"verified", "rejected", "cancelled"}
    for frm, to in lifecycle.OFFICER_ACTIONS.values():
        assert lifecycle.can_transition(frm, to)
    for target in lifecycle.REVIEW_ACTIONS.values():
        assert lifecycle.can_transition("under_review", target)
    with pytest.raises(lifecycle.TransitionError):
        lifecycle.require_transition("verified", "cancelled")


# ------------------------------------------------------------ geometry
def test_area_of_a_known_square():
    # 0.01° x 0.01° at the equator is ~1.1132 km x 1.1132 km = ~123.9 ha.
    poly = geo.normalise_polygon({"type": "Polygon", "coordinates": [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]]]})
    assert poly["type"] == "MultiPolygon"
    assert poly["coordinates"][0][0][0] == poly["coordinates"][0][0][-1]  # ring closed
    assert geo.area_ha(poly) == pytest.approx(123.9, rel=0.01)


def test_area_subtracts_holes():
    outer = [[0, 0], [0.02, 0], [0.02, 0.02], [0, 0.02], [0, 0]]
    hole = [[0.005, 0.005], [0.015, 0.005], [0.015, 0.015], [0.005, 0.015], [0.005, 0.005]]
    full = geo.area_ha(geo.normalise_polygon({"type": "Polygon", "coordinates": [outer]}))
    holed = geo.area_ha(geo.normalise_polygon({"type": "Polygon", "coordinates": [outer, hole]}))
    assert holed == pytest.approx(full * 0.75, rel=0.01)


@pytest.mark.parametrize("bad", [
    None, {"type": "Point", "coordinates": [1, 2]},
    {"type": "Polygon", "coordinates": [[[0, 0], [1, 1]]]},
    {"type": "Polygon", "coordinates": [[[0, 0], [0, 0], [0, 0], [0, 0]]]},
    {"type": "Polygon", "coordinates": [[[0, 0], [200, 0], [1, 1]]]},
    {"type": "Polygon", "coordinates": [[["a", 0], [1, 0], [1, 1]]]},
])
def test_bad_polygons_refused(bad):
    with pytest.raises(geo.GeometryError):
        geo.normalise_polygon(bad)


def test_vertex_cap_and_area_limits():
    ring = [[74 + i * 1e-5, 31 + (i % 2) * 1e-5] for i in range(geo.MAX_VERTICES + 5)]
    with pytest.raises(geo.GeometryError, match="corners"):
        geo.normalise_polygon({"type": "Polygon", "coordinates": [ring]})
    huge = geo.normalise_polygon({"type": "Polygon", "coordinates": [[[70, 30], [71, 30], [71, 31], [70, 31]]]})
    with pytest.raises(geo.GeometryError, match="limited"):
        geo.check_manual_area(huge)


def test_haversine_lahore_karachi():
    # Great-circle distance Lahore-Karachi is ~1,030 km.
    assert geo.haversine_m(31.5497, 74.3436, 24.8607, 67.0104) / 1000 == pytest.approx(1030, rel=0.02)


@pytest.mark.parametrize("acc,quality", [(None, "unknown"), (5, "good"), (20, "good"), (35, "fair"), (51, "poor")])
def test_gps_quality(acc, quality):
    assert geo.gps_quality(acc) == quality


# ------------------------------------------------------------ request models
def test_gps_position_needs_accuracy_and_is_not_adjusted():
    with pytest.raises(ValidationError):
        api.LocationIn(latitude=31.5, longitude=74.3, position_source="gps")
    with pytest.raises(ValidationError):
        api.LocationIn(latitude=31.5, longitude=74.3, position_source="gps", gps_accuracy_m=5, position_adjusted=True)
    ok = api.LocationIn(latitude=31.5, longitude=74.3, position_source="map_pin", position_adjusted=True)
    assert ok.position_adjusted


def test_create_needs_a_place_and_duplicates_need_remarks():
    with pytest.raises(ValidationError):
        api.CreateInspectionIn(hazard="flood", title="no place")
    with pytest.raises(ValidationError):
        api.CreateInspectionIn(hazard="flood", title="dup", allow_duplicate=True,
                               location={"latitude": 31.5, "longitude": 74.3})
    with pytest.raises(ValidationError):
        api.CreateInspectionIn(hazard="flood", title="past", due_at="2020-01-01T00:00:00Z",
                               location={"latitude": 31.5, "longitude": 74.3})


def test_review_reject_and_return_need_remarks():
    with pytest.raises(ValidationError):
        api.ReviewIn(action="reject")
    with pytest.raises(ValidationError):
        api.ReviewIn(action="return", remarks=" ")
    assert api.ReviewIn(action="verify").action == "verify"


def test_report_needs_a_real_position_and_a_plausible_time():
    base = {"observed_condition": "normal", "verification_result": "not_confirmed",
            "location": {"latitude": 31.5, "longitude": 74.3, "position_source": "map_pin"}}
    with pytest.raises(ValidationError):
        api.ReportIn(observed_at="2999-01-01T00:00:00Z", **base)
    with pytest.raises(ValidationError):
        api.ReportIn(observed_at="2026-12-01T10:00:00Z",
                     **{**base, "location": {"latitude": 31.5, "longitude": 74.3, "position_source": "locality"}})


# ------------------------------------------------------------ errors and confinement
def test_db_rule_message_is_extracted_only_for_p0001():
    class Orig(Exception):
        sqlstate = "P0001"

    exc = SimpleNamespace(orig=Orig("<class 'asyncpg.exceptions.RaiseError'>: the location is outside district 1"))
    assert repo.db_rule_message(exc) == "the location is outside district 1"

    class Other(Exception):
        sqlstate = "42P01"

    assert repo.db_rule_message(SimpleNamespace(orig=Other("x"))) is None


@pytest.mark.parametrize("path,allowed", [
    ("/api/v1/officer/ops/inspections", True),
    ("/api/v1/officer/ops/discoveries", True),
    ("/api/v1/field-ops/summary", False),
    ("/api/v1/field-ops/inspections", False),
])
def test_officer_token_confinement_covers_field_ops(path, allowed):
    assert deps.field_officer_may_call(path) is allowed


def test_routes_are_registered_with_role_guards():
    paths = {getattr(r, "path", "") for r in app.routes}
    for p in ("/api/v1/field-ops/inspections", "/api/v1/field-ops/detections/scan", "/api/v1/field-ops/summary",
              "/api/v1/officer/ops/discoveries", "/api/v1/officer/ops/inspections/{inspection_id}/reports",
              "/api/v1/officer/ops/inspections/{inspection_id}/accept"):
        assert p in paths
    # Every admin route depends on require_admin; every officer route on require_field_officer.
    for route in app.routes:
        path = getattr(route, "path", "")
        if not (path.startswith("/api/v1/field-ops") or path.startswith("/api/v1/officer/ops")):
            continue
        calls = {getattr(d.call, "__qualname__", "") for d in route.dependant.dependencies}
        names = " ".join(calls)
        assert "require_roles" in names, f"{path} has no role guard"


def test_migration_splitter_respects_dollar_quotes_literals_and_comments():
    m = _migration()
    sql = """
    -- a comment; with a semicolon and an apostrophe's
    CREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;
    INSERT INTO t VALUES ('a; b', 'it''s');
    SELECT 2
    """
    parts = m._split(sql)
    assert len(parts) == 3
    assert parts[0].startswith("CREATE FUNCTION") and "SELECT 1;" in parts[0]
    assert "'a; b'" in parts[1]
