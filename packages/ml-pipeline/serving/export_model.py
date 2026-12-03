# packages/ml-pipeline/serving/export_model.py
"""Export the trained CatBoost model for the API.

    python -m serving.export_model                 # models/trained/catboost_model.cbm
    python -m serving.export_model --check-rows 5000

Writes packages/backend/app/services/ml/artifacts/drought_catboost_v2.json:
* the trees in a compact form (feature index, border, leaf values per level)
  that app/services/ml/catboost_runtime.py evaluates in pure Python,
* the served decision rule: temperature scaling + class offsets, both
  fitted on validation (2023), taken from the training run's metrics,
* a model card: features, label definition, metrics, overfitting gaps, and
  how it compares with the other models and persistence.

Before writing, the exported model is evaluated on real test rows with the
backend's own runtime and compared with CatBoost's predict_proba. Any
mismatch above 1e-6 aborts the export.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from preprocess.config import PACKAGE_DIR, TARGET_COLUMN
from training.data import load_metadata, load_splits

REPO = PACKAGE_DIR.parents[1]
BACKEND_ML = REPO / "packages" / "backend" / "app" / "services" / "ml"
ARTIFACT = BACKEND_ML / "artifacts" / "drought_catboost_v2.json"
MODEL_FAMILY = "drought-catboost-v2"


def model_version(features: list[str], trees: list[dict], decision_rule: dict | None = None) -> str:
    """Family name plus a content hash: any change to the features or trees gives a
    new version. Stored forecasts are matched to the model by this version, so rows
    written by an older export are never fed to a model with a different feature
    list. 28 characters, inside gv_model_versions.model_version (32)."""
    body = {"features": features, "trees": trees}
    if decision_rule:
        # A different served decision rule is a different served model.
        body["decision_rule"] = decision_rule
    digest = hashlib.sha1(json.dumps(body, sort_keys=True).encode()).hexdigest()
    return f"{MODEL_FAMILY}-{digest[:8]}"
EXT = PACKAGE_DIR / "results" / "after_fix_extended"


def load_runtime_class():
    """Import the backend's evaluator by path (the backend is a separate package)."""
    spec = importlib.util.spec_from_file_location("catboost_runtime", BACKEND_ML / "catboost_runtime.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules["catboost_runtime"] = module
    spec.loader.exec_module(module)
    return module.CatBoostRuntime


def compact_trees(cb_json: dict) -> tuple[list[dict], float, list[float]]:
    trees = []
    for t in cb_json["oblivious_trees"]:
        trees.append({
            "f": [s["float_feature_index"] for s in t["splits"]],
            "b": [s["border"] for s in t["splits"]],
            "v": t["leaf_values"],
        })
        if any(s["split_type"] != "FloatFeature" for s in t["splits"]):
            raise ValueError("only float-feature splits are supported")
    scale, bias = cb_json["scale_and_bias"]
    return trees, float(scale), [float(b) for b in bias]


def model_card(metrics: dict, metadata: dict) -> dict:
    def pick(m):
        keys = ("accuracy", "f1_macro", "f1_weighted", "precision_macro", "recall_macro", "roc_auc_macro")
        return {k: m.get(k) for k in keys}

    from training.compare_extended import NEW, persistence_row, row

    # Rebuilt here rather than read from comparison_extended.json: that file
    # holds every candidate model, and a candidate trained before the current
    # label definition was scored against different labels. Only CatBoost
    # (this export) and persistence are guaranteed to share these labels.
    label, family = NEW["catboost"]
    model_row = row("catboost", {**metrics, "label": label, "family": family})
    prow = persistence_row(load_splits())
    comparison = {"rows": [model_row], "persistence": prow}
    drift_days = int(metadata["config"].get("lst_drift_window_days", 0))
    beats = model_row["test_macro"] - prow["test_macro"]
    return {
        "model": "CatBoost",
        "task": f"drought class {metadata['config']['horizon_days']} days ahead per district "
                "(0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme)",
        "label": "Module 9.2 Drought Score = 0.4 NDVI + 0.4 SPI-3 + 0.2 LST anomaly (backend scaling)"
                 if metadata.get("ndvi_component") != "vci" else "Drought Score with VCI",
        "lst_drift_correction": {
            "window_days": drift_days,
            "applied": drift_days > 0,
            "description": (
                "MOD11A2 (Terra) day LST reads progressively colder from 2023 (country mean anomaly "
                "-1.8 C in 2023 to -5.2 C in 2026) while night LST does not, which matches Terra's "
                "drifting overpass time rather than the weather. The label's LST anomaly has the "
                f"country-wide mean anomaly over the trailing {drift_days} days removed, using only "
                "days up to the forecast date. That removes a sensor artefact shared by every "
                "district; it also removes a genuinely hot or cold year across the whole country. "
                "Mirrored in the backend drought job (calculation d2). See packages/ml-pipeline/"
                "MODEL_IMPROVEMENT_REPORT.md."
            ) if drift_days > 0 else "Not applied: the LST anomaly is uncorrected (calculation d1).",
        },
        "training_period": {"train": f"2016 .. {metadata['config']['train_end']}",
                            "validation": f"to {metadata['config']['val_end']}", "test": "2024 .. 2026"},
        "kept_seed": metrics.get("seed"),
        "best_iteration": metrics.get("best_iteration"),
        "metrics": {
            "training": pick(metrics["training"]),
            "validation": pick(metrics["validation"]),
            "test_argmax": pick(metrics["test_uncalibrated"]),
            "test_served": pick(metrics["test"]),
        },
        "overfitting_gap_train_minus_val_f1_macro":
            metrics["training"]["f1_macro"] - metrics["validation"]["f1_macro"],
        "seed_summary": metrics.get("seed_summary"),
        "comparison": comparison,
        "notes": [n for n in (
            "Hyperparameters, seeds and the fitting of the decision rule (temperature and class "
            "offsets, on validation 2023) are unchanged from the previous export; the 2024-26 test "
            "years were scored once and used for nothing else.",
            (f"Beats persistence (today's class) on the 2024-26 test years by {beats:.3f} macro F1."
             if beats > 0 else
             f"Persistence (today's class) scores {-beats:.3f} macro F1 higher on the 2024-26 test "
             "years. Show predictions alongside the current hazard state, not instead of it."),
            "Scores are against the drift-corrected labels, so they are not directly comparable with "
            "the previous export (drought-catboost-v2-a1d2e403), which was scored against the "
            "uncorrected ones." if drift_days > 0 else None,
            "Only CatBoost is in the comparison: the other candidate models were trained on the "
            "uncorrected label and must be retrained before they can be compared." if drift_days > 0
            else None,
        ) if n],
    }


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--model", type=Path, default=PACKAGE_DIR / "models" / "trained" / "catboost_model.cbm")
    parser.add_argument("--metrics", type=Path, default=EXT / "catboost_metrics.json")
    parser.add_argument("--check-rows", type=int, default=3000)
    args = parser.parse_args(argv)

    from catboost import CatBoostClassifier

    model = CatBoostClassifier()
    model.load_model(str(args.model))
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "model.json"
        model.save_model(str(path), format="json")
        cb_json = json.loads(path.read_text())
    trees, scale, bias = compact_trees(cb_json)

    metrics = json.loads(args.metrics.read_text())
    metadata = load_metadata()
    features = metrics["features"]
    artifact = {
        "format": "catboost-oblivious-v1",
        "model_version": model_version(features, trees),
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "features": features,
        "classes": [int(c) for c in model.classes_],
        "scale": scale,
        "bias": bias,
        "temperature": metrics.get("temperature", 1.0),
        "class_bias": metrics.get("class_bias", [0.0] * 5),
        "horizon_days": int(metadata["config"]["horizon_days"]),
        "trees": trees,
        "card": model_card(metrics, metadata),
    }

    # Parity check on real test rows: backend runtime vs CatBoost itself.
    Runtime = load_runtime_class()
    runtime = Runtime(artifact)
    test = load_splits()["test"]
    rng = np.random.default_rng(0)
    idx = rng.choice(len(test), size=min(args.check_rows, len(test)), replace=False)
    X = test[features].to_numpy("float64")[idx]
    expected = model.predict_proba(X)
    got = np.array([runtime.predict_proba_raw([None if np.isnan(v) else float(v) for v in row]) for row in X])
    got = got[:, [int(c) for c in model.classes_]]
    err = float(np.abs(got - expected).max())
    print(f"parity check on {len(idx):,} test rows: max |runtime - catboost| = {err:.2e}")
    if err > 1e-6:
        raise SystemExit("runtime does not reproduce CatBoost; artifact NOT written")
    served = np.array([runtime.predict_proba([None if np.isnan(v) else float(v) for v in row]) for row in X])
    y = test[TARGET_COLUMN].to_numpy()[idx].astype(int)
    print(f"served decision rule on the sample: accuracy {(served.argmax(1) == y).mean():.4f}")

    ARTIFACT.parent.mkdir(parents=True, exist_ok=True)
    ARTIFACT.write_text(json.dumps(artifact, separators=(",", ":")))
    print(f"wrote {ARTIFACT} ({ARTIFACT.stat().st_size / 1e6:.2f} MB), {len(trees)} trees, "
          f"{len(features)} features, version {artifact['model_version']}")


if __name__ == "__main__":
    main()
