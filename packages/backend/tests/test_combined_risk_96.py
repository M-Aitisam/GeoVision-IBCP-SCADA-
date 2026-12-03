# packages/backend/tests/test_combined_risk_96.py
"""Module 9.6: the combined risk score uses the flood and damage stages' results.

Before this, the hazards stage passed `HAZARD_FLOOD: None` unconditionally,
so the fused index never contained flood even on days a flood was detected,
and building damage was never offered to it. These tests pin that stored
flood/damage scores reach the fusion, that an unassessed hazard is reported
as missing (not as zero risk), and that the coverage is recorded.
"""
from __future__ import annotations

import asyncio
from datetime import date
from types import SimpleNamespace

import pytest

from app.intelligence import analytics_service
from app.intelligence import hazards as hz

REF = date(2026, 8, 30)


def _result(hazard, score, level="HIGH", confidence=0.8):
    return hz.HazardResult(hazard=hazard, score=score, level=level, confidence=confidence)


def _three():
    return {
        hz.HAZARD_DROUGHT: hz.drought(rainfall_z=-2.5, ndvi_z=-2.0, lst_z=1.5, baseline_years=10),
        hz.HAZARD_CROP: hz.crop_health(ndvi=0.15, ndvi_z=-2.0, rainfall_z=-2.5, baseline_years=10),
        hz.HAZARD_HEAT: hz.heat_stress(lst_day_z=1.5, lst_night_z=1.2, baseline_years=10),
    }


# --- pure helpers -----------------------------------------------------------


def test_damage_weights_only_when_damage_was_scored():
    assert hz.fusion_weights({**_three(), hz.HAZARD_DAMAGE: None}) is hz.MULTI_HAZARD_WEIGHTS
    unscored = _result(hz.HAZARD_DAMAGE, None, level="INSUFFICIENT_DATA")
    assert hz.fusion_weights({**_three(), hz.HAZARD_DAMAGE: unscored}) is hz.MULTI_HAZARD_WEIGHTS
    scored = _result(hz.HAZARD_DAMAGE, 40.0)
    assert hz.fusion_weights({**_three(), hz.HAZARD_DAMAGE: scored}) is hz.MULTI_HAZARD_WEIGHTS_WITH_DAMAGE


def test_coverage_names_missing_hazards():
    comps = {**_three(), hz.HAZARD_FLOOD: None}
    cov = hz.fusion_coverage(comps, hz.MULTI_HAZARD_WEIGHTS)
    assert cov["missing"] == [hz.HAZARD_FLOOD]
    assert cov["complete"] is False
    assert cov["weight_coverage"] == pytest.approx(0.70)

    comps[hz.HAZARD_FLOOD] = _result(hz.HAZARD_FLOOD, 60.0)
    cov = hz.fusion_coverage(comps, hz.MULTI_HAZARD_WEIGHTS)
    assert cov == {"assessed": list(hz.MULTI_HAZARD_WEIGHTS), "missing": [], "complete": True,
                   "weight_coverage": 1.0}


def test_flood_changes_the_fused_score():
    without = hz.multi_hazard({**_three(), hz.HAZARD_FLOOD: None})
    severe_flood = hz.multi_hazard({**_three(), hz.HAZARD_FLOOD: _result(hz.HAZARD_FLOOD, 95.0)})
    assert severe_flood.score > without.score
    assert "Flood" in [c.label for c in severe_flood.contributors]


# --- the hazards stage ------------------------------------------------------


def _feature(metric, z, value=None):
    return SimpleNamespace(metric=metric, region_id="40308", z_score=z, current_value=value,
                           baseline_years=10, quality_score=90.0)


class _Session:
    """Returns stored derived features for the first query and nothing after."""

    def __init__(self, features):
        self._features = features
        self._served = False

    async def execute(self, _stmt):
        rows = [] if self._served else self._features
        self._served = True
        return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: rows))


def _run_stage(monkeypatch, event_hazards):
    written = {}

    async def fake_previous(db, reference_date):
        return {}

    async def fake_events(db, reference_date):
        return event_hazards

    async def fake_upsert(db, model, rows, constraint):
        written["rows"] = rows

    monkeypatch.setattr(analytics_service, "_previous_levels", fake_previous)
    monkeypatch.setattr(analytics_service, "_stored_event_hazards", fake_events)
    monkeypatch.setattr(analytics_service, "_upsert", fake_upsert)
    features = [
        _feature("rainfall_mm", -2.5), _feature("ndvi", -2.0, 0.15),
        _feature("lst_day_c", 1.5, 44.0), _feature("lst_night_c", 1.2, 30.0),
    ]
    asyncio.run(analytics_service.compute_hazards(_Session(features), reference_date=REF))
    (fused,) = [r for r in written["rows"] if r["hazard"] == hz.HAZARD_MULTI]
    return fused, written["rows"]


def test_stage_fuses_the_stored_flood_score(monkeypatch):
    flood = _result(hz.HAZARD_FLOOD, 90.0, level="MAJOR", confidence=0.4)
    fused, rows = _run_stage(monkeypatch, {("40308", hz.HAZARD_FLOOD): flood})
    labels = [c["label"] for c in fused["contributors"]["items"]]
    assert "Flood" in labels
    cov = fused["contributors"]["coverage"]
    assert cov["complete"] is True and cov["missing"] == []
    # The stage never rewrites the flood stage's own row.
    assert {r["hazard"] for r in rows} == {hz.HAZARD_DROUGHT, hz.HAZARD_CROP, hz.HAZARD_HEAT, hz.HAZARD_MULTI}


def test_stage_reports_unassessed_flood_as_missing_not_zero(monkeypatch):
    fused, rows = _run_stage(monkeypatch, {})
    cov = fused["contributors"]["coverage"]
    assert cov["missing"] == [hz.HAZARD_FLOOD] and cov["complete"] is False
    assert "Not assessed this cycle: flood." in fused["reason"]
    # Renormalised over the three scored hazards, not averaged with a zero flood.
    w = hz.MULTI_HAZARD_WEIGHTS
    scores = {r["hazard"]: r["score"] for r in rows if r["hazard"] != hz.HAZARD_MULTI}
    expected = sum(scores[h] * w[h] for h in scores) / sum(w[h] for h in scores)
    assert fused["score"] == pytest.approx(expected, abs=0.1)


def test_stage_switches_to_damage_weights_when_damage_was_assessed(monkeypatch):
    events = {
        ("40308", hz.HAZARD_FLOOD): _result(hz.HAZARD_FLOOD, 70.0),
        ("40308", hz.HAZARD_DAMAGE): _result(hz.HAZARD_DAMAGE, 50.0),
    }
    fused, _ = _run_stage(monkeypatch, events)
    weights = {c["component"]: c["weight"] for c in fused["contributors"]["items"]}
    assert weights[hz.HAZARD_DAMAGE] == hz.MULTI_HAZARD_WEIGHTS_WITH_DAMAGE[hz.HAZARD_DAMAGE]
    assert fused["contributors"]["coverage"]["complete"] is True
