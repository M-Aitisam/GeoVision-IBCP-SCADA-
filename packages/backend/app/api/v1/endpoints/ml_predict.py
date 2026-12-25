# packages/backend/app/api/v1/endpoints/ml_predict.py
"""14-day drought forecasts from the CatBoost model (hybrid serving).

    GET /ml/predict/{region_id}           one district: latest forecast, re-run live
    GET /ml/predict/{region_id}/history   that district's past forecasts and, where
                                          the target date has passed, what happened
    GET /ml/predict-all                   latest forecast for every district (map)
    GET /ml/models                        model card, metrics, comparison, live accuracy
    GET /ml/freshness                     last ingestion/forecast/retrain runs, input age,
                                          district counts, and what is wrong (if anything)

How it fits together:
* A daily batch job (packages/ml-pipeline/serving/batch_predict.py) builds each
  district's feature row with the training pipeline's own code and stores the
  forecast and its inputs in gv_predictions.
* /predict/{region_id} reads that row and re-runs the model on the stored inputs
  in this process (pure Python, a few milliseconds), so the answer always comes
  from the deployed model. /predict-all serves the stored rows for all 119
  districts in one query.

Features are not recomputed here. SPI-3, climatologies and 30-day rolling
windows need months of history and the fitted training statistics. Rebuilding
them per request would be slow, and a second implementation would drift from
the one the model was trained on.
"""
from __future__ import annotations

import time
from collections import Counter
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cache import cached_response
from app.core.deps import get_current_user
from app.databases.timestampdb.intelligence import Prediction
from app.db.database import get_db
from app.db.models import User
from app.services.ml.catboost_runtime import CLASS_NAMES
from app.services.ml.forecast_model import TARGET, ForecastModelUnavailable, get_forecast_model

router = APIRouter()

DISCLAIMER = ("Satellite-derived model forecast, not an official warning. Read it together with the "
              "current hazard state.")


def _model_or_503():
    try:
        return get_forecast_model()
    except ForecastModelUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None


# --------------------------------------------------------------- queries
async def fetch_latest(db: AsyncSession, region_id: str, model_version: str) -> Optional[Prediction]:
    return await db.scalar(
        select(Prediction)
        .where(Prediction.region_id == region_id, Prediction.target == TARGET,
               Prediction.model_version == model_version)
        .order_by(Prediction.forecast_target_date.desc())
        .limit(1)
    )


async def fetch_latest_all(db: AsyncSession, model_version: str) -> list[Prediction]:
    newest = (
        select(Prediction.region_id, func.max(Prediction.forecast_target_date).label("d"))
        .where(Prediction.target == TARGET, Prediction.model_version == model_version)
        .group_by(Prediction.region_id)
        .subquery()
    )
    rows = await db.scalars(
        select(Prediction).join(
            newest,
            (Prediction.region_id == newest.c.region_id) & (Prediction.forecast_target_date == newest.c.d),
        ).where(Prediction.target == TARGET, Prediction.model_version == model_version)
        .order_by(Prediction.region_id)
    )
    return list(rows)


async def fetch_history(db: AsyncSession, region_id: str, model_version: str, limit: int) -> list[Prediction]:
    rows = await db.scalars(
        select(Prediction)
        .where(Prediction.region_id == region_id, Prediction.target == TARGET,
               Prediction.model_version == model_version)
        .order_by(Prediction.forecast_target_date.desc())
        .limit(limit)
    )
    return list(rows)


async def fetch_live_accuracy(db: AsyncSession, model_version: str) -> dict[str, Any]:
    rows = (await db.execute(
        select(Prediction.predicted_class, Prediction.actual_class)
        .where(Prediction.target == TARGET, Prediction.model_version == model_version,
               Prediction.actual_class.isnot(None))
    )).all()
    n = len(rows)
    return {"evaluated_forecasts": n,
            "accuracy": (sum(p == a for p, a in rows) / n) if n else None}


# ------------------------------------------------------------ serialisers
def _class_index(name: Optional[str]) -> Optional[int]:
    return CLASS_NAMES.index(name) if name in CLASS_NAMES else None


def serialize(pred: Prediction, runtime, *, live: bool, detail: bool) -> dict[str, Any]:
    snap = pred.feature_snapshot or {}
    features = snap.get("features") or {}
    inference = "stored"
    probabilities = snap.get("probabilities")
    class_name, confidence = pred.predicted_class, pred.confidence
    # Score-regression models also forecast the drought score itself (and its sd).
    score = {k: snap.get(k) for k in ("forecast_score", "forecast_score_sd")}
    inference_ms = None
    inference_note = None
    if live and features:
        started = time.perf_counter()
        try:
            result = runtime.predict(features)
        except ValueError as exc:
            # Stored inputs that don't fit the loaded model (e.g. written by an
            # older export). Serve what the batch stored, and say why.
            inference_note = f"live re-run skipped, stored inputs do not match the loaded model: {exc}"
        else:
            inference_ms = round((time.perf_counter() - started) * 1000, 2)
            probabilities, class_name, confidence = result["probabilities"], result["class_name"], result["confidence"]
            score = {k: result.get(k) for k in score}
            inference = "live"
    out = {
        "region_id": pred.region_id,
        "district": snap.get("district"),
        "province": snap.get("province"),
        "data_as_of": pred.reference_date.isoformat(),
        "prediction_date": pred.forecast_target_date.isoformat(),
        "horizon_days": pred.horizon_days,
        "current_class": _class_index(snap.get("current_class")),
        "current_class_name": snap.get("current_class"),
        "current_score": snap.get("current_score"),
        "predicted_class": _class_index(class_name),
        "class_name": class_name,
        "probabilities": probabilities,
        "confidence": confidence,
        **score,
        "model": "catboost",
        "model_version": pred.model_version,
        "generated_at": pred.generated_at.isoformat() if pred.generated_at else None,
        "inference": inference,
        "actual_class_name": pred.actual_class,
    }
    if detail:
        out["inference_ms"] = inference_ms
        out["inference_note"] = inference_note
        out["missing_inputs"] = sorted(k for k, v in features.items() if v is None)
        out["disclaimer"] = DISCLAIMER
    return out


# --------------------------------------------------------------- endpoints
@router.get("/predict-all")
@cached_response("ml-predict-all", ttl=300.0, stale_for=0.0)
async def predict_all(db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)):
    runtime = _model_or_503()
    preds = await fetch_latest_all(db, runtime.model_version)
    items = [serialize(p, runtime, live=False, detail=False) for p in preds]
    as_of = [i["data_as_of"] for i in items]
    return {
        "model_version": runtime.model_version,
        "count": len(items),
        "data_source": "gv_predictions" if items else "no_data",
        "by_class": dict(Counter(i["class_name"] for i in items)),
        "data_as_of": {"min": min(as_of), "max": max(as_of)} if as_of else None,
        "predictions": items,
        "disclaimer": DISCLAIMER,
    }


@router.get("/predict/{region_id}")
async def predict_region(region_id: str, live: bool = Query(True, description="Re-run the model on the stored inputs"),
                         db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)):
    runtime = _model_or_503()
    pred = await fetch_latest(db, region_id, runtime.model_version)
    if pred is None:
        raise HTTPException(status_code=404, detail=(
            f"no stored forecast for region {region_id!r} and model {runtime.model_version}; the daily "
            "batch (packages/ml-pipeline/serving/batch_predict.py) has not produced one yet"))
    return serialize(pred, runtime, live=live, detail=True)


@router.get("/predict/{region_id}/history")
async def predict_history(region_id: str, limit: int = Query(30, ge=1, le=365),
                          db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)):
    runtime = _model_or_503()
    preds = await fetch_history(db, region_id, runtime.model_version, limit)
    items = [serialize(p, runtime, live=False, detail=False) for p in preds]
    scored = [i for i in items if i["actual_class_name"]]
    return {
        "region_id": region_id,
        "model_version": runtime.model_version,
        "history": items,
        "evaluated": len(scored),
        "hits": sum(i["actual_class_name"] == i["class_name"] for i in scored),
    }


@router.get("/models")
async def models(db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)):
    runtime = _model_or_503()
    card = runtime.artifact.get("card", {})
    return {
        "active": {
            "model": "catboost",
            "model_version": runtime.model_version,
            "horizon_days": runtime.artifact.get("horizon_days"),
            "features": runtime.features,
            "n_trees": len(runtime.trees),
            "exported_at": runtime.artifact.get("exported_at"),
            "decision_rule": runtime.artifact.get("decision_rule")
            or {"temperature": runtime.temperature, "class_bias": runtime.class_bias},
            "card": card,
        },
        "live_accuracy": await fetch_live_accuracy(db, runtime.model_version),
    }


@router.get("/freshness")
async def freshness(db: AsyncSession = Depends(get_db), _user: User = Depends(get_current_user)):
    """Is the forecast current? Last ingestion, forecast and retraining runs, from Supabase.

    status is "ok" or "degraded" with the reasons in `problems`. Forecasts whose
    inputs are older than forecast.max_input_age_days have forecast.current false.
    """
    from app.services.ml.freshness import pipeline_freshness

    return await pipeline_freshness(db)
