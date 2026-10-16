"""2-week forecasts from the newly trained candidate models, stored next to the deployed model's.

    ML_RESULTS_SUBDIR=db_2024_2026 python -m serving.batch_predict_candidates [--dry-run]

For each candidate in models/trained/<subdir>/ (XGBoost .pkl, CatBoost .cbm):
1. Build every district's features with the SAME configuration the models were
   trained with (Data/processed/preprocess_metadata.json) from the observations
   stored in the database, and take each district's latest day with a Drought Score.
2. Predict the class 14 days ahead with the model's own library — argmax of the
   predicted probabilities, i.e. the "test, raw argmax" rule its reported
   metrics describe. No decision offsets are applied.
3. Register the model in gv_model_versions with status 'candidate' (its split,
   parameters and test metrics) and upsert one gv_predictions row per district.

Candidates never replace the deployed artifact; the API keeps serving that.
Model versions are content hashes of the model file, so a retrain gets a new one.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import time
from datetime import timedelta
from pathlib import Path

import numpy as np
import pandas as pd

from serving.batch_predict import (
    CLASS_NAMES,
    TARGET,
    _clean,
    load_from_db,
    processed_config,
    score_past_predictions,
    upsert_predictions,
)
from serving.live_features import build_feature_frame, latest_rows, observed_classes
from training.data import REPORT_DIR, RESULTS_ROOT, TRAINED_DIR, load_metadata

HORIZON = 14


def _version(prefix: str, path: Path) -> str:
    return f"{prefix}-{hashlib.sha1(path.read_bytes()).hexdigest()[:8]}"


def load_candidates() -> list[dict]:
    out = []
    xgb_path = TRAINED_DIR / "xgboost_model.pkl"
    if xgb_path.exists():
        import joblib

        bundle = joblib.load(xgb_path)
        model = bundle["model"]
        classes = np.array(bundle["classes"])
        out.append({
            "name": "xgboost", "type": "xgboost", "path": xgb_path,
            "version": _version("drought-xgboost-db24", xgb_path),
            "features": bundle["features"],
            "proba": lambda X, m=model, c=classes: _pad(m.predict_proba(X), c),
            "metrics_path": REPORT_DIR / "runs" / "xgboost_metrics.json",
        })
    cb_path = TRAINED_DIR / "catboost_model.cbm"
    if cb_path.exists():
        from catboost import CatBoostClassifier

        model = CatBoostClassifier()
        model.load_model(str(cb_path))
        classes = np.array([int(c) for c in model.classes_])
        metrics_path = RESULTS_ROOT / "after_fix_extended" / "catboost_metrics.json"
        features = json.loads(metrics_path.read_text())["features"]
        out.append({
            "name": "catboost", "type": "catboost", "path": cb_path,
            "version": _version("drought-catboost-db24", cb_path),
            "features": features,
            "proba": lambda X, m=model, c=classes: _pad(m.predict_proba(X), c),
            "metrics_path": metrics_path,
        })
    return out


def _pad(proba: np.ndarray, classes: np.ndarray) -> np.ndarray:
    full = np.zeros((proba.shape[0], len(CLASS_NAMES)))
    full[:, classes] = proba
    return full


def predict(latest: pd.DataFrame, cand: dict) -> list[dict]:
    X = latest[cand["features"]].to_numpy("float32")
    proba = cand["proba"](X)
    out = []
    for i, row in enumerate(latest.to_dict("records")):
        p = proba[i]
        k = int(np.argmax(p))
        ref = pd.Timestamp(row["observation_date"]).date()
        current = _clean(row.get("drought_class"))
        out.append({
            "region_id": str(row["region_id"]),
            "district": row.get("district"),
            "province": row.get("province"),
            "reference_date": ref.isoformat(),
            "forecast_target_date": (ref + timedelta(days=HORIZON)).isoformat(),
            "horizon_days": HORIZON,
            "current_class": None if current is None else CLASS_NAMES[int(current)],
            "current_score": _clean(row.get("drought_score")),
            "predicted_class": CLASS_NAMES[k],
            "predicted_class_index": k,
            "confidence": float(p[k]),
            "probabilities": {CLASS_NAMES[j]: float(p[j]) for j in range(len(CLASS_NAMES))},
            "features": {f: _clean(row.get(f)) for f in cand["features"]},
        })
    return out


def register(conn, cand: dict, split: dict) -> None:
    from sqlalchemy import text

    m = json.loads(cand["metrics_path"].read_text())
    test = m.get("test_uncalibrated") or m.get("test") or {}
    conn.execute(text("""
        INSERT INTO gv_model_versions (model_version, model_type, target, trained_at, training_start,
            training_end, features, hyperparameters, f1_score, precision_score, recall_score,
            validation_metrics, status, notes, created_at)
        VALUES (:v, :type, :target, now(), :t_start, :t_end, CAST(:features AS JSONB), CAST(:hyper AS JSONB),
            :f1, :prec, :rec, CAST(:vm AS JSONB), 'candidate', :notes, now())
        ON CONFLICT (model_version) DO UPDATE SET
            hyperparameters = EXCLUDED.hyperparameters, f1_score = EXCLUDED.f1_score,
            precision_score = EXCLUDED.precision_score, recall_score = EXCLUDED.recall_score,
            validation_metrics = EXCLUDED.validation_metrics, status = 'candidate', notes = EXCLUDED.notes
    """), {
        "v": cand["version"], "type": cand["type"], "target": TARGET,
        "t_start": split["training"]["start"], "t_end": split["training"]["end"],
        "features": json.dumps({"features": cand["features"]}),
        "hyper": json.dumps({"params": m.get("params"), "seed": m.get("seed"), "best_iteration": m.get("best_iteration")}),
        "f1": test.get("f1_macro"), "prec": test.get("precision_macro"), "rec": test.get("recall_macro"),
        "vm": json.dumps({"splits": split, "decision_rule": "argmax"}, default=str),
        "notes": "Candidate trained on stored observations 2024-2026 (75/10/15 chronological split); "
                 "forecasts use argmax. Not served by the API.",
    })


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    started = time.perf_counter()

    candidates = load_candidates()
    if not candidates:
        raise SystemExit(f"no trained candidate models in {TRAINED_DIR}")
    from sqlalchemy import create_engine

    from db_utils import load_settings, sync_engine_url

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    observations = load_from_db(engine)
    frame = build_feature_frame(observations, processed_config())
    latest = latest_rows(frame)
    split = load_metadata()["splits"]
    print(f"{len(latest)} districts; data as of {latest['observation_date'].min().date()} .. "
          f"{latest['observation_date'].max().date()}")

    for cand in candidates:
        preds = predict(latest, cand)
        counts = pd.Series([p["predicted_class"] for p in preds]).value_counts().to_dict()
        print(f"{cand['name']} {cand['version']}: {len(preds)} forecasts {counts}")
        if args.dry_run:
            continue
        with engine.begin() as conn:
            register(conn, cand, split)
            n = upsert_predictions(conn, cand["version"], preds)
            scored = score_past_predictions(conn, observed_classes(frame), cand["version"])
        print(f"  database: {n} forecasts upserted, {scored} earlier forecasts scored")
    print(f"done in {time.perf_counter() - started:.0f}s")


if __name__ == "__main__":
    main()
