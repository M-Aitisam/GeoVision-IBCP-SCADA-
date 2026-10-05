# packages/ml-pipeline/tests/test_serving.py
"""Serving must compute exactly what training computed.

* live_features.build_feature_frame reproduces run_pipeline's features on
  every row the two share, so a served forecast sees the same inputs as the
  model's test rows did.
* The exported tree format, evaluated by the backend's pure-Python runtime,
  reproduces CatBoost's own probabilities.
"""
from __future__ import annotations

import json
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from preprocess.config import TARGET_COLUMN
from preprocess.load import filter_observations
from preprocess.run import feature_columns, run_pipeline
from serving.live_features import build_feature_frame, latest_rows, observed_classes
from tests.test_preprocess import CONFIG, make_sample


@pytest.fixture(scope="module")
def built():
    obs = filter_observations(make_sample())
    splits, _ = run_pipeline(obs, CONFIG, log=lambda _m: None)
    frame = build_feature_frame(obs, CONFIG)
    return splits, frame


def test_live_features_match_training_pipeline(built):
    splits, frame = built
    for name, split in splits.items():
        cols = feature_columns(split)
        merged = split.merge(frame, on=["region_id", "observation_date"], suffixes=("", "_live"))
        assert len(merged) == len(split), name
        for c in cols:
            a, b = merged[c].to_numpy(dtype=float), merged[f"{c}_live"].to_numpy(dtype=float)
            assert np.allclose(a, b, equal_nan=True), (name, c)


def test_latest_rows_include_unlabelled_days(built):
    splits, frame = built
    latest = latest_rows(frame)
    assert latest["region_id"].nunique() == frame["region_id"].nunique()
    assert latest["drought_score"].notna().all()
    newest_labelled = max(s["observation_date"].max() for s in splits.values())
    # The newest forecast row is later than any labelled row: its target is still in the future.
    assert latest["observation_date"].max() > newest_labelled
    assert latest[TARGET_COLUMN].isna().all()


def test_observed_classes_are_ground_truth(built):
    _, frame = built
    truth = observed_classes(frame)
    assert truth["drought_class"].notna().all() and len(truth) == frame["drought_class"].notna().sum()


class _FakeConn:
    """Records statements; answers the SELECT with rows filtered like the SQL would."""

    def __init__(self, rows):
        self.rows, self.updates, self.params = rows, [], None

    def execute(self, stmt, params=None):
        sql = str(stmt)
        if sql.lstrip().startswith("SELECT"):
            self.params = params
            settled = params["settled"]

            class _R:
                def __init__(self, rows):
                    self._rows = rows

                def all(self):
                    return self._rows

            return _R([r for r in self.rows if r[3] is None or r[2] >= settled])
        self.updates.extend(params)


def test_scoring_fills_new_and_rescores_recent_but_keeps_settled():
    pytest.importorskip("sqlalchemy")
    from datetime import date

    from serving.batch_predict import score_past_predictions

    truth = pd.DataFrame({
        "region_id": ["A", "A", "A"],
        "observation_date": pd.to_datetime(["2026-05-01", "2026-08-01", "2026-08-10"]),
        "drought_class": [3, 2, 1],
        "drought_score": [30.0, 50.0, 65.0],
    })
    rows = [
        (1, "A", date(2026, 8, 10), None),        # never scored -> filled
        (2, "A", date(2026, 8, 1), "Watch"),      # recent, class changed with late data -> re-scored
        (3, "A", date(2026, 5, 1), "Watch"),      # settled long ago -> left alone
        (4, "A", date(2026, 8, 10), "Watch"),     # recent and still correct -> no write
    ]
    conn = _FakeConn(rows)
    n = score_past_predictions(conn, truth, "v")
    assert n == 2
    assert {u["id"]: u["cls"] for u in conn.updates} == {1: "Watch", 2: "Moderate"}
    assert conn.params["settled"] == date(2026, 7, 11)


def test_exported_trees_reproduce_catboost():
    catboost = pytest.importorskip("catboost")
    from serving.export_model import compact_trees, load_runtime_class

    rng = np.random.default_rng(0)
    X = rng.normal(size=(800, 5))
    X[rng.random(X.shape) < 0.1] = np.nan
    y = (np.nan_to_num(X[:, 0]) > 0).astype(int) + (np.nan_to_num(X[:, 1]) > 0.5).astype(int)
    model = catboost.CatBoostClassifier(iterations=30, depth=4, verbose=0, random_seed=0).fit(X, y)
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "m.json"
        model.save_model(str(path), format="json")
        trees, scale, bias = compact_trees(json.loads(path.read_text()))
    Runtime = load_runtime_class()
    rt = Runtime({"format": "catboost-oblivious-v1", "model_version": "test", "features": list("abcde"),
                  "classes": [0, 1, 2], "scale": scale, "bias": bias, "trees": trees})
    got = np.array([rt.predict_proba_raw([None if np.isnan(v) else v for v in row]) for row in X])[:, :3]
    assert np.abs(got - model.predict_proba(X)).max() < 1e-9
