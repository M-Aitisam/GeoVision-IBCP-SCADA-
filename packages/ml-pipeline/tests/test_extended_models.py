# packages/ml-pipeline/tests/test_extended_models.py
"""Tests for the extended model set (CatBoost, LightGBM, RF, ExtraTrees, TabNet, CNN, TCN)."""
from __future__ import annotations

import math

import numpy as np
import pytest


def test_forest_params_match_random_forest_settings():
    pytest.importorskip("lightgbm")
    from models.lightgbm_model import build_extratrees, build_random_forest

    rf = build_random_forest(0, 47).get_params()
    assert rf["boosting_type"] == "rf" and rf["n_estimators"] == 500 and rf["max_depth"] == 10
    assert rf["min_child_samples"] == 10 and 0 < rf["subsample"] < 1 and rf["subsample_freq"] == 1
    assert rf["colsample_bytree"] == pytest.approx(round(math.sqrt(47)) / 47)  # max_features="sqrt"
    et = build_extratrees(0, 47).get_params()
    assert et["extra_trees"] is True and et["boosting_type"] == "rf"


def test_forest_trains_and_predicts_probabilities():
    pytest.importorskip("lightgbm")
    from models.lightgbm_model import build_random_forest

    rng = np.random.default_rng(0)
    X = rng.normal(size=(600, 6)).astype("float32")
    y = (X[:, 0] > 0).astype(int) + (X[:, 1] > 1).astype(int)
    m = build_random_forest(0, 6, n_estimators=20).fit(X, y)
    p = m.predict_proba(X)
    assert p.shape == (600, 3) and np.allclose(p.sum(1), 1) and (p.argmax(1) == y).mean() > 0.8


def test_catboost_params():
    pytest.importorskip("catboost")
    from models.catboost_model import PARAMS, build_catboost

    assert PARAMS["eval_metric"] == "TotalF1:average=Macro" and PARAMS["early_stopping_rounds"] == 50
    assert build_catboost(1).get_params()["depth"] == 6


@pytest.mark.parametrize("module,fn", [("models.cnn1d_model", "build_cnn1d"), ("models.tcn_model", "build_tcn")])
def test_sequence_models_shapes(module, fn):
    pytest.importorskip("keras")
    if module.endswith("tcn_model"):
        pytest.importorskip("tcn")
    import importlib

    build = getattr(importlib.import_module(module), fn)
    m = build(timesteps=30, n_features=7, loss="sparse_categorical_crossentropy", units=[1], batch_norm=True)
    assert m.output_shape == (None, 5)
    out = m.predict(np.zeros((2, 30, 7), dtype="float32"), verbose=0)
    assert np.allclose(out.sum(1), 1, atol=1e-5)


def test_tabnet_imputer_uses_training_medians():
    from models.tabnet_model import fit_imputer, impute

    train = np.array([[1.0, np.nan], [3.0, np.nan], [np.nan, np.nan]], dtype="float32")
    med = fit_imputer(train)
    assert med.tolist() == [2.0, 0.0]  # all-NaN column falls back to 0
    out = impute(np.array([[np.nan, np.nan], [5.0, 1.0]], dtype="float32"), med)
    assert out.tolist() == [[2.0, 0.0], [5.0, 1.0]]


def test_extended_overfitting_flag_and_recommendation():
    from training.compare_extended import recommend, row

    def m(tr, va, te):
        mk = lambda v: {"f1_macro": v, "f1_weighted": v + 0.2, "accuracy": v, "roc_auc_macro": 0.8}  # noqa: E731
        return {"training": mk(tr), "validation": mk(va), "test_uncalibrated": mk(te),
                "test": {"inference_ms_per_1k": 1.0}, "label": "", "family": ""}

    over = row("catboost", {**m(0.8, 0.45, 0.42), "label": "CatBoost"})
    clean = row("random_forest", {**m(0.47, 0.42, 0.41), "label": "Random Forest"})
    dl = row("cnn1d", {**m(0.44, 0.40, 0.40), "label": "1D CNN"})
    assert over["overfitting"] and not clean["overfitting"] and not dl["overfitting"]
    prow = {"test_weighted": 0.5, "test_macro": 0.5}
    text = "\n".join(recommend([over, clean, dl], prow))
    assert "**Random Forest**" in text and "**1D CNN**" in text


def test_extended_harness_writes_only_to_extended_folder():
    from training import evaluate
    from training.extended_common import EXT_DIR

    assert evaluate.RESULTS_DIR == EXT_DIR and EXT_DIR.name == "after_fix_extended"
