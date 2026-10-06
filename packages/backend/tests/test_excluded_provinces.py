"""Province exclusion: off by default (all 119 districts), still configurable."""
from app.ingestion.config import IngestionSettings
from app.services.region_geometry import build_cache_key, drop_excluded_provinces


def _f(province: str, rid: str) -> dict:
    return {"type": "Feature", "properties": {"province": province, "region_id": rid}, "geometry": None}


def test_default_excludes_nothing():
    assert IngestionSettings(GEE_ROI_EXCLUDED_PROVINCES="").roi_excluded_provinces == []
    assert IngestionSettings.model_fields["GEE_ROI_EXCLUDED_PROVINCES"].default == ""


def test_exclusions_change_the_stored_boundary_key():
    full = build_cache_key(IngestionSettings(GEE_ROI_EXCLUDED_PROVINCES=""), 1000)
    cut = build_cache_key(IngestionSettings(GEE_ROI_EXCLUDED_PROVINCES="Islamabad"), 1000)
    assert full != cut
    assert full.endswith("|1000")  # unchanged key for the full region set


def test_cached_boundaries_lose_excluded_provinces_without_mutating_the_cache():
    cached = {"type": "FeatureCollection", "count": 3, "features": [
        _f("Sindh", "1"), _f("Islamabad", "2"), _f("North-West Frontier", "3")]}
    out = drop_excluded_provinces(cached, ["Islamabad", "North-West Frontier"])
    assert [f["properties"]["region_id"] for f in out["features"]] == ["1"]
    assert out["count"] == 1
    assert len(cached["features"]) == 3


def test_no_exclusions_returns_the_payload_unchanged():
    cached = {"features": [_f("Sindh", "1")]}
    assert drop_excluded_provinces(cached, []) is cached
