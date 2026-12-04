# packages/backend/tests/test_ml_predict.py
"""The CatBoost forecast endpoints and the pure-Python model runtime.

No database: the query helpers in ml_predict are replaced with in-memory
fakes. The real exported artifact is used, so these tests also show the
committed model loads, runs fast, and returns well-formed probabilities.
"""
from __future__ import annotations

import time
from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.api.v1.endpoints import ml_predict
from app.core.config import settings
from app.core.deps import get_current_user
from app.databases.timestampdb.intelligence import Prediction
from app.db.database import get_db
from app.db.models import User
from app.main import app
from app.services.ml import forecast_model
from app.services.ml.catboost_runtime import CLASS_NAMES, CatBoostRuntime


def _user() -> User:
    return User(id="id-viewer", username="viewer", email="v@example.org", role="viewer",
                is_active=True, hashed_password="$2b$12$x")


@pytest.fixture
def runtime() -> CatBoostRuntime:
    return forecast_model.get_forecast_model()


def _features(runtime: CatBoostRuntime) -> dict:
    # A plausible mid-range row; a few inputs missing on purpose.
    row = {f: 0.0 for f in runtime.features}
    row.update(ndvi=0.32, evi=0.2, lst_day_c=38.0, lst_night_c=24.0, spi_3month=-0.6,
               drought_score=57.0, drought_class=2.0, month=8.0, season=2.0, day_of_year=230.0,
               score_clim_now=60.0, score_clim_ahead=62.0, score_clim_change=2.0)
    row["backscatter_vh"] = None
    row["s2_ndvi"] = None
    return row


def _prediction(runtime, region="23614", target_day=date(2026, 9, 2), actual=None) -> Prediction:
    feats = _features(runtime)
    stored = runtime.predict(feats)
    return Prediction(
        id=1, region_id=region, target=forecast_model.TARGET, model_version=runtime.model_version,
        generated_at=datetime(2026, 10, 5, tzinfo=timezone.utc), reference_date=date(2026, 8, 19),
        forecast_target_date=target_day, horizon_days=14, predicted_value=float(stored["predicted_class"]),
        predicted_class=stored["class_name"], probability=stored["confidence"], confidence=stored["confidence"],
        feature_snapshot={"district": "Quetta District", "province": "Balochistan", "current_class": "Moderate",
                          "current_score": 57.0, "probabilities": stored["probabilities"], "features": feats},
        actual_class=actual,
    )


@pytest.fixture
def client(monkeypatch, runtime):
    app.dependency_overrides[get_current_user] = _user
    app.dependency_overrides[get_db] = lambda: None
    store = {"23614": [_prediction(runtime, actual="Moderate"),
                       _prediction(runtime, target_day=date(2026, 8, 20), actual="Watch")]}

    async def latest(_db, region_id, _mv):
        rows = store.get(region_id, [])
        return max(rows, key=lambda p: p.forecast_target_date) if rows else None

    async def latest_all(_db, _mv):
        return [max(rows, key=lambda p: p.forecast_target_date) for rows in store.values()]

    async def history(_db, region_id, _mv, limit):
        return sorted(store.get(region_id, []), key=lambda p: p.forecast_target_date, reverse=True)[:limit]

    async def accuracy(_db, _mv):
        return {"evaluated_forecasts": 2, "accuracy": 0.5}

    monkeypatch.setattr(ml_predict, "fetch_latest", latest)
    monkeypatch.setattr(ml_predict, "fetch_latest_all", latest_all)
    monkeypatch.setattr(ml_predict, "fetch_history", history)
    monkeypatch.setattr(ml_predict, "fetch_live_accuracy", accuracy)
    yield TestClient(app)
    app.dependency_overrides.clear()


# ------------------------------------------------------------------ runtime
def test_artifact_loads_fast_and_is_well_formed(runtime):
    forecast_model._load.cache_clear()
    started = time.perf_counter()
    rt = forecast_model.get_forecast_model()
    assert time.perf_counter() - started < 1.0
    assert rt.model_version.startswith("drought-catboost-v2-") and len(rt.features) == 47 and len(rt.trees) > 100


def test_runtime_probabilities_and_speed(runtime):
    feats = _features(runtime)
    started = time.perf_counter()
    result = runtime.predict(feats)
    assert (time.perf_counter() - started) * 1000 < 50
    probs = result["probabilities"]
    assert set(probs) == set(CLASS_NAMES) and abs(sum(probs.values()) - 1) < 1e-9
    assert result["class_name"] == max(probs, key=probs.get) and result["confidence"] == probs[result["class_name"]]
    assert probs["Extreme"] < 1e-6  # never seen in training


def test_runtime_rejects_missing_feature(runtime):
    feats = _features(runtime)
    feats.pop("ndvi")
    with pytest.raises(ValueError, match="ndvi"):
        runtime.predict(feats)


def test_missing_value_follows_the_false_branch():
    artifact = {"format": "catboost-oblivious-v1", "model_version": "t", "features": ["x"], "classes": [0, 1],
                "scale": 1.0, "bias": [0.0, 0.0], "trees": [{"f": [0], "b": [0.5], "v": [1.0, 0.0, 0.0, 1.0]}]}
    rt = CatBoostRuntime(artifact)
    assert rt.raw_scores([None]) == rt.raw_scores([0.1]) == [1.0, 0.0]  # leaf 0
    assert rt.raw_scores([0.9]) == [0.0, 1.0]  # leaf 1


def test_values_are_compared_as_float32_like_catboost():
    # CatBoost stores the border as a float32 and rounds the input to float32
    # before comparing. -8.577777777777776 is above this border as a double but
    # equal to it as a float32, so CatBoost takes the "not greater" branch.
    border = -8.577777862548828  # float32(-8.577777777777776)
    artifact = {"format": "catboost-oblivious-v1", "model_version": "t", "features": ["x"], "classes": [0, 1],
                "scale": 1.0, "bias": [0.0, 0.0], "trees": [{"f": [0], "b": [border], "v": [1.0, 0.0, 0.0, 1.0]}]}
    rt = CatBoostRuntime(artifact)
    assert -8.577777777777776 > border
    assert rt.raw_scores([-8.577777777777776]) == [1.0, 0.0]  # leaf 0, as CatBoost
    assert rt.raw_scores([-8.5777]) == [0.0, 1.0]  # clearly above: leaf 1
    assert rt.raw_scores([float("nan")]) == [1.0, 0.0]


# --------------------------------------------------------------- endpoints
def test_predict_region_runs_the_model_live(client):
    r = client.get("/api/v1/ml/predict/23614")
    assert r.status_code == 200
    body = r.json()
    assert body["inference"] == "live" and body["horizon_days"] == 14
    assert body["prediction_date"] == "2026-09-02" and body["data_as_of"] == "2026-08-19"
    assert body["class_name"] in CLASS_NAMES and body["predicted_class"] == CLASS_NAMES.index(body["class_name"])
    assert body["current_class"] == 2 and body["district"] == "Quetta District"
    assert set(body["missing_inputs"]) == {"backscatter_vh", "s2_ndvi"}
    assert body["inference_ms"] < 50


def test_predict_region_stored_mode_matches_live(client):
    live = client.get("/api/v1/ml/predict/23614").json()
    stored = client.get("/api/v1/ml/predict/23614?live=false").json()
    assert stored["inference"] == "stored" and stored["class_name"] == live["class_name"]
    assert stored["probabilities"] == pytest.approx(live["probabilities"])


def test_stored_inputs_that_do_not_fit_the_model_fall_back_to_stored(client, runtime, monkeypatch):
    old = _prediction(runtime)
    old.feature_snapshot["features"].pop("ndvi")  # written by an export with a different feature list

    async def latest(_db, _region, _mv):
        return old

    monkeypatch.setattr(ml_predict, "fetch_latest", latest)
    r = client.get("/api/v1/ml/predict/23614")
    assert r.status_code == 200
    body = r.json()
    assert body["inference"] == "stored" and body["class_name"] == old.predicted_class
    assert "ndvi" in body["inference_note"]


def test_unknown_region_is_404_not_a_guess(client):
    r = client.get("/api/v1/ml/predict/99999")
    assert r.status_code == 404 and "batch" in r.json()["detail"]


def test_predict_all(client):
    body = client.get("/api/v1/ml/predict-all").json()
    assert body["count"] == 1 and body["data_source"] == "gv_predictions"
    assert body["predictions"][0]["region_id"] == "23614" and sum(body["by_class"].values()) == 1


def test_history_reports_hits(client):
    body = client.get("/api/v1/ml/predict/23614/history").json()
    assert len(body["history"]) == 2 and body["evaluated"] == 2
    assert body["history"][0]["prediction_date"] == "2026-09-02"


def test_models_card(client):
    body = client.get("/api/v1/ml/models").json()
    active = body["active"]
    served = forecast_model.get_forecast_model().artifact
    assert active["model"] == "catboost" and active["horizon_days"] == served["horizon_days"] == 7
    assert active["card"]["metrics"]["test_served"]["f1_macro"] > 0.4
    assert body["live_accuracy"]["evaluated_forecasts"] == 2


def test_disabled_flag_returns_503(client, monkeypatch):
    monkeypatch.setattr(settings, "ML_FORECAST_ENABLED", False)
    r = client.get("/api/v1/ml/predict-all")
    assert r.status_code == 503 and "disabled" in r.json()["detail"]
