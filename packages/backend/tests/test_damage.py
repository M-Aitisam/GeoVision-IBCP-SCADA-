"""Module 5 — area-level building damage assessment.

The properties that matter: the brief's thresholds are honoured exactly, a
change in either direction counts, a sub-noise change contributes nothing, and
an unassessable district comes back UNKNOWN rather than SAFE.
"""
from __future__ import annotations

import pytest

from app.intelligence import damage


def _assess(**overrides):
    kwargs = dict(
        region_id="23683",
        pre_event_vv_db=-12.0,
        post_event_vv_db=-12.0,
        built_up_fraction=0.05,
        region_area_km2=1000.0,
        pre_event_date="2026-07-30",
        post_event_date="2026-08-16",
        data_quality=80.0,
    )
    kwargs.update(overrides)
    return damage.assess(**kwargs)


# --- the index ---------------------------------------------------------------


def test_no_change_scores_zero_and_is_safe():
    result = _assess()
    assert result.damage_index == 0.0
    assert result.level == damage.SAFE


def test_change_below_the_noise_floor_contributes_nothing():
    # 2.5 dB, under the 3.0 dB significance floor.
    assert damage.index_from_change(2.5) == 0.0
    assert damage.index_from_change(-2.5) == 0.0


def test_the_index_is_linear_between_floor_and_saturation():
    params = damage.DEFAULT_PARAMETERS
    assert damage.index_from_change(params.significant_change_db) == 0.0
    midpoint = (params.significant_change_db + params.saturation_change_db) / 2
    assert damage.index_from_change(midpoint) == pytest.approx(50.0)
    assert damage.index_from_change(params.saturation_change_db) == 100.0


def test_the_index_saturates_rather_than_exceeding_100():
    assert damage.index_from_change(40.0) == 100.0


def test_damage_in_either_direction_counts():
    # Collapse can brighten (diffuse scattering off rubble) or darken (loss of
    # the wall-ground double bounce). Signing the change would cancel them.
    brighter = _assess(pre_event_vv_db=-12.0, post_event_vv_db=-6.0)
    darker = _assess(pre_event_vv_db=-12.0, post_event_vv_db=-18.0)
    assert brighter.damage_index == darker.damage_index
    assert brighter.change_db == 6.0
    assert darker.change_db == -6.0


# --- the brief's classification thresholds -----------------------------------


@pytest.mark.parametrize(
    "index,expected",
    [
        (100.0, damage.DESTROYED),
        (50.1, damage.DESTROYED),
        (50.0, damage.PARTIAL),   # "25-50 partial" includes 50
        (25.0, damage.PARTIAL),   # and includes 25
        (24.9, damage.SAFE),      # "< 25 safe"
        (0.0, damage.SAFE),
    ],
)
def test_classification_boundaries_match_the_brief(index, expected):
    assert damage.classify(index) == expected


def test_thresholds_are_configurable_not_hardcoded():
    strict = damage.DamageParameters(destroyed_index=80.0, partial_index=40.0)
    assert damage.classify(60.0, strict) == damage.PARTIAL
    assert damage.classify(60.0) == damage.DESTROYED


# --- areas -------------------------------------------------------------------


def test_areas_derive_from_the_built_up_fraction():
    result = _assess(
        pre_event_vv_db=-12.0,
        post_event_vv_db=-17.5,   # 5.5 dB -> index 50
        built_up_fraction=0.05,
        region_area_km2=1000.0,
    )
    assert result.built_up_area_km2 == 50.0
    assert result.damage_index == pytest.approx(50.0)
    assert result.damaged_area_km2 == pytest.approx(25.0)


def test_the_built_up_area_lands_in_exactly_one_class():
    result = _assess(pre_event_vv_db=-12.0, post_event_vv_db=-20.0)
    assert result.level == damage.DESTROYED
    assert result.destroyed_area_km2 == result.built_up_area_km2
    assert result.partial_area_km2 == 0.0
    assert result.safe_area_km2 == 0.0


def test_damage_density_is_damaged_area_over_region_area():
    result = _assess(pre_event_vv_db=-12.0, post_event_vv_db=-17.5)
    assert result.damage_density == pytest.approx(25.0 / 1000.0, rel=1e-3)


# --- refusals ----------------------------------------------------------------


@pytest.mark.parametrize(
    "overrides,fragment",
    [
        ({"pre_event_vv_db": None}, "pre-event"),
        ({"post_event_vv_db": None}, "post-event"),
        ({"built_up_fraction": None}, "built-up surface fraction"),
        ({"built_up_fraction": 0.0001}, "below"),
        ({"data_quality": 10.0}, "data quality"),
        ({"pre_scene_count": 0}, "pre-event composite"),
    ],
)
def test_unassessable_is_unknown_never_safe(overrides, fragment):
    result = _assess(**overrides)
    assert result.level == damage.UNKNOWN, "an unassessed district must not read as SAFE"
    assert result.status == "insufficient_data"
    assert fragment in result.reason
    assert result.damage_index is None


# --- what the payload promises ----------------------------------------------


def test_the_payload_never_claims_building_counts_or_population():
    payload = _assess().to_json()
    assert payload["unit_of_assessment"] == "area"
    assert payload["building_counts"] is None
    assert payload["affected_population"] is None
    assert "footprints" in payload["building_counts_unavailable_reason"]
    assert "population" in payload["affected_population_unavailable_reason"].lower()


def test_the_payload_states_its_limitations():
    payload = _assess().to_json()
    joined = " ".join(payload["limitations"]).lower()
    assert "not a per-building" in joined
    assert "coherence" in joined


def test_the_payload_carries_the_parameters_that_produced_it():
    payload = _assess().to_json()
    assert payload["parameters"]["significant_change_db"] == 3.0
    assert payload["parameters"]["classification_thresholds"]["destroyed_above"] == 50.0


# --- summary -----------------------------------------------------------------


def test_summarise_counts_districts_not_buildings():
    results = [
        _assess(region_id="a", post_event_vv_db=-20.0),   # destroyed
        _assess(region_id="b", post_event_vv_db=-17.5),   # partial
        _assess(region_id="c"),                            # safe
        _assess(region_id="d", built_up_fraction=None),    # unknown
    ]
    summary = damage.summarise(results)
    assert summary["districts_assessed"] == 3
    assert summary["districts_unassessed"] == 1
    assert summary["districts_by_level"] == {
        damage.DESTROYED: 1,
        damage.PARTIAL: 1,
        damage.SAFE: 1,
    }
    assert summary["building_counts"] is None
    assert summary["unit_of_assessment"] == "area"
