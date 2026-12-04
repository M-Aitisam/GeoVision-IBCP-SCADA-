"""The dashboard's map legends state the backend's own classification bands.

The legend ranges in packages/dashboard/src/lib/severity.ts mirror constants
that live here (drought tiers, single-hazard score bands, risk bands, flood
new-water bands). A legend whose ranges drifted from the engine would label
districts with thresholds that did not decide their colour, so this test reads
the TypeScript source and compares.

Skipped when the dashboard source is not checked out next to the backend.
"""
from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.intelligence import flood, hazards
from app.services.features import drought_service

SEVERITY_TS = Path(__file__).resolve().parents[2] / "dashboard" / "src" / "lib" / "severity.ts"

pytestmark = pytest.mark.skipif(not SEVERITY_TS.exists(), reason="dashboard source not present")


def _block(name: str) -> str:
    text = SEVERITY_TS.read_text(encoding="utf-8")
    match = re.search(rf"export const {name}\b[^=]*=\s*\[(.*?)\n\]", text, re.S)
    assert match, f"{name} not found in severity.ts"
    return match.group(1)


def _level_bands(name: str) -> list[tuple[str, float]]:
    """[(level, min)] from `{ level: 'X', min: N }` entries, in file order."""
    return [
        (level, float(value))
        for level, value in re.findall(r"level:\s*'([A-Z_]+)',\s*min:\s*([0-9.]+)", _block(name))
    ]


def test_single_hazard_score_bands_match_hazards_drought_bands():
    served = sorted(((level, threshold) for threshold, level in hazards.DROUGHT_BANDS), key=lambda b: b[1])
    assert _level_bands("HAZARD_SCORE_BANDS") == served


def test_risk_bands_match_hazards_risk_bands():
    served = sorted(((level, threshold) for threshold, level in hazards.RISK_BANDS), key=lambda b: b[1])
    assert _level_bands("RISK_SCORE_BANDS") == served


def test_flood_bands_match_flood_engine_defaults():
    p = flood.DEFAULT_PARAMETERS
    assert _level_bands("FLOOD_NEW_WATER_BANDS") == [
        (flood.NONE, 0.0),
        (flood.MINOR, p.minor_fraction),
        (flood.MODERATE, p.moderate_fraction),
        (flood.MAJOR, p.major_fraction),
        (flood.SEVERE, p.severe_fraction),
    ]


def test_drought_tier_bands_match_drought_service_floors():
    ts = [
        (tier, int(lo), int(hi))
        for tier, lo, hi in re.findall(
            r"tier:\s*'(\w+)',\s*min:\s*(\d+),\s*max:\s*(\d+)", _block("DROUGHT_TIER_BANDS")
        )
    ]
    floors = list(drought_service._SEVERITY_FLOORS)  # highest first
    expected = [
        (label, floor, 100 if i == 0 else floors[i - 1][0] - 1) for i, (floor, label) in enumerate(floors)
    ]
    assert ts == expected
    # And the engine agrees with the ranges at every boundary.
    for tier, lo, hi in ts:
        assert drought_service.DroughtService.classify_severity(lo) == tier
        assert drought_service.DroughtService.classify_severity(hi) == tier
