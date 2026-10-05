"""Module 3 — the SRTM terrain filter on the SAR open-water mask.

Radar shadow behind a ridge and smooth dry rock are both dark in VV, and
neither holds standing water. The mask must therefore combine the -15 dB
backscatter cut with a flat-ground requirement, and it must still work
unchanged for any mask that does not ask for one.
"""
from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from app.ingestion.extractor import Extractor
from app.ingestion.registry import DATASETS, DerivedSpec, Reducer, ValueRange
from conftest import make_roi


def _extractor() -> tuple[Extractor, MagicMock]:
    client = MagicMock()
    return Extractor(client, make_roi(1)), client


def _water_spec() -> DerivedSpec:
    (spec,) = [d for d in DATASETS["sentinel1"].derived if d.metric == "water_fraction"]
    return spec


# --- the registry is the source of both thresholds --------------------------


def test_the_registry_keeps_the_specified_minus_15_db_cut():
    assert _water_spec().threshold == -15.0


def test_the_registry_asks_for_a_flat_ground_filter():
    # Floodplains in the Indus basin are far flatter than this; the value
    # excludes hill slopes and the shadow behind them.
    assert _water_spec().max_slope_degrees == 5.0


# --- the mask ----------------------------------------------------------------


def test_the_mask_thresholds_backscatter_at_the_registry_cut():
    ex, _ = _extractor()
    masked = MagicMock()
    ex._water_mask_band(masked, _water_spec())
    masked.select.assert_called_once_with("VV")
    masked.select.return_value.lt.assert_called_once_with(-15.0)


def test_the_mask_requires_flat_ground_when_a_slope_limit_is_set():
    ex, client = _extractor()
    masked = MagicMock()

    ex._water_mask_band(masked, _water_spec())

    # Slope comes from SRTM, as the brief specifies.
    client.ee.Image.assert_called_with(Extractor.SRTM_ASSET)
    client.ee.Terrain.slope.assert_called_once()
    client.ee.Terrain.slope.return_value.lt.assert_called_once_with(5.0)
    # and is combined with the backscatter cut rather than replacing it.
    water = masked.select.return_value.lt.return_value
    water.And.assert_called_once_with(client.ee.Terrain.slope.return_value.lt.return_value)


def test_a_mask_without_a_slope_limit_is_left_alone():
    ex, client = _extractor()
    masked = MagicMock()
    spec = DerivedSpec(
        "water_fraction", "fraction", "water_mask", ("VV",), Reducer.MEAN,
        ValueRange(0.0, 1.0), threshold=-15.0,
    )

    ex._water_mask_band(masked, spec)

    client.ee.Terrain.slope.assert_not_called()
    masked.select.return_value.lt.return_value.And.assert_not_called()


def test_the_result_is_a_float_so_the_mean_is_a_fraction():
    # An ee.Image of booleans reduces to a mask rather than a mean on some
    # code paths, which would give 0/1 instead of the fraction of the district.
    ex, _ = _extractor()
    masked = MagicMock()
    ex._water_mask_band(masked, _water_spec())
    water = masked.select.return_value.lt.return_value
    water.And.return_value.rename.return_value.toFloat.assert_called_once()


def test_a_water_mask_without_a_threshold_is_rejected():
    ex, _ = _extractor()
    spec = DerivedSpec(
        "water_fraction", "fraction", "water_mask", ("VV",), Reducer.MEAN,
        ValueRange(0.0, 1.0),
    )
    with pytest.raises(ValueError, match="requires a threshold"):
        ex._water_mask_band(MagicMock(), spec)
