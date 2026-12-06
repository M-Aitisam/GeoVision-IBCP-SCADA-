# packages/backend/app/api/v1/endpoints/ml_admin.py
"""ML Intelligence administration — read-only views over what already exists.

    GET /ml/admin/overview        both drought models, evaluation, dataset, versions
    GET /ml/admin/predictions     stored forecasts across model versions, filterable
    GET /ml/admin/training-runs   runs of the ml-training workflow (GitHub Actions)

Nothing here trains, evaluates or predicts. It assembles:

* the deployed CatBoost forecast artifact and its embedded model card
  (app/services/ml/artifacts, loaded by forecast_model);
* the training pipeline's own evaluation report for that model
  (packages/ml-pipeline/results/...), used ONLY when it provably belongs to the
  deployed artifact — same kept seed and best iteration — and otherwise
  reported as unavailable;
* the legacy XGBoost model (scripts/train_xgboost.py, the project
  specification) via the existing predictor — reported as not trained when
  there is no artifact;
* gv_model_versions and gv_predictions rows;
* the GitHub Actions run list for the training workflow, when dispatch is
  configured.

No metric is computed here except split-usage counts read off the artifact's
trees, which is labelled as exactly that. No absolute filesystem path is ever
returned.
"""
from __future__ import annotations

import json
import logging
import math
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, literal_column, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.cache import cached_response
from app.core.deps import require_operator
from app.databases.timestampdb.intelligence import ModelVersion, Prediction
from app.db.database import get_db
from app.db.models import User
from app.services.ml.catboost_runtime import CLASS_NAMES
from app.services.ml.forecast_model import TARGET, ForecastModelUnavailable, get_forecast_model
from app.services.ml.predictor import ModelNotAvailable, get_predictor
from app.services.ml.retrain_control import (
    RetrainControlError,
    dispatch_configured,
    list_training_runs,
)
from app.core.config import settings

logger = logging.getLogger(__name__)
router = APIRouter()

# packages/ml-pipeline/results/after_fix_extended — where the training pipeline
# writes one <model>_metrics.json per trained model.
_PIPELINE_RESULTS = (
    Path(__file__).resolve().parents[5] / "ml-pipeline" / "results" / "after_fix_extended"
)

# The project specification model: scripts/train_xgboost.py defaults. A test
# asserts these still match that script, so this cannot drift silently.
XGBOOST_SPEC: dict[str, Any] = {
    "model": "XGBoost",
    "artifact": "drought_xgboost_v1",
    "purpose": "2-week-ahead drought severity class per district",
    "params": {"n_estimators": 200, "max_depth": 6, "learning_rate": 0.05},
    "validation": "5-fold stratified cross-validation (hyperparameter search)",
    "target": "Drought severity class, 2 weeks ahead",
    "features": [
        "NDVI (8 weekly lags)",
        "SPI (30-day)",
        "LST anomaly",
        "Drought duration",
        "Previous severity",
        "Month",
        "Region ID (encoded)",
    ],
    "benchmarks": {"r2_min": 0.70, "f1_min": 0.70},
    "pipeline": "scripts/extract_training_data.py → feature_engineering.py → train_xgboost.py → evaluate_model.py",
}

# Specification features → the deployed model's input columns that carry them.
# An empty list means the deployed model does not use that input at all.
SPEC_FEATURE_MAP: list[tuple[str, list[str]]] = [
    ("NDVI", ["ndvi", "ndvi_lag1", "ndvi_lag7", "ndvi_lag14", "ndvi_rolling7", "ndvi_rolling14", "ndvi_rolling30", "ndvi_anomaly"]),
    ("SPI", ["spi_3month", "spi_3month_delta7", "spi_3month_delta14"]),
    ("LST anomaly", ["lst_anomaly", "lst_clim_anomaly"]),
    ("Drought duration", []),
    ("Previous severity", ["drought_class", "drought_score"]),
    ("Month", ["month"]),
    ("Tehsil / region ID", []),
]


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _xgboost_state() -> dict[str, Any]:
    """The specification model: trained only if its artifact exists."""
    try:
        predictor = get_predictor()
    except ModelNotAvailable as exc:
        return {
            "status": "NOT_TRAINED",
            # The predictor's message names the artifact file only.
            "detail": str(exc).split(" — ")[0],
            "metrics": None,
        }
    meta = predictor.metadata
    return {
        "status": "TRAINED",
        "detail": None,
        "version": meta.get("model_version"),
        "trained_at": meta.get("trained_at"),
        "metrics": {
            "f1_macro": meta.get("f1_score"),
            # train_xgboost.py computes these on ordinal class indices.
            "r2_ordinal": meta.get("r2_score"),
            "rmse_ordinal": meta.get("rmse"),
            "n_test": meta.get("n_test"),
            "confusion_matrix": meta.get("confusion_matrix"),
        },
        "meets_target": meta.get("meets_target"),
    }


def _pipeline_report(card: dict[str, Any]) -> dict[str, Any]:
    """The pipeline's evaluation report for the deployed model, if it matches."""
    name = str(card.get("model", "")).lower().replace(" ", "")
    path = _PIPELINE_RESULTS / f"{name}_metrics.json"
    if not path.exists():
        return {
            "available": False,
            "reason": "The training pipeline's evaluation report is not deployed with this server.",
        }
    try:
        report = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("could not read pipeline report %s: %s", path.name, type(exc).__name__)
        return {"available": False, "reason": "The pipeline evaluation report could not be read."}

    # Provenance: only a report produced by the same training run describes the
    # deployed artifact. Seed and best iteration identify that run.
    if report.get("seed") != card.get("kept_seed") or report.get("best_iteration") != card.get("best_iteration"):
        return {
            "available": False,
            "reason": "The pipeline evaluation report is from a different training run than the deployed model.",
        }

    def split(key: str) -> Optional[dict[str, Any]]:
        block = report.get(key)
        if not isinstance(block, dict):
            return None
        keep = (
            "n_samples", "accuracy", "f1_macro", "f1_weighted", "precision_macro", "recall_macro",
            "precision_weighted", "recall_weighted", "roc_auc_macro", "log_loss", "per_class",
            "confusion_matrix", "roc_auc_per_class", "labels_in_macro",
        )
        return {k: block.get(k) for k in keep if k in block}

    curve = report.get("learning_curve") or {}
    # Thin the per-iteration curve for transport; every ~10th point is plenty to draw it.
    step = max(1, len(curve.get("training", [])) // 120)
    return {
        "available": True,
        "class_names": report.get("class_names"),
        "params": report.get("params"),
        "training_seconds": report.get("training_seconds"),
        "n_features": report.get("n_features"),
        "best_iteration": report.get("best_iteration"),
        "splits": {
            "training": split("training"),
            "validation": split("validation"),
            "test_argmax": split("test_uncalibrated"),
            "test_served": split("test"),
        },
        "calibration": report.get("calibration"),
        "learning_curve": {
            "metric": curve.get("metric"),
            "step": step,
            "training": (curve.get("training") or [])[::step],
            "validation": (curve.get("validation") or [])[::step],
        }
        if curve
        else None,
    }


# Written by packages/ml-pipeline/training/publish_report.py next to the served
# artifact, so it ships with the API (the pipeline's own results folder does not).
TRAINING_REPORT = Path(__file__).resolve().parents[3] / "services" / "ml" / "artifacts" / "training_report.json"


def _training_report() -> Optional[dict[str, Any]]:
    """The latest training run's published report, or None when there is none."""
    if not TRAINING_REPORT.exists():
        return None
    try:
        return json.loads(TRAINING_REPORT.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        logger.warning("could not read training report: %s", type(exc).__name__)
        return None


def _describe_rule(runtime) -> str:
    """How the deployed artifact turns its output into the served class, from the artifact itself."""
    art = runtime.artifact
    names = list(CLASS_NAMES)
    bias = [float(b) for b in (art.get("class_bias") or [])]
    parts = []
    if art.get("format") == "catboost-score-regression-v1":
        sm = art.get("score_model") or {}
        sd = f"sd {sm['sigma']:.2f}" if sm.get("sigma") is not None else "a per-district-day sd"
        parts.append(f"forecast score = today's score + predicted 7-day change ({sd}); "
                     "class probabilities = share of that forecast in each class band")
        raised = [f"{n} ×{math.exp(b):.2f}" for n, b in zip(names, bias) if b]
        if raised:
            parts.append("raised " + ", ".join(raised))
    else:
        parts.append("class probabilities")
        temperature = float(art.get("temperature", 1.0))
        if abs(temperature - 1.0) > 1e-9:
            parts.append(f"temperature {temperature:.2f}")
        if any(bias):
            parts.append("per-class offsets " + ", ".join(f"{n} {b:+.2f}" for n, b in zip(names, bias) if b))
    rule = art.get("decision_rule") or {}
    if rule.get("kind") == "persistence_blend" and rule.get("weight"):
        parts.append(f"blended {float(rule['weight']):.0%} with today's class")
    return "; ".join(parts) + "; then the most probable class"


def _split_usage(runtime) -> list[dict[str, Any]]:
    """How often the trees split on each feature — structural, not CatBoost's importance."""
    counts: Counter[int] = Counter()
    trees_using: Counter[int] = Counter()
    for tree in runtime.trees:
        counts.update(tree.features)
        trees_using.update(set(tree.features))
    total = sum(counts.values()) or 1
    rows = [
        {
            "feature": runtime.features[i],
            "splits": n,
            "share": n / total,
            "trees": trees_using[i],
        }
        for i, n in counts.items()
    ]
    rows.sort(key=lambda r: r["splits"], reverse=True)
    for rank, row in enumerate(rows, start=1):
        row["rank"] = rank
    unused = [f for i, f in enumerate(runtime.features) if i not in counts]
    return rows + [{"feature": f, "splits": 0, "share": 0.0, "trees": 0, "rank": None} for f in unused]


def _serving_availability(snapshots: list[dict[str, Any]], features: list[str]) -> dict[str, dict[str, int]]:
    present: Counter[str] = Counter()
    missing: Counter[str] = Counter()
    for snap in snapshots:
        values = (snap or {}).get("features") or {}
        for f in features:
            if values.get(f) is None:
                missing[f] += 1
            else:
                present[f] += 1
    return {f: {"present": present[f], "missing": missing[f]} for f in features}


# ---------------------------------------------------------------------------
# endpoints
# ---------------------------------------------------------------------------


@router.get("/overview")
@cached_response("ml-overview", ttl=120.0)
async def overview(db: AsyncSession = Depends(get_db), _user: User = Depends(require_operator)):
    xgboost = {**XGBOOST_SPEC, **_xgboost_state()}

    deployed: dict[str, Any]
    runtime = None
    try:
        runtime = get_forecast_model()
    except ForecastModelUnavailable as exc:
        message = str(exc)
        deployed = {
            "status": "FAILED" if "failed to load" in message else "NOT_TRAINED",
            "detail": message,
        }
    else:
        card = runtime.artifact.get("card", {}) or {}
        deployed = {
            "status": "TRAINED",
            "detail": None,
            "model": card.get("model", "CatBoost"),
            "model_version": runtime.model_version,
            "exported_at": runtime.artifact.get("exported_at"),
            "horizon_days": runtime.artifact.get("horizon_days"),
            "task": card.get("task"),
            "label": card.get("label"),
            "training_period": card.get("training_period"),
            "kept_seed": card.get("kept_seed"),
            "best_iteration": card.get("best_iteration"),
            "n_trees": len(runtime.trees),
            "n_features": len(runtime.features),
            "features": runtime.features,
            "metrics": card.get("metrics"),
            "seed_summary": card.get("seed_summary"),
            "overfitting_gap": card.get("overfitting_gap_train_minus_val_f1_macro"),
            "comparison": card.get("comparison"),
            "format": runtime.artifact.get("format"),
            "forecast_rule": _describe_rule(runtime),
            "notes": card.get("notes") or [],
            "evaluation_type": "classification",
            "class_names": list(CLASS_NAMES),
            "report": _pipeline_report(card),
            "split_usage": _split_usage(runtime),
        }

    # Model registry and stored forecasts.
    registry_rows = (await db.execute(select(ModelVersion).order_by(ModelVersion.created_at.desc()))).scalars().all()
    pred_stats = (
        await db.execute(
            select(
                Prediction.model_version,
                func.count(),
                func.count(Prediction.actual_class),
                func.min(Prediction.reference_date),
                func.max(Prediction.forecast_target_date),
                func.max(Prediction.generated_at),
                func.count(func.distinct(Prediction.region_id)),
            )
            .where(Prediction.target == TARGET)
            .group_by(Prediction.model_version)
        )
    ).all()
    by_version = {
        r[0]: {
            "forecasts": r[1],
            "evaluated": r[2],
            "first_reference_date": r[3].isoformat() if r[3] else None,
            "last_target_date": r[4].isoformat() if r[4] else None,
            "last_generated_at": r[5].isoformat() if r[5] else None,
            "districts": r[6],
        }
        for r in pred_stats
    }

    loaded = runtime.model_version if runtime else None
    versions: list[dict[str, Any]] = []
    seen: set[str] = set()
    if runtime is not None:
        card = runtime.artifact.get("card", {}) or {}
        test = (card.get("metrics") or {}).get("test_served") or {}
        reg = next((r for r in registry_rows if r.model_version == loaded), None)
        versions.append(
            {
                "model_version": loaded,
                "algorithm": card.get("model", "CatBoost"),
                "trained_at": runtime.artifact.get("exported_at"),
                "dataset": card.get("training_period"),
                "parameters": (deployed.get("report") or {}).get("params"),
                "evaluation": "evaluated" if test else "not evaluated",
                "performance": {"f1_macro": test.get("f1_macro"), "accuracy": test.get("accuracy")} if test else None,
                "status": "ACTIVE",
                "registered": reg is not None,
                "forecasts": by_version.get(loaded, {}).get("forecasts", 0),
            }
        )
        seen.add(loaded)
    for r in registry_rows:
        if r.model_version in seen:
            continue
        seen.add(r.model_version)
        versions.append(
            {
                "model_version": r.model_version,
                "algorithm": r.model_type,
                "trained_at": r.trained_at.isoformat() if r.trained_at else None,
                "dataset": {
                    "train": f"{r.training_start} .. {r.training_end}" if r.training_start else None,
                },
                "parameters": r.hyperparameters,
                "evaluation": "evaluated" if r.f1_score is not None else "not evaluated",
                "performance": {"f1_macro": r.f1_score} if r.f1_score is not None else None,
                # Not the loaded artifact, so not what is serving now. Candidates
                # are trained-but-not-served models with their own forecasts.
                "status": (
                    "FAILED" if (r.status or "").lower() == "failed"
                    else "CANDIDATE" if (r.status or "").lower() == "candidate"
                    else "PREVIOUS"
                ),
                "registry_status": r.status,
                "registered": True,
                "forecasts": by_version.get(r.model_version, {}).get("forecasts", 0),
            }
        )
    for v, stats in by_version.items():
        if v not in seen:
            versions.append(
                {
                    "model_version": v,
                    "algorithm": None,
                    "trained_at": None,
                    "dataset": None,
                    "parameters": None,
                    "evaluation": "unknown",
                    "performance": None,
                    "status": "PREVIOUS",
                    "registered": False,
                    "forecasts": stats["forecasts"],
                }
            )

    # Feature availability at serving time: the latest stored snapshots.
    availability = None
    feature_rows: list[dict[str, Any]] = []
    if runtime is not None:
        source_version = loaded if by_version.get(loaded) else (max(by_version, key=lambda v: by_version[v]["last_generated_at"] or "") if by_version else None)
        snaps: list[dict[str, Any]] = []
        if source_version:
            snaps = [
                s
                for s in (
                    await db.execute(
                        select(Prediction.feature_snapshot)
                        .where(Prediction.target == TARGET, Prediction.model_version == source_version)
                        .order_by(Prediction.forecast_target_date.desc())
                        .limit(500)
                    )
                ).scalars()
            ]
        counts = _serving_availability(snaps, runtime.features)
        availability = {
            "source_version": source_version,
            "is_loaded_version": source_version == loaded,
            "records": len(snaps),
        }
        for spec_name, columns in SPEC_FEATURE_MAP:
            used = [c for c in columns if c in runtime.features]
            present = sum(counts[c]["present"] for c in used)
            missing = sum(counts[c]["missing"] for c in used)
            feature_rows.append(
                {
                    "feature": spec_name,
                    "model_columns": used,
                    "in_model": bool(used),
                    "present": present if snaps else None,
                    "missing": missing if snaps else None,
                }
            )

    report = deployed.get("report") if isinstance(deployed.get("report"), dict) else None
    splits = (report or {}).get("splits") or {}

    def n(key: str) -> Optional[int]:
        block = splits.get(key) or {}
        return block.get("n_samples")

    dataset = {
        "training_records": n("training"),
        "validation_records": n("validation"),
        "test_records": n("test_served"),
        "total_records": (
            sum(x for x in (n("training"), n("validation"), n("test_served")) if x is not None)
            if all(x is not None for x in (n("training"), n("validation"), n("test_served")))
            else None
        ),
        "feature_count": deployed.get("n_features"),
        "period": deployed.get("training_period"),
        # Not recorded by the pipeline report.
        "missing_values": None,
        "district_count": max((s["districts"] for s in by_version.values()), default=None),
        "unit": "district-day rows",
    }

    return {
        "status": "success",
        "deployed": deployed,
        "specification": xgboost,
        "dataset": dataset,
        "feature_availability": {"source": availability, "rows": feature_rows},
        "versions": versions,
        "predictions_by_version": by_version,
        "cross_validation": {
            "available": False,
            "reason": (
                "No per-fold results are stored for the deployed model. The pipeline validates "
                "chronologically (train 2016–2022, validate 2023, test 2024–2026) because random "
                "folds leak near-duplicate days on daily time series; its forward-chaining CV "
                "(training/cv.py) has not been run for this model. Seed-to-seed variation is "
                "reported separately."
            ),
        },
        "training_report": _training_report(),
        "training": {
            "dispatch_configured": dispatch_configured(),
            "workflow": settings.ML_TRAINING_WORKFLOW_FILE,
            "trains": "specification",
        },
    }


@router.get("/predictions")
async def predictions(
    province: Optional[str] = Query(None),
    district: Optional[str] = Query(None),
    region_id: Optional[str] = Query(None),
    date_from: Optional[date] = Query(None, description="forecast target date, inclusive"),
    date_to: Optional[date] = Query(None),
    predicted_class: Optional[str] = Query(None),
    model_version: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=2000),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(require_operator),
):
    try:
        loaded: Optional[str] = get_forecast_model().model_version
    except ForecastModelUnavailable:
        loaded = None

    stmt = select(Prediction).where(Prediction.target == TARGET)
    if province:
        stmt = stmt.where(Prediction.feature_snapshot["province"].astext == province)
    if district:
        stmt = stmt.where(Prediction.feature_snapshot["district"].astext == district)
    if region_id:
        stmt = stmt.where(Prediction.region_id == region_id)
    if date_from:
        stmt = stmt.where(Prediction.forecast_target_date >= date_from)
    if date_to:
        stmt = stmt.where(Prediction.forecast_target_date <= date_to)
    if predicted_class:
        stmt = stmt.where(Prediction.predicted_class == predicted_class)
    if model_version:
        stmt = stmt.where(Prediction.model_version == model_version)
    rows = (
        await db.execute(stmt.order_by(Prediction.forecast_target_date.desc(), Prediction.region_id).limit(limit))
    ).scalars().all()

    def idx(name: Optional[str]) -> Optional[int]:
        return CLASS_NAMES.index(name) if name in CLASS_NAMES else None

    items = []
    for p in rows:
        snap = p.feature_snapshot or {}
        pi, ai = idx(p.predicted_class), idx(p.actual_class)
        items.append(
            {
                "region_id": p.region_id,
                "district": snap.get("district"),
                "province": snap.get("province"),
                "prediction_date": p.reference_date.isoformat(),
                "forecast_date": p.forecast_target_date.isoformat(),
                "horizon_days": p.horizon_days,
                "current_class": snap.get("current_class"),
                "predicted_class": p.predicted_class,
                "confidence": p.confidence,
                "actual_class": p.actual_class,
                # Classes are ordinal labels: the error is a class distance, and
                # no percentage of a label is meaningful, so none is given.
                "class_error": (pi - ai) if pi is not None and ai is not None else None,
                "correct": (p.predicted_class == p.actual_class) if p.actual_class else None,
                "model_version": p.model_version,
                "is_loaded_version": p.model_version == loaded,
                "generated_at": p.generated_at.isoformat() if p.generated_at else None,
                "evaluated_at": p.evaluated_at.isoformat() if p.evaluated_at else None,
            }
        )

    # A literal key, not a bound parameter: with binds, the SELECT and GROUP BY
    # expressions get different placeholders and Postgres will not match them.
    province_expr = func.jsonb_extract_path_text(Prediction.feature_snapshot, literal_column("'province'"))
    facet_rows = (
        await db.execute(
            select(Prediction.model_version, province_expr, func.count())
            .where(Prediction.target == TARGET)
            .group_by(Prediction.model_version, province_expr)
        )
    ).all()

    evaluated = [i for i in items if i["correct"] is not None]
    return {
        "status": "success",
        "data_source": "gv_predictions" if items else "no_data",
        "loaded_model_version": loaded,
        "count": len(items),
        "limit": limit,
        "predictions": items,
        "evaluated": len(evaluated),
        "hits": sum(1 for i in evaluated if i["correct"]),
        "facets": {
            "model_versions": sorted({r[0] for r in facet_rows}),
            "provinces": sorted({r[1] for r in facet_rows if r[1]}),
            "classes": list(CLASS_NAMES),
        },
        "detail": None
        if items
        else "No stored forecast matches these filters. Forecasts are written by the daily batch job.",
    }


@router.get("/training-runs")
async def training_runs(_user: User = Depends(require_operator)):
    if not dispatch_configured():
        return {
            "status": "success",
            "configured": False,
            "runs": [],
            "detail": (
                "Training runs are not tracked on this deployment: the GitHub workflow "
                "connection (GITHUB_REPOSITORY, GITHUB_DISPATCH_TOKEN) is not configured."
            ),
        }
    try:
        runs = await list_training_runs()
    except RetrainControlError as exc:
        return {"status": "error", "configured": True, "runs": [], "detail": str(exc)}
    return {
        "status": "success",
        "configured": True,
        "workflow": settings.ML_TRAINING_WORKFLOW_FILE,
        "runs": runs,
        "detail": None if runs else "The training workflow has no recorded runs.",
    }
