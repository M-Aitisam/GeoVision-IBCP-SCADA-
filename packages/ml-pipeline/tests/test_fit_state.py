# packages/ml-pipeline/tests/test_fit_state.py
"""Module 6: serving from a saved fit state needs no observation history.

The daily forecast used to refit training-period statistics from the
2016-2023 history, which existed only as a CSV on one machine. The fit state
stores those statistics in the model artifact. These tests pin that the
state route builds exactly the features the full-history route builds, and
that a corrupt or mismatched state is refused rather than used.
"""
from __future__ import annotations

import json
from dataclasses import replace
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from preprocess import fit_state
from preprocess.load import filter_observations
from serving.live_features import build_feature_frame
from tests.test_preprocess import CONFIG, make_sample

CUTOFF = pd.Timestamp("2019-01-01")


@pytest.fixture(scope="module")
def routes():
    obs = filter_observations(make_sample(end="2020-12-31"))
    # JSON round trip: the state is used exactly as it is stored in the artifact.
    state = json.loads(json.dumps(fit_state.fit(obs, CONFIG)))
    full = build_feature_frame(obs, CONFIG)
    recent_obs = obs[obs["observation_date"] >= CUTOFF].reset_index(drop=True)
    recent = build_feature_frame(recent_obs, CONFIG, state=state)
    return state, full, recent


def test_state_route_reproduces_full_history_features(routes):
    _, full, recent = routes
    warm = CUTOFF + pd.Timedelta(days=fit_state.WARMUP_DAYS)
    keys = ["region_id", "observation_date"]
    a = full[full["observation_date"] >= warm].set_index(keys).sort_index()
    b = recent[recent["observation_date"] >= warm].set_index(keys).sort_index()
    assert len(a) == len(b) > 0
    numeric = [c for c in a.columns if pd.api.types.is_numeric_dtype(a[c])]
    assert {"spi_3month", "lst_clim_anomaly", "score_clim_now", "rain_clim_next", "drought_score"} <= set(numeric)
    for c in numeric:
        x, y = a[c].to_numpy(dtype=float), b[c].to_numpy(dtype=float)
        assert np.allclose(x, y, equal_nan=True, rtol=0, atol=1e-9), c


def test_without_state_recent_data_alone_cannot_score(routes):
    """The failure the state fixes: no training years in view, no SPI, no score."""
    obs = filter_observations(make_sample(end="2020-12-31"))
    recent_obs = obs[obs["observation_date"] >= CUTOFF].reset_index(drop=True)
    frame = build_feature_frame(recent_obs, CONFIG)
    assert frame["drought_score"].notna().sum() == 0


def test_checksum_detects_an_edited_state(routes):
    state, _, _ = routes
    edited = json.loads(json.dumps(state))
    key = next(iter(edited["spi"]))
    edited["spi"][key][0] *= 1.01
    with pytest.raises(fit_state.FitStateError, match="checksum"):
        fit_state.validate(edited, CONFIG)


def test_state_fitted_with_other_settings_is_refused(routes):
    state, _, _ = routes
    with pytest.raises(fit_state.FitStateError, match="different settings"):
        fit_state.validate(state, replace(CONFIG, train_end=date(2017, 12, 31)))


def test_config_round_trips_through_the_state(routes):
    state, _, _ = routes
    config = fit_state.config_from_state(state)
    assert (config.train_end, config.horizon_days, config.lst_drift_window_days) == (
        CONFIG.train_end, CONFIG.horizon_days, CONFIG.lst_drift_window_days)
    fit_state.validate(state, config)


def test_vci_is_refused_rather_than_half_supported():
    obs = filter_observations(make_sample(end="2017-06-30"))
    with pytest.raises(fit_state.FitStateError, match="vci"):
        fit_state.fit(obs, replace(CONFIG, use_vci_for_ndvi=True))


def test_daily_job_without_state_or_history_fails_with_instructions(tmp_path: Path):
    from serving import batch_predict

    runtime = SimpleNamespace(artifact={"horizon_days": 7}, model_version="m-1")
    args = SimpleNamespace(source="db", input=tmp_path / "missing.csv.gz", processed_config=False)
    with pytest.raises(SystemExit, match="fit_state_cli"):
        batch_predict.load_observations_for(runtime, args, engine=object())


def test_daily_job_refuses_too_little_recent_data(monkeypatch, routes):
    from serving import batch_predict

    state, _, _ = routes
    short = filter_observations(make_sample(start="2020-06-01", end="2020-12-31"))
    monkeypatch.setattr(batch_predict, "load_from_db", lambda engine: short)
    runtime = SimpleNamespace(artifact={"horizon_days": 14, "fit_state": state}, model_version="m-1")
    args = SimpleNamespace(source="db", input=Path("unused"), processed_config=False)
    with pytest.raises(SystemExit, match="needs at least"):
        batch_predict.load_observations_for(runtime, args, engine=object())
