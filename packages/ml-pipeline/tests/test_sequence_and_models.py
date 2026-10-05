# packages/ml-pipeline/tests/test_sequence_and_models.py
"""Tests for the 30-day window store, the horizon features and the shared metrics.

Uses the same synthetic export as test_preprocess.py.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from preprocess import sequence
from preprocess.config import TARGET_COLUMN
from preprocess.load import filter_observations
from preprocess.run import feature_columns, run_pipeline
from tests.test_preprocess import CONFIG, make_sample


@pytest.fixture(scope="module")
def splits():
    observations = filter_observations(make_sample())
    result, _ = run_pipeline(observations, CONFIG, log=lambda _msg: None)
    return result


@pytest.fixture(scope="module")
def seqs(splits):
    features = sequence.select_sequence_features(
        splits["training"], feature_columns(splits["training"])
    )
    return sequence.build_sequences(splits, features, window=10)


def test_sequence_features_drop_year_and_mostly_empty_columns(splits, seqs):
    assert "year" not in seqs.features
    for column in seqs.features:
        assert splits["training"][column].isna().mean() <= sequence.MAX_NULL_FRACTION


def test_window_ends_on_its_own_row(splits, seqs):
    frame = splits["test"]
    expected = (frame[seqs.features].to_numpy("float64") - seqs.mean) / seqs.std
    expected = np.nan_to_num(expected, nan=0.0)
    last_step = seqs.windows("test")[:, -1, :]
    np.testing.assert_allclose(last_step, expected, rtol=1e-5, atol=1e-5)


def test_window_steps_are_consecutive_days(splits, seqs):
    frame = splits["validation"]
    windows = seqs.windows("validation")
    # Step -2 of row i is the day before, i.e. the last step of row i-1 when
    # both rows belong to the same region and dates are adjacent.
    same_region = frame["region_id"].to_numpy()[1:] == frame["region_id"].to_numpy()[:-1]
    adjacent = (frame["observation_date"].diff().dt.days.to_numpy()[1:] == 1)
    pairs = np.where(same_region & adjacent)[0]
    assert len(pairs) > 0
    np.testing.assert_array_equal(windows[pairs + 1, -2, :], windows[pairs, -1, :])


def test_targets_follow_parquet_row_order(splits, seqs):
    for name, frame in splits.items():
        np.testing.assert_array_equal(seqs.targets[name], frame[TARGET_COLUMN].to_numpy().astype(int))


def test_scaler_is_fitted_on_training_only(splits):
    features = ["ndvi"]
    shifted = {k: v.copy() for k, v in splits.items()}
    shifted["test"]["ndvi"] = shifted["test"]["ndvi"] + 100.0
    a = sequence.build_sequences(splits, features, window=5)
    b = sequence.build_sequences(shifted, features, window=5)
    assert a.mean == pytest.approx(b.mean) and a.std == pytest.approx(b.std)


def test_save_and_load_round_trip(seqs, tmp_path):
    path = tmp_path / "seq.npz"
    seqs.save(path)
    loaded = sequence.SequenceData.load(path)
    assert loaded.features == seqs.features and loaded.window == seqs.window
    np.testing.assert_array_equal(loaded.windows("test"), seqs.windows("test"))


def test_horizon_features_present_and_backward_looking(splits):
    frame = splits["training"]
    for column in ("drought_score_delta7", "spi_3month_delta14", "score_clim_change",
                   "rain_clim_next", "rain_carryover"):
        assert column in frame.columns
    row = frame.dropna(subset=["drought_score_delta7"]).iloc[50]
    week_ago = frame[(frame["region_id"] == row["region_id"])
                     & (frame["observation_date"] == row["observation_date"] - pd.Timedelta(days=7))]
    if len(week_ago):
        assert row["drought_score_delta7"] == pytest.approx(
            row["drought_score"] - week_ago["drought_score"].iloc[0])


def test_metrics_macro_ignores_absent_classes():
    from training.evaluate import classification_metrics

    y = np.array([0, 1, 1, 2])
    proba = np.eye(5)[y]
    metrics = classification_metrics(y, proba)
    assert metrics["f1_macro"] == pytest.approx(1.0)
    assert metrics["labels_in_macro"] == ["Normal", "Watch", "Moderate"]


def test_class_bias_never_lowers_validation_macro_f1():
    from sklearn.metrics import f1_score

    from training.evaluate import apply_bias, fit_class_bias

    rng = np.random.default_rng(0)
    y = rng.choice(4, size=2000, p=[0.03, 0.4, 0.5, 0.07])
    proba = rng.dirichlet(np.ones(5), size=2000)
    proba[np.arange(2000), y] += 0.3
    proba /= proba.sum(axis=1, keepdims=True)
    labels = np.unique(y)
    before = f1_score(y, proba.argmax(1), labels=labels, average="macro")
    after = f1_score(y, apply_bias(proba, fit_class_bias(proba, y)).argmax(1),
                     labels=labels, average="macro")
    assert after >= before
