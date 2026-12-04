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


def test_better_candidate_is_promoted_and_previous_kept(history, tmp_path, capsys):
    prod = _production(history, tmp_path, sabotage=True)
    before = json.loads(prod.read_text())
    code = retrain.main(["--source", "csv", "--input", str(history), "--artifact", str(prod),
                         "--promote", "--report", str(tmp_path / "out" / "report.json")])
    assert code == retrain.EXIT_OK
    out = capsys.readouterr().out
    assert "APPROVED" in out and "promoted" in out
    after = json.loads(prod.read_text())
    assert after["model_version"] != before["model_version"]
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
