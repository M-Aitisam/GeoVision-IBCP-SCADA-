"""Publish one compact training report for the admin ML pages.

    ML_RESULTS_SUBDIR=db_2024_2026 python -m training.publish_report

Collects what the training run actually produced — the chronological split,
both candidate models' metrics on every split (raw argmax and served rule),
per-class results, confusion matrices, seed variability, learning curves,
feature importance from each model's own library, and the deployed model
scored on the same rows — into
packages/backend/app/services/ml/artifacts/training_report.json.
The backend serves that file as-is; nothing in it is computed by the API.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from preprocess.config import PACKAGE_DIR
from training.data import REPORT_DIR, RESULTS_ROOT, RESULTS_SUBDIR, TRAINED_DIR, load_metadata

OUT = PACKAGE_DIR.parents[1] / "packages" / "backend" / "app" / "services" / "ml" / "artifacts" / "training_report.json"
SPLIT_KEYS = ("training", "validation", "test_uncalibrated", "test")
KEEP = ("n_samples", "accuracy", "f1_macro", "f1_weighted", "precision_macro", "recall_macro",
        "precision_weighted", "recall_weighted", "roc_auc_macro", "log_loss", "per_class", "confusion_matrix")


def _thin(curve: dict | None, points: int = 120) -> dict | None:
    if not curve:
        return None
    n = max(len(curve.get("training", [])), 1)
    step = max(1, n // points)
    return {"metric": curve.get("metric"), "step": step,
            "training": curve.get("training", [])[::step], "validation": curve.get("validation", [])[::step]}


def _model_section(name: str, label: str, metrics_path: Path, importance: dict | None) -> dict | None:
    if not metrics_path.exists():
        return None
    m = json.loads(metrics_path.read_text())
    imp = importance if importance is not None else m.get("feature_importance")
    ranked = sorted((imp or {}).items(), key=lambda kv: -kv[1])
    total = sum(v for _, v in ranked) or 1.0
    return {
        "key": name,
        "label": label,
        "params": m.get("params"),
        "param_set": m.get("param_set"),
        "seed": m.get("seed"),
        "best_iteration": m.get("best_iteration"),
        "training_seconds": m.get("training_seconds"),
        "model_size_mb": m.get("model_size_mb"),
        "n_features": m.get("n_features"),
        "class_names": m.get("class_names"),
        "splits": {k: {kk: m[k].get(kk) for kk in KEEP if kk in m[k]} for k in SPLIT_KEYS if k in m},
        "seed_summary": m.get("seed_summary"),
        "learning_curve": _thin(m.get("learning_curve")),
        "decision_rule": {"temperature": m.get("temperature"), "class_bias": m.get("class_bias")},
        "feature_importance": [
            {"feature": f, "importance": float(v), "share": float(v) / total, "rank": i + 1}
            for i, (f, v) in enumerate(ranked)
        ],
        "importance_method": "gain (XGBoost feature_importances_)" if name == "xgboost"
        else "PredictionValuesChange (CatBoost)",
    }


def _catboost_importance() -> dict | None:
    path = TRAINED_DIR / "catboost_model.cbm"
    if not path.exists():
        return None
    from catboost import CatBoostClassifier

    model = CatBoostClassifier()
    model.load_model(str(path))
    # Trained on a plain matrix, so CatBoost names features "0".."46"; the
    # column order is the training run's feature list.
    names = json.loads((RESULTS_ROOT / "after_fix_extended" / "catboost_metrics.json").read_text())["features"]
    values = [float(v) for v in model.get_feature_importance()]
    if len(names) != len(values):
        raise SystemExit("CatBoost importance does not match the recorded feature list")
    return dict(zip(names, values))


def _deployed(path: Path) -> dict | None:
    """The deployed model's scores on this split, without the run's local paths."""
    if not path.exists():
        return None
    data = json.loads(path.read_text())
    # The split dates are kept; file locations are machine-specific and never published.
    cfg = data.pop("split_config", {}) or {}
    data["split"] = {k: cfg.get(k) for k in ("train_end", "val_end", "spi_fit_end", "horizon_days")}
    return data


def main() -> None:
    meta = load_metadata()
    splits = meta["splits"]
    total = sum(s["rows"] for s in splits.values())
    deployed_path = RESULTS_ROOT / "deployed_on_current_split.json"
    candidates = [
        _model_section("xgboost", "XGBoost", REPORT_DIR / "runs" / "xgboost_metrics.json", None),
        _model_section("catboost", "CatBoost", RESULTS_ROOT / "after_fix_extended" / "catboost_metrics.json",
                       _catboost_importance()),
    ]
    report = {
        "run": RESULTS_SUBDIR,
        "published_at": datetime.now(timezone.utc).isoformat(),
        "data": {
            "source": "gee_satellite_observations (database export)",
            "observations": meta.get("load_report", {}).get("rows_read"),
            "districts": splits["training"]["regions"],
            "horizon_days": meta["config"]["horizon_days"],
            "label": "Drought class 14 days ahead (Module 9.2 Drought Score = 0.4 NDVI + 0.4 SPI-3 + 0.2 LST)",
            "features": len(meta["features"]),
            "spi_fit_end": meta["config"].get("spi_fit_end"),
            "train_end": meta["config"]["train_end"],
            "val_end": meta["config"]["val_end"],
            "persistence_accuracy": meta.get("persistence_baseline_accuracy"),
        },
        "split": {
            name: {**s, "share": s["rows"] / total if total else None}
            for name, s in splits.items()
        },
        "split_total": total,
        "models": [c for c in candidates if c],
        "deployed_on_same_split": _deployed(deployed_path),
    }
    OUT.write_text(json.dumps(report, separators=(",", ":"), default=float))
    print(f"wrote {OUT.name} ({OUT.stat().st_size / 1e3:.0f} kB): {[c['label'] for c in report['models']]}")


if __name__ == "__main__":
    main()
