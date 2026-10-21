# packages/ml-pipeline/tests/test_after_fix.py
"""Tests for the overfitting/leakage round: LOYO climatology, param sets,
regularised builders, seeds, ensembles, diagnosis gaps and the leakage audit."""
from __future__ import annotations

import json
from datetime import date

import numpy as np
import pandas as pd
import pytest

from preprocess import horizon


def _synthetic(years=(2016, 2017, 2018, 2019), regions=("A", "B")):
    rows = []
    rng = np.random.default_rng(0)
    for r in regions:
        dates = pd.date_range(f"{years[0]}-01-01", f"{years[-1]}-12-31", freq="D")
        rows.append(pd.DataFrame({
            "region_id": r,
            "observation_date": dates,
            "drought_score": 60 + 10 * np.sin(dates.dayofyear / 58) + rng.normal(0, 3, len(dates)),
            "rainfall_mm": rng.gamma(0.5, 4, len(dates)),
        }))
    df = pd.concat(rows, ignore_index=True)
    df["day_of_year"] = df["observation_date"].dt.dayofyear
    return df


@pytest.mark.parametrize("loyo", [True, False])
def test_loyo_climatology_ignores_own_year(loyo):
    fit_end = date(2018, 12, 31)
    base = horizon.add_seasonal_expectation(_synthetic(), 14, fit_end, leave_one_year_out=loyo)
    shifted = _synthetic()
    in_2017 = shifted["observation_date"].dt.year == 2017
    shifted.loc[in_2017, "drought_score"] += 25.0
    shifted.loc[in_2017, "rainfall_mm"] *= 4.0
    pert = horizon.add_seasonal_expectation(shifted, 14, fit_end, leave_one_year_out=loyo)
    cols = ["score_clim_now", "score_clim_ahead", "rain_clim_next"]
    same = np.allclose(base.loc[in_2017, cols], pert.loc[in_2017, cols], equal_nan=True)
    assert same is loyo  # LOYO: own year never feeds its features; without it, it does
    # Rows after the fit period always use the full training climatology.
    late = base["observation_date"].dt.year == 2019
    assert not np.allclose(base.loc[late, cols], pert.loc[late, cols])


def test_params_resolve_falls_back_to_default(tmp_path, monkeypatch):
    from training import params

    monkeypatch.setattr(params, "REPORT_DIR", tmp_path)
    name, p = params.resolve("xgboost", "auto")
    assert name == "default" and p["learning_rate"] == 0.03
    (tmp_path / "best_params_xgboost.json").write_text(json.dumps({"params": {"max_depth": 4}}))
    name, p = params.resolve("xgboost", "auto")
    assert name == "tuned" and p == {"max_depth": 4}
    assert params.resolve("lstm", "baseline")[1]["units"] == [128, 64]
    with pytest.raises(FileNotFoundError):
        params.resolve("gru", "tuned")


def test_regularised_recurrent_builder():
    pytest.importorskip("keras")
    from models.recurrent import build_recurrent

    m = build_recurrent("lstm", 30, 8, units=[32, 16], dropout=0.4, recurrent_dropout=0.1,
                        l2=1e-4, batch_norm=True)
    names = [layer.__class__.__name__ for layer in m.layers]
    assert names.count("LSTM") == 2 and "BatchNormalization" in names
    assert m.layers[0].recurrent_dropout == 0.1
    assert m.output_shape == (None, 5)
    assert len(m.losses) > 0  # L2 penalties registered


def test_seed_summary_and_pick_best():
    from training.seeds import pick_best, summarize

    def run(v):
        m = {"f1_macro": v, "f1_weighted": v, "accuracy": v, "log_loss": 1 - v}
        return {"training": m, "validation": m, "test_uncalibrated": m, "test": m}

    runs = {1: run(0.4), 2: run(0.5), 3: run(0.45)}
    assert pick_best(runs) == 2
    s = summarize(runs)
    assert s["validation_f1_macro"]["mean"] == pytest.approx(0.45)
    assert s["validation_f1_macro"]["std"] == pytest.approx(np.std([0.4, 0.5, 0.45]))


def test_hard_vote_and_weight_grid():
    from training.final_report import _hard_vote, _weight_grid

    a = np.array([[0.9, 0.1, 0, 0, 0], [0.2, 0.8, 0, 0, 0]])
    b = np.array([[0.6, 0.4, 0, 0, 0], [0.1, 0.0, 0.9, 0, 0]])
    c = np.array([[0.0, 1.0, 0, 0, 0], [0.0, 0.3, 0.7, 0, 0]])
    assert _hard_vote([a, b, c]).tolist() == [0, 2]
    grid = _weight_grid(3)
    assert all(abs(sum(w) - 1) < 1e-9 for w in grid) and len(grid) == 66


def test_ensemble_strategies_are_scored_out_of_fold():
    from training.final_report import evaluate_strategies

    rng = np.random.default_rng(1)
    n = 2000
    y = rng.choice(4, n, p=[0.05, 0.4, 0.5, 0.05])
    groups = rng.choice([f"r{i}" for i in range(20)], n)

    def member(noise):
        p = rng.dirichlet(np.ones(5), n) * noise
        p[np.arange(n), y] += 1
        return p / p.sum(1, keepdims=True)

    val = [member(2.0), member(3.0), member(4.0)]
    test = [member(2.0), member(3.0), member(4.0)]
    rows = evaluate_strategies(["xgboost", "lstm", "gru"], val, test, y, y, groups)
    names = {r["strategy"] for r in rows}
    assert {"stacking (logistic regression meta-learner)", "hard voting (majority)",
            "XGBoost 0.7 + LSTM 0.3"} <= names
    for r in rows:
        assert 0 <= r["val_oof_f1_macro"] <= 1 and r["_val_proba"].shape == (n, 5)


def test_gap_row_flags_overfitting():
    from training.diagnose import gap_row

    def m(v):
        return {"f1_macro": v, "f1_weighted": v, "accuracy": v, "log_loss": 1.0}

    over = gap_row("X", "baseline", {"training": m(0.9), "validation": m(0.6), "test_uncalibrated": m(0.6)})
    fine = gap_row("X", "final", {"training": m(0.55), "validation": m(0.5), "test_uncalibrated": m(0.5)})
    assert over["overfitting"] and not fine["overfitting"]
    assert over["gap_test_f1_macro"] == pytest.approx(0.3)


def test_leakage_audit_code_and_target_checks():
    from training.leakage_audit import check_code, check_target_alignment

    assert check_code()["passed"]
    dates = pd.date_range("2020-01-01", periods=40, freq="D")
    cls = (np.arange(40) // 10) % 4
    frame = pd.DataFrame({"region_id": "A", "observation_date": dates, "drought_class": cls})
    frame["target_drought_class"] = pd.Series(cls).shift(-14)
    frame = frame.dropna()
    assert check_target_alignment({"training": frame}, 14)["passed"]
    broken = frame.copy()
    broken["target_drought_class"] = broken["drought_class"]
    assert not check_target_alignment({"training": broken}, 14)["passed"]


def test_softmax_stacker_learns_and_balances():
    from models.ensemble import SoftmaxStacker

    rng = np.random.default_rng(2)
    y = rng.choice(3, 3000, p=[0.1, 0.6, 0.3])
    X = np.eye(3)[y] * 2.0 + rng.normal(0, 0.7, (3000, 3))
    m = SoftmaxStacker().fit(X, y)
    p = m.predict_proba(X)
    assert p.shape == (3000, 3) and np.allclose(p.sum(1), 1)
    assert (p.argmax(1) == y).mean() > 0.85
    assert (p.argmax(1)[y == 0] == 0).mean() > 0.7  # rare class still recalled
