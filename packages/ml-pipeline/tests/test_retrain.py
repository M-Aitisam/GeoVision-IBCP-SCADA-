# packages/ml-pipeline/tests/test_retrain.py
"""Module 7: one retraining path that never promotes a worse model.

End to end on a small synthetic history: train a candidate, compare it with
the production artifact on a holdout newer than anything either saw, promote
only when it is not worse, keep the previous artifact for rollback.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from preprocess import fit_state
from preprocess.load import filter_observations
from tests.test_preprocess import CONFIG, make_sample
from training import retrain

HORIZON = CONFIG.horizon_days


@pytest.fixture(scope="module")
def history(tmp_path_factory):
    path = tmp_path_factory.mktemp("hist") / "obs.csv.gz"
    make_sample(end="2021-12-31").to_csv(path, index=False)
    return path


@pytest.fixture(autouse=True)
def small_model(monkeypatch):
    from models import catboost_model

    monkeypatch.setitem(catboost_model.PARAMS, "iterations", 40)
    monkeypatch.setitem(retrain.TRAINING, "iterations", 40)  # train_candidate's cap
    monkeypatch.setitem(retrain.SCORE_TRAINING, "iterations", 40)
    monkeypatch.setattr(retrain, "MIN_HOLDOUT_ROWS", 100)


def _production(history: Path, tmp_path: Path, *, sabotage: bool) -> Path:
    """A production artifact trained by the pipeline itself; `sabotage` makes it bad."""
    obs = filter_observations(pd.read_csv(history, dtype={"region_id": str}))
    state = json.loads(json.dumps(fit_state.fit(obs, CONFIG)))
    frame = retrain.labelled_frame(obs, CONFIG)
    parts = retrain.rolling_split(frame, holdout_days=365, val_days=365, horizon_days=HORIZON)
    features = [c for c in retrain.feature_columns(frame)]
    model = retrain.train_candidate(parts, features, seed=1, workdir=tmp_path)
    art = retrain.export_candidate(model, features, {"horizon_days": HORIZON, "fit_state": state}, parts, {})
    if sabotage:
        # Push every prediction to one class: a production model clearly worse than any fit.
        art.pop("decision_rule", None)
        art["class_bias"] = [0.0, 0.0, 0.0, 50.0, 0.0]
    art["card"] = {"metrics": {}}
    path = tmp_path / "drought_catboost_v2.json"
    path.write_text(json.dumps(art))
    return path


def test_rolling_split_embargoes_the_horizon():
    dates = pd.date_range("2020-01-01", "2022-12-31", freq="D")
    frame = pd.DataFrame({"observation_date": dates, "region_id": "1", "target_drought_class": 1})
    parts = retrain.rolling_split(frame, holdout_days=365, val_days=365, horizon_days=7)
    tr_end = parts["training"]["observation_date"].max()
    va_start, va_end = parts["validation"]["observation_date"].agg(["min", "max"])
    ho_start = parts["holdout"]["observation_date"].min()
    # A row's label is `horizon` days after it: no training label lands in
    # validation, and no validation label in the holdout.
    assert tr_end + pd.Timedelta(days=7) < va_start
    assert va_end + pd.Timedelta(days=7) < ho_start
    assert len(parts["holdout"]) == 365


def test_class_weights_lift_rare_classes_by_the_chosen_amount():
    y = np.array([0] + [2] * 9)  # one rare row, nine common
    balanced = retrain.class_weights(y, "balanced")
    sqrt = retrain.class_weights(y, "sqrt")
    # Balanced: each present class carries the same total weight.
    assert balanced[y == 0].sum() == pytest.approx(balanced[y == 2].sum())
    # sqrt still favours the rare class, by less.
    assert sqrt[0] == pytest.approx(np.sqrt(balanced[0])) and 1 < sqrt[0] < balanced[0]
    assert set(retrain.class_weights(y, "none")) == {1.0}
    assert retrain.TRAINING["class_weighting"] in {"balanced", "sqrt", "none"}


def test_decision_never_promotes_a_worse_model():
    r = lambda c, p: {"candidate": {"served": {"f1_macro": c}}, "production": {"served": {"f1_macro": p}},  # noqa: E731
                      "persistence": {"f1_macro": 0.5}}
    assert retrain.decide(r(0.61, 0.60), 0.0)[0]
    assert not retrain.decide(r(0.59, 0.60), 0.0)[0]
    assert not retrain.decide(r(0.605, 0.60), 0.01)[0]
    assert not retrain.decide(r(0.61, 0.60) | {"persistence": {"f1_macro": 0.62}}, 0.0)[0]


def test_decision_never_buys_macro_f1_with_rare_class_false_alarms():
    def block(f1, **pc):
        per = {c: {"precision": 0.5, "recall": 0.5, "f1": 0.5, "support": 100}
               for c in ("Normal", "Watch", "Moderate", "Severe")}
        for c, v in pc.items():
            per[c] = {**per[c], **v}
        return {"f1_macro": f1, "per_class": per}

    def r(cand, prod):
        return {"candidate": {"served": cand}, "production": {"served": prod}, "persistence": {"f1_macro": 0.4}}

    assert retrain.decide(r(block(0.62), block(0.60)), 0.0)[0]
    ok, why = retrain.decide(r(block(0.62, Normal={"precision": 0.02}), block(0.60, Normal={"precision": 0.04})), 0.0)
    assert not ok and "Normal precision" in why
    ok, why = retrain.decide(r(block(0.62, Moderate={"f1": 0.47}), block(0.60)), 0.0)
    assert not ok and "Moderate F1" in why
    assert retrain.decide(r(block(0.62, Moderate={"f1": 0.49}), block(0.60)), 0.0)[0]  # within 0.02
    # A class absent from the holdout has no precision to compare.
    assert retrain.decide(r(block(0.62, Normal={"precision": 0.0, "support": 0}), block(0.60)), 0.0)[0]


def test_better_candidate_is_promoted_and_previous_kept(history, tmp_path, capsys, monkeypatch):
    # The promotion mechanics. A 40-tree model on the synthetic sample does not
    # beat persistence, so that one gate check (tested above) is set aside here.
    monkeypatch.setitem(retrain.GATE, "must_beat_persistence", False)
    prod = _production(history, tmp_path, sabotage=True)
    before = json.loads(prod.read_text())
    code = retrain.main(["--source", "csv", "--input", str(history), "--artifact", str(prod),
                         "--promote", "--report", str(tmp_path / "out" / "report.json")])
    assert code == retrain.EXIT_OK
    out = capsys.readouterr().out
    assert "APPROVED" in out and "promoted" in out
    after = json.loads(prod.read_text())
    assert after["model_version"] != before["model_version"]
    if retrain.MODEL_KIND == "score_regression":
        assert after["format"] == retrain.SCORE_REGRESSION_FORMAT
        assert not set(after["features"]) & set(retrain.SENTINEL_FEATURES)
        assert after["card"]["retrain"]["candidate_validation_rows"]["name"] == "early_stopping_window"
    # Same fitted statistics, so the daily job can serve it straight away.
    assert after["fit_state"]["checksum"] == before["fit_state"]["checksum"]
    assert after["card"]["metrics"]["test_served"]["f1_macro"] > 0
    previous = json.loads(prod.with_name("drought_catboost_v2.previous.json").read_text())
    assert previous["model_version"] == before["model_version"]
    report = json.loads((tmp_path / "out" / "report.json").read_text())
    assert report["decision"]["promoted"] is True
    assert report["retrain"]["windows"]["holdout"]["end"] <= "2021-12-31"


def test_candidate_not_better_leaves_production_untouched(history, tmp_path, capsys):
    prod = _production(history, tmp_path, sabotage=False)
    before = prod.read_bytes()
    code = retrain.main(["--source", "csv", "--input", str(history), "--artifact", str(prod),
                         "--promote", "--min-gain", "0.5", "--report", str(tmp_path / "r.json")])
    assert code == retrain.EXIT_OK  # keeping production is a correct outcome, not a failure
    assert "NOT APPROVED" in capsys.readouterr().out
    assert prod.read_bytes() == before
    assert not prod.with_name("drought_catboost_v2.previous.json").exists()


def test_missing_history_fails_loudly(tmp_path, capsys):
    prod = tmp_path / "a.json"
    prod.write_text(json.dumps({"model_version": "m", "fit_state": None}))
    assert retrain.main(["--input", str(tmp_path / "nope.csv.gz"), "--artifact", str(prod)]) == retrain.EXIT_FAILED
    assert '"status": "failed"' in capsys.readouterr().out


def test_served_blend_matches_the_backend_runtime():
    from serving.export_model import load_runtime_class

    art = {"format": "catboost-oblivious-v1", "model_version": "m", "features": ["x", "drought_class"],
           "classes": [0, 1, 2, 3], "scale": 1.0, "bias": [0.0] * 4,
           "trees": [{"f": [0], "b": [0.5], "v": [0.1, 0.2, 0.3, 0.4, 0.9, 0.1, 0.0, -0.2]}],
           "decision_rule": dict(retrain.DECISION_RULE)}
    rt = load_runtime_class()(art)
    X = np.array([[0.0, 2.0], [1.0, np.nan], [1.0, 0.0]])
    p = retrain.artifact_proba(art, X)
    ours = retrain.served(art, p, X[:, 1])
    for i, row in enumerate(X):
        theirs = rt.predict_proba([None if np.isnan(v) else float(v) for v in row])
        assert np.allclose(theirs, ours[i], atol=1e-12)
    assert np.allclose(ours.sum(axis=1), 1.0)
    assert np.allclose(ours[1], p[1])  # unknown today: model alone


def test_prior_correction_then_blend_matches_the_backend_runtime():
    """class_bias with a blend rule: correct the model's class prior, then blend (both sides)."""
    from serving.export_model import load_runtime_class

    bias = [-0.9, 0.1, 0.25, -0.4, 0.0]
    art = {"format": "catboost-oblivious-v1", "model_version": "m", "features": ["x", "drought_class"],
           "classes": [0, 1, 2, 3], "scale": 1.0, "bias": [0.0] * 4, "class_bias": bias,
           "trees": [{"f": [0], "b": [0.5], "v": [0.1, 0.2, 0.3, 0.4, 0.9, 0.1, 0.0, -0.2]}],
           "decision_rule": dict(retrain.DECISION_RULE)}
    rt = load_runtime_class()(art)
    X = np.array([[0.0, 2.0], [1.0, np.nan], [1.0, 0.0]])
    p = retrain.artifact_proba(art, X)
    ours = retrain.served(art, p, X[:, 1])
    for i, row in enumerate(X):
        theirs = rt.predict_proba([None if np.isnan(v) else float(v) for v in row])
        assert np.allclose(theirs, ours[i], atol=1e-12)
    corrected = p * np.exp(bias)
    corrected /= corrected.sum(axis=1, keepdims=True)
    assert np.allclose(ours[1], corrected[1])  # unknown today: corrected model alone
    assert ours[0, 4] == 0.0  # a class the model never predicts stays at zero
    # All-zero class_bias leaves the blend exactly as before.
    art0 = {**art, "class_bias": [0.0] * 5}
    assert np.allclose(retrain.served(art0, p, X[:, 1])[1], p[1])


def test_per_district_scores_each_district_and_counts_wins():
    part = pd.DataFrame({
        "region_id": ["1", "1", "1", "2", "2"],
        "district": ["A", "A", "A", "B", "B"],
        retrain.TARGET_COLUMN: [0, 1, 1, 2, 2],
    })
    good = np.array([0, 1, 1, 2, 2])
    bad = np.array([0, 0, 0, 2, 2])
    out = retrain.per_district(part, {"candidate": good, "persistence": bad})
    a, b = out["districts"]["1"], out["districts"]["2"]
    assert a["district"] == "A" and a["n"] == 3 and a["classes"] == [0, 1]
    assert a["candidate"]["f1_macro"] == 1.0 and a["persistence"]["accuracy"] == round(1 / 3, 4)
    assert b["candidate"]["f1_macro"] == b["persistence"]["f1_macro"] == 1.0
    assert out["summary"]["candidate_better"] == 1 and out["summary"]["tied"] == 1


# ------------------------------------------------------------ score regression
def _score_artifact(bias_dims: int = 1) -> dict:
    v = [3.0, -25.0] if bias_dims == 1 else [3.0, np.log(4.0), -25.0, np.log(9.0)]
    return {"format": retrain.SCORE_REGRESSION_FORMAT, "model_version": "m",
            "features": ["x", "drought_score", "score_clim_ahead", "drought_class"], "classes": [0, 1, 2, 3, 4],
            "scale": 1.0, "bias": [0.0] * bias_dims, "trees": [{"f": [0], "b": [0.5], "v": v}],
            "score_model": {"target": "score_change", "base_feature": "drought_score",
                            "fallback_feature": "score_clim_ahead", "sigma": 6.0 if bias_dims == 1 else None,
                            "sigma_scale": 1.25, "band_edges": [79.5, 59.5, 39.5, 19.5], "min_probability": 1e-9},
            "class_bias": [0.5, 0.0, 0.0, 1.0, 0.0],
            "decision_rule": {"kind": "persistence_blend", "weight": 0.1, "feature": "drought_class"}}


@pytest.mark.parametrize("dims", [1, 2])
def test_score_regression_served_matches_the_backend_runtime(dims):
    from serving.export_model import load_runtime_class

    art = _score_artifact(dims)
    rt = load_runtime_class()(art)
    X = np.array([[0.0, 77.0, 70.0, 1.0], [1.0, 45.0, 50.0, 2.0], [1.0, np.nan, 81.0, np.nan],
                  [0.5, 20.0, 30.0, 3.0]])
    p = retrain.artifact_proba(art, X)
    ours = retrain.served(art, p, X[:, 3])
    for i, row in enumerate(X):
        r = [None if np.isnan(v) else float(v) for v in row]
        assert np.allclose(rt.predict_proba_raw(r), p[i], atol=1e-12)
        assert np.allclose(rt.predict_proba(r), ours[i], atol=1e-12)
    assert np.allclose(ours.sum(axis=1), 1.0)
    # x = 0.5 is not above the border: the +3 leaf, like CatBoost.
    assert rt.predict_score([0.5, 20.0, 30.0, 3.0])[0] == 23.0


def test_band_probabilities_are_the_normal_mass_in_each_class_band():
    from scipy.stats import norm

    from models import score_regression as sr

    mean = np.array([85.0, 60.0, 59.4, 12.0, 40.0])
    sd = np.array([5.0, 0.5, 7.0, 3.0, 30.0])
    edges = np.array([np.inf, 79.5, 59.5, 39.5, 19.5, -np.inf])
    cdf = norm.cdf((edges[None, :] - mean[:, None]) / sd[:, None])
    expected = np.maximum(cdf[:, :-1] - cdf[:, 1:], 1e-9)
    expected /= expected.sum(axis=1, keepdims=True)
    got = sr.band_proba(mean, sd)
    assert np.allclose(got, expected, atol=1e-12)
    assert got[0].argmax() == 0 and got[1].argmax() == 1 and got[2].argmax() == 2 and got[3].argmax() == 4


def test_target_score_is_matched_by_date_not_by_row():
    from models import score_regression as sr

    frame = pd.DataFrame({
        "region_id": ["1", "1", "1", "2", "2"],
        "observation_date": pd.to_datetime(["2024-01-01", "2024-01-08", "2024-01-09", "2024-01-01", "2024-01-03"]),
        "drought_score": [50.0, 55.0, 61.0, 70.0, 71.0],
    })
    target = sr.target_score(frame, 7)
    # 1 Jan -> 8 Jan of the same district; no row 7 days after the others.
    assert target.iloc[0] == 55.0 and target.iloc[1:].isna().all()


def test_candidate_features_drop_sentinel_and_swap_in_corrected_lst():
    from preprocess.features import DRIFT_CORRECTED_LST

    prod = ["ndvi", "s2_ndvi", "lst_day_c", "lst_day_c_lag7", "backscatter_vv", "drought_score"]
    assert retrain.candidate_features(prod, "production") == prod
    assert retrain.candidate_features(prod, "no_sentinel") == ["ndvi", "lst_day_c", "lst_day_c_lag7", "drought_score"]
    assert retrain.candidate_features(prod, "lst_corrected") == [
        "ndvi", DRIFT_CORRECTED_LST["lst_day_c"], DRIFT_CORRECTED_LST["lst_day_c_lag7"], "drought_score"]
