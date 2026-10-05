"""Islamabad and North-West Frontier are not monitored regions (2026-10-05)."""
from app.ingestion.config import IngestionSettings
from app.services.region_geometry import drop_excluded_provinces


def _f(province: str, rid: str) -> dict:
    return {"type": "Feature", "properties": {"province": province, "region_id": rid}, "geometry": None}


def test_default_excludes_islamabad_and_north_west_frontier():
    assert IngestionSettings().roi_excluded_provinces == ["Islamabad", "North-West Frontier"]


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
