# packages/ml-pipeline/tests/test_vci_and_training.py
"""Tests for the VCI drought label, training weights, focal loss and calibration."""
from __future__ import annotations

from dataclasses import replace
from datetime import date

import numpy as np
import pandas as pd
import pytest

from preprocess import target
from preprocess.load import filter_observations
from preprocess.run import parse_args, run_pipeline
from tests.test_preprocess import CONFIG, make_sample


def _frame(ndvi, dates, region="R1"):
    return pd.DataFrame({
        "region_id": region,
        "observation_date": pd.to_datetime(dates),
        "ndvi": ndvi,
    })


def test_vci_is_zero_at_monthly_min_and_hundred_at_max():
    dates = ["2016-05-01", "2017-05-01", "2018-05-01", "2016-06-01", "2017-06-01"]
    df = _frame([0.2, 0.4, 0.3, 0.5, 0.7], dates)
    bounds = target.fit_vci_bounds(df, date(2018, 12, 31))
    vci = target.compute_vci(df, bounds)
    assert vci.tolist() == pytest.approx([0.0, 100.0, 50.0, 0.0, 100.0])


def test_vci_bounds_ignore_post_training_rows_and_clip():
    df = _frame([0.2, 0.4, 0.9, 0.0], ["2016-05-01", "2017-05-01", "2024-05-01", "2025-05-01"])
    bounds = target.fit_vci_bounds(df, date(2022, 12, 31))
    assert bounds.loc[("R1", 5)].tolist() == pytest.approx([0.2, 0.4])
    vci = target.compute_vci(df, bounds)
    assert vci.iloc[2] == 100.0 and vci.iloc[3] == 0.0  # outside training range -> clipped


def test_vci_is_nan_when_training_range_is_degenerate():
    df = _frame([0.30, 0.305, 0.31], ["2016-05-01", "2017-05-01", "2018-05-01"])
    vci = target.compute_vci(df, target.fit_vci_bounds(df, date(2018, 12, 31)))
    assert vci.isna().all()


def test_vci_reaches_extreme_where_backend_scaling_cannot():
    ndvi = pd.Series([0.06])  # driest real district NDVI
    spi = pd.Series([-3.0])
    lst = pd.Series([5.0])
    backend = target.classify(target.drought_score(ndvi, spi, lst))
    vci = target.classify(target.drought_score(ndvi, spi, lst, ndvi_scaled=pd.Series([0.0])))
    assert int(backend.iloc[0]) == 3  # Severe at worst: score floor ~21
    assert int(vci.iloc[0]) == 4      # Extreme


def test_pipeline_flag_switches_label_and_rolls_back():
    observations = filter_observations(make_sample())
    quiet = lambda _msg: None  # noqa: E731
    vci_splits, vci_meta = run_pipeline(observations, replace(CONFIG, use_vci_for_ndvi=True), log=quiet)
    old_splits, old_meta = run_pipeline(observations, replace(CONFIG, use_vci_for_ndvi=False), log=quiet)
    assert vci_meta["ndvi_component"] == "vci" and "vci" in vci_meta["features"]
    assert old_meta["ndvi_component"] == "backend_fixed_scale" and "vci" not in old_meta["features"]
    old = old_splits["training"]
    expected = target.drought_score(old["ndvi"], old["spi_3month"], old["lst_clim_anomaly"])
    np.testing.assert_allclose(old["drought_score"], expected)


def test_vci_cli_flag_defaults_off():
    assert parse_args([]).use_vci_for_ndvi is False
    assert parse_args(["--vci"]).use_vci_for_ndvi is True
    assert parse_args(["--no-vci"]).use_vci_for_ndvi is False


def test_time_decay_weights():
    from training.weights import time_decay

    ref = pd.Timestamp("2022-12-31")
    w = time_decay(pd.to_datetime(["2022-12-31", "2020-12-31", "2016-12-31"]), ref, 2.0)
    assert w == pytest.approx(np.exp([0.0, -2.0 / 2, -6.0 / 2]), rel=1e-3)
    assert time_decay(pd.to_datetime(["2016-01-01"]), ref, None).tolist() == [1.0]


def test_sample_weights_balance_classes_and_have_mean_one():
    from training.weights import sample_weights

    y = np.array([0] * 90 + [1] * 10)
    dates = pd.to_datetime(["2022-01-01"] * 100)
    w, cw = sample_weights(y, dates, class_weight="balanced", tau_years=None,
                           reference=pd.Timestamp("2022-12-31"))
    assert w.mean() == pytest.approx(1.0)
    assert w[y == 0].sum() == pytest.approx(w[y == 1].sum())
    assert cw[1] > cw[0]


def test_focal_loss_reduces_to_crossentropy_at_gamma_zero_and_downweights_easy_rows():
    keras = pytest.importorskip("keras")
    from models.losses import SparseFocalLoss

    y = np.array([0, 1])
    p = np.array([[0.9, 0.05, 0.05, 0.0, 0.0], [0.6, 0.3, 0.1, 0.0, 0.0]], dtype="float32")
    ce = float(keras.losses.SparseCategoricalCrossentropy()(y, p))
    assert float(SparseFocalLoss(gamma=0.0)(y, p)) == pytest.approx(ce, rel=1e-5)
    assert float(SparseFocalLoss(gamma=2.0)(y, p)) < ce


def test_temperature_scaling_keeps_argmax_and_reduces_nll_for_overconfident_model():
    from training.evaluate import apply_temperature, fit_temperature, nll

    rng = np.random.default_rng(1)
    y = rng.integers(0, 5, 3000)
    logits = rng.normal(size=(3000, 5))
    logits[np.arange(3000), y] += 1.0
    proba = np.exp(logits * 4)  # sharpened -> over-confident
    proba /= proba.sum(axis=1, keepdims=True)
    t = fit_temperature(proba, y)
    assert t > 1.5
    scaled = apply_temperature(proba, t)
    assert (scaled.argmax(1) == proba.argmax(1)).all()
    assert nll(y, scaled) < nll(y, proba)


def test_held_out_bias_check_scores_both_district_halves():
    from training.evaluate import held_out_bias_check

    rng = np.random.default_rng(3)
    y = rng.integers(0, 4, 4000)
    proba = rng.dirichlet(np.ones(5), size=4000)
    check = held_out_bias_check(proba, y)
    assert set(check) == {"held_out_gains", "mean_gain", "helps"}
    assert len(check["held_out_gains"]) == 2
