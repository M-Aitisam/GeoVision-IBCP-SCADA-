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


def _score_artifact(**over) -> dict:
    # One depth-1 tree on x: change +2 when x <= 0.5, -20 when x > 0.5.
    art = {"format": "catboost-score-regression-v1", "model_version": "t",
           "features": ["x", "drought_score", "score_clim_ahead", "drought_class"], "classes": [0, 1, 2, 3, 4],
           "scale": 1.0, "bias": [0.0], "trees": [{"f": [0], "b": [0.5], "v": [2.0, -20.0]}],
           "score_model": {"target": "score_change", "base_feature": "drought_score",
                           "fallback_feature": "score_clim_ahead", "sigma": 5.0,
                           "band_edges": [79.5, 59.5, 39.5, 19.5], "min_probability": 1e-9},
           "class_bias": [0.0] * 5, "decision_rule": {"kind": "persistence_blend", "weight": 0.0}}
    art.update(over)
    return art


def _band_mass(mean: float, sd: float) -> list[float]:
    from statistics import NormalDist

    cdf = NormalDist(mean, sd).cdf
    edges = [float("inf"), 79.5, 59.5, 39.5, 19.5, float("-inf")]
    c = [1.0 if e == float("inf") else 0.0 if e == float("-inf") else cdf(e) for e in edges]
    return [c[i] - c[i + 1] for i in range(5)]


def test_score_regression_gives_the_band_mass_of_the_forecast_score():
    rt = CatBoostRuntime(_score_artifact())
    assert rt.is_score_regression and rt.n_dims == 1
    # Today 58 (Moderate), x low: forecast 60 -> mostly Watch, the rest Moderate.
    mean, sd = rt.predict_score([0.0, 58.0, 70.0, 2.0])
    assert (mean, sd) == (60.0, 5.0)
    p = rt.predict_proba([0.0, 58.0, 70.0, 2.0])
    expected = [max(m, 1e-9) for m in _band_mass(60.0, 5.0)]
    expected = [m / sum(expected) for m in expected]
    assert p == pytest.approx(expected, abs=1e-12)
    assert p[1] > p[2] > p[0] and abs(sum(p) - 1) < 1e-12
    # x high: the score falls 20 points, Severe becomes the forecast.
    assert rt.predict({"x": 0.9, "drought_score": 58.0, "score_clim_ahead": 70.0, "drought_class": 2.0})[
        "class_name"] == "Severe"


def test_score_regression_without_todays_score_forecasts_the_climatology():
    rt = CatBoostRuntime(_score_artifact())
    assert rt.predict_score([0.0, None, 83.0, None]) == (83.0, 5.0)  # the change has nothing to add to
    out = rt.predict({"x": 0.0, "drought_score": None, "score_clim_ahead": 83.0, "drought_class": None})
    assert out["class_name"] == "Normal" and out["forecast_score"] == 83.0
    with pytest.raises(ValueError, match="score_clim_ahead"):
        rt.predict_score([0.0, None, None, None])  # no forecast is made up


def test_score_regression_with_its_own_uncertainty_and_class_prior():
    import math

    # Two outputs per leaf: change, log sd. sd = sigma_scale * exp(raw[1]).
    art = _score_artifact(bias=[0.0, 0.0], trees=[{"f": [0], "b": [0.5], "v": [1.0, math.log(2.0), -1.0, math.log(8.0)]}])
    art["score_model"] = {**art["score_model"], "sigma": None, "sigma_scale": 1.5}
    rt = CatBoostRuntime(art)
    assert rt.n_dims == 2
    assert rt.predict_score([0.0, 50.0, 0.0, 2.0]) == pytest.approx((51.0, 3.0))
    assert rt.predict_score([0.9, 50.0, 0.0, 2.0]) == pytest.approx((49.0, 12.0))
    # A class prior raises Normal and Severe by exp(bias), then the blend.
    biased = CatBoostRuntime({**art, "class_bias": [0.5, 0.0, 0.0, 0.75, 0.0],
                              "decision_rule": {"kind": "persistence_blend", "weight": 0.1}})
    raw = rt.predict_proba_raw([0.9, 50.0, 0.0, 2.0])
    q = [pi * math.exp(b) for pi, b in zip(raw, [0.5, 0.0, 0.0, 0.75, 0.0])]
    q = [0.9 * qi / sum(q) + (0.1 if c == 2 else 0.0) for c, qi in enumerate(q)]
    assert biased.predict_proba([0.9, 50.0, 0.0, 2.0]) == pytest.approx(q, abs=1e-12)


def test_unknown_artifact_format_is_refused():
    with pytest.raises(ValueError, match="format"):
        CatBoostRuntime(_score_artifact(format="catboost-score-regression-v9"))
    with pytest.raises(ValueError, match="band_edges"):
        CatBoostRuntime(_score_artifact(score_model={**_score_artifact()["score_model"],
                                                     "band_edges": [59.5, 79.5, 39.5, 19.5]}))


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


def test_score_regression_model_serves_its_forecast_score(client, monkeypatch):
    rt = CatBoostRuntime(_score_artifact())
    feats = {"x": 0.0, "drought_score": 58.0, "score_clim_ahead": 70.0, "drought_class": 2.0}
    stored = rt.predict(feats)
    row = Prediction(
        id=3, region_id="23614", target=forecast_model.TARGET, model_version=rt.model_version,
        generated_at=datetime(2026, 10, 5, tzinfo=timezone.utc), reference_date=date(2026, 8, 19),
        forecast_target_date=date(2026, 8, 26), horizon_days=7, predicted_value=float(stored["predicted_class"]),
        predicted_class=stored["class_name"], probability=stored["confidence"], confidence=stored["confidence"],
        feature_snapshot={"district": "Quetta District", "current_class": "Moderate", "current_score": 58.0,
                          "probabilities": stored["probabilities"], "features": feats,
                          "forecast_score": stored["forecast_score"], "forecast_score_sd": stored["forecast_score_sd"]})

    async def latest(_db, _region, _mv):
        return row

    monkeypatch.setattr(ml_predict, "get_forecast_model", lambda: rt)
    monkeypatch.setattr(ml_predict, "fetch_latest", latest)
    live = client.get("/api/v1/ml/predict/23614").json()
    assert live["inference"] == "live" and (live["forecast_score"], live["forecast_score_sd"]) == (60.0, 5.0)
    assert live["class_name"] == "Watch"
    kept = client.get("/api/v1/ml/predict/23614?live=false").json()
    assert kept["inference"] == "stored" and kept["forecast_score"] == 60.0


def test_classifier_rows_have_no_forecast_score(client):
    body = client.get("/api/v1/ml/predict/23614").json()
    assert body["forecast_score"] is None and body["forecast_score_sd"] is None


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
