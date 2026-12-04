# packages/ml-pipeline/training/compare_retrain.py
"""Choose the retraining configuration on validation only.

    python -m training.compare_retrain --window-years 10 --report results/retrain/compare.json

Same data, features, labels and split as training/retrain.py (archive +
live table, production fit_state, rolling training / validation / holdout
with a horizon embargo), restricted to the rolling window that ends on the
run date. Each candidate configuration is trained on the training window,
early-stopped on validation, and its persistence-blend weight is chosen on
validation. The configuration with the best validation macro F1 wins.

**The holdout is never read here.** It is dropped right after the split, so
no algorithm, weighting, iteration cap or blend weight can be chosen on it.
The winner is then put through training/retrain.py, which scores it once on
the holdout against production and persistence.

With --folds N the selection is walk-forward instead: each configuration is
retrained for N consecutive one-year validation windows ending at the
validation window above (training = everything before each, with the same
embargo), and ranked by its mean validation macro F1. Persistence is scored
on every fold too, so a gain over "no change" is visible per year.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd

from preprocess import fit_state as fs
from preprocess.config import TARGET_COLUMN
from serving.export_model import ARTIFACT
from training import evaluate
from training.retrain import class_weights, labelled_frame, load_all_observations, rolling_split, window
from training.retrain import rolling_window_start as window_start

BLEND_GRID = (0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6)


def blend(proba: np.ndarray, today: np.ndarray, w: float) -> np.ndarray:
    out = proba.copy()
    known = ~np.isnan(today)
    idx = np.flatnonzero(known)
    out[idx] *= 1 - w
    out[idx, today[known].round().astype(int)] += w
    return out


def pad(proba: np.ndarray, classes: np.ndarray) -> np.ndarray:
    full = np.zeros((len(proba), evaluate.N_CLASSES))
    full[:, classes.astype(int)] = proba
    return full


# ---------------------------------------------------------------- learners
def fit_catboost(tr, va, features, weights, seed, iterations, early):
    from catboost import CatBoostClassifier, Pool

    from models.catboost_model import PARAMS

    y_tr, y_va = tr[TARGET_COLUMN].to_numpy(int), va[TARGET_COLUMN].to_numpy(int)
    known = np.isin(y_va, np.unique(y_tr))
    import tempfile

    # Training logs go to a temporary folder, not the tracked catboost_info/.
    model = CatBoostClassifier(**{**PARAMS, "iterations": iterations, "early_stopping_rounds": early},
                               random_seed=seed, verbose=500, train_dir=tempfile.mkdtemp(prefix="cb_"))
    model.fit(Pool(tr[features], y_tr, weight=weights), eval_set=Pool(va[features][known], y_va[known]))
    predict = lambda X: pad(model.predict_proba(X), np.asarray(model.classes_))  # noqa: E731
    return predict, {"best_iteration": int(model.get_best_iteration() or model.tree_count_)}


def fit_lightgbm(tr, va, features, weights, seed, iterations, early):
    import lightgbm as lgb

    y_tr, y_va = tr[TARGET_COLUMN].to_numpy(int), va[TARGET_COLUMN].to_numpy(int)
    classes = np.unique(y_tr)
    code = {c: i for i, c in enumerate(classes)}
    known = np.isin(y_va, classes)
    model = lgb.LGBMClassifier(n_estimators=iterations, learning_rate=0.03, num_leaves=63, min_child_samples=50,
                               subsample=0.8, subsample_freq=1, colsample_bytree=0.8, reg_lambda=3.0,
                               random_state=seed, verbose=-1)
    model.fit(tr[features], np.vectorize(code.get)(y_tr), sample_weight=weights,
              eval_set=[(va[features][known], np.vectorize(code.get)(y_va[known]))],
              callbacks=[lgb.early_stopping(early, verbose=False)])
    predict = lambda X: pad(model.predict_proba(X), classes)  # noqa: E731
    return predict, {"best_iteration": int(model.best_iteration_ or iterations)}


def fit_xgboost(tr, va, features, weights, seed, iterations, early):
    import xgboost as xgb

    y_tr, y_va = tr[TARGET_COLUMN].to_numpy(int), va[TARGET_COLUMN].to_numpy(int)
    classes = np.unique(y_tr)
    code = {c: i for i, c in enumerate(classes)}
    known = np.isin(y_va, classes)
    model = xgb.XGBClassifier(n_estimators=iterations, learning_rate=0.05, max_depth=6, subsample=0.8,
                              colsample_bytree=0.8, reg_lambda=3.0, tree_method="hist", random_state=seed,
                              early_stopping_rounds=early, eval_metric="mlogloss", n_jobs=-1)
    model.fit(tr[features], np.vectorize(code.get)(y_tr), sample_weight=weights,
              eval_set=[(va[features][known], np.vectorize(code.get)(y_va[known]))], verbose=False)
    predict = lambda X: pad(model.predict_proba(X), classes)  # noqa: E731
    return predict, {"best_iteration": int(model.best_iteration)}


LEARNERS: dict[str, Callable] = {"catboost": fit_catboost, "lightgbm": fit_lightgbm, "xgboost": fit_xgboost}

#: (name, learner, class weighting, iteration cap, early-stopping rounds).
#: The first is exactly what retrain.py trains today.
CONFIGS = [
    ("catboost_balanced_1000", "catboost", "balanced", 1000, 50),
    ("catboost_balanced_3000", "catboost", "balanced", 3000, 100),
    ("catboost_sqrt_3000", "catboost", "sqrt", 3000, 100),
    ("lightgbm_balanced", "lightgbm", "balanced", 3000, 100),
    ("lightgbm_sqrt", "lightgbm", "sqrt", 3000, 100),
    ("xgboost_sqrt", "xgboost", "sqrt", 3000, 100),
]


def evaluate_config(name, learner, weighting, iterations, early, parts, features, seed) -> dict[str, Any]:
    tr, va = parts["training"], parts["validation"]
    started = time.perf_counter()
    weights = class_weights(tr[TARGET_COLUMN].to_numpy(int), weighting)
    predict, info = LEARNERS[learner](tr, va, features, weights, seed, iterations, early)
    y_va = va[TARGET_COLUMN].to_numpy(int)
    today = va["drought_class"].astype("float64").to_numpy()
    proba = predict(va[features])
    by_w = {w: evaluate.classification_metrics(y_va, blend(proba, today, w)) for w in BLEND_GRID}
    best_w = max(BLEND_GRID, key=lambda w: (round(by_w[w]["f1_macro"], 4), -w))
    m = by_w[best_w]
    return {
        "name": name, "learner": learner, "class_weighting": weighting, "iteration_cap": iterations,
        **info, "seconds": round(time.perf_counter() - started),
        "validation_f1_by_blend_weight": {str(w): round(v["f1_macro"], 4) for w, v in by_w.items()},
        "blend_weight": best_w,
        "validation": {k: round(float(m[k]), 4) for k in ("f1_macro", "accuracy", "precision_macro", "recall_macro")},
        "validation_per_class_f1": {c: round(v["f1"], 4) for c, v in m["per_class"].items() if v["support"]},
    }


def walk_forward_folds(frame: pd.DataFrame, val_start: pd.Timestamp, n: int, val_days: int,
                       horizon_days: int) -> list[dict[str, pd.DataFrame]]:
    """`n` (training, validation) pairs, the last ending where the main validation ends."""
    dates = frame["observation_date"]
    gap = pd.Timedelta(days=horizon_days)
    folds = []
    for k in range(n - 1, -1, -1):
        start = val_start - pd.Timedelta(days=val_days * k)
        end = start + pd.Timedelta(days=val_days)
        folds.append({
            "training": frame[dates < start - gap].reset_index(drop=True),
            "validation": frame[(dates >= start) & (dates < end - gap)].reset_index(drop=True),
        })
    return folds


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--window-years", type=int, default=10)
    parser.add_argument("--as-of", type=date.fromisoformat, default=datetime.now(timezone.utc).date())
    parser.add_argument("--holdout-days", type=int, default=365)
    parser.add_argument("--val-days", type=int, default=365)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--only", nargs="*", help="config names to run (default: all)")
    parser.add_argument("--folds", type=int, default=1,
                        help="walk-forward folds (1 = the single validation window)")
    parser.add_argument("--cache", type=Path, help="parquet cache of the labelled frame")
    parser.add_argument("--report", type=Path, default=Path("results") / "retrain" / "compare.json")
    args = parser.parse_args(argv)

    production = json.loads(ARTIFACT.read_text())
    config = fs.config_from_state(production["fit_state"])
    features = production["features"]
    if args.cache and args.cache.exists():
        frame = pd.read_parquet(args.cache)
        data_info = json.loads(args.cache.with_suffix(".json").read_text())
    else:
        observations, data_info = load_all_observations("db", Path("unused"), "archive")
        frame = labelled_frame(observations, config)
        if args.cache:
            args.cache.parent.mkdir(parents=True, exist_ok=True)
            frame.to_parquet(args.cache)
            args.cache.with_suffix(".json").write_text(json.dumps(data_info))

    start = window_start(args.as_of, args.window_years)
    frame = frame[frame["observation_date"] >= start].reset_index(drop=True)
    parts = rolling_split(frame, holdout_days=args.holdout_days, val_days=args.val_days,
                          horizon_days=int(production["horizon_days"]))
    windows = {k: window(v) for k, v in parts.items()}
    del parts["holdout"]  # never read below
    print(json.dumps(windows), flush=True)

    report: dict[str, Any] = {
        "generated_at": datetime.now(timezone.utc).isoformat(), "as_of": str(args.as_of),
        "window_years": args.window_years, "window_start": str(start.date()), "data": data_info,
        "windows": windows, "features": features, "selection": "validation macro F1 (holdout not read)",
        "configs": [],
    }
    from training.retrain import persistence

    folds = walk_forward_folds(frame, pd.Timestamp(windows["validation"]["start"]), args.folds,
                               args.val_days, int(production["horizon_days"]))
    report["folds"] = []
    for fold in folds:
        fallback = int(np.bincount(fold["training"][TARGET_COLUMN].to_numpy(int)).argmax())
        report["folds"].append({**{k: window(v) for k, v in fold.items()},
                                "persistence_f1_macro": round(persistence(fold["validation"], fallback)["f1_macro"], 4)})
    print(json.dumps(report["folds"]), flush=True)

    for name, learner, weighting, iterations, early in CONFIGS:
        if args.only and name not in args.only:
            continue
        print(f"--- {name}", flush=True)
        per_fold = [evaluate_config(name, learner, weighting, iterations, early, fold, features, args.seed)
                    for fold in folds]
        # One blend weight for serving: the best mean over the folds, not a
        # per-fold pick.
        by_weight = {w: float(np.mean([r["validation_f1_by_blend_weight"][str(w)] for r in per_fold]))
                     for w in BLEND_GRID}
        weight = max(BLEND_GRID, key=lambda w: (round(by_weight[w], 4), -w))
        result = {**per_fold[-1],
                  "fold_f1_macro_at_own_weight": [r["validation"]["f1_macro"] for r in per_fold],
                  "fold_f1_macro": [r["validation_f1_by_blend_weight"][str(weight)] for r in per_fold],
                  "mean_f1_by_blend_weight": {str(w): round(v, 4) for w, v in by_weight.items()},
                  "blend_weight": weight,
                  "mean_f1_macro": round(by_weight[weight], 4)}
        print(json.dumps(result), flush=True)
        report["configs"].append(result)
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, indent=1, default=str))

    ranked = sorted(report["configs"], key=lambda r: -r["mean_f1_macro"])
    report["ranking"] = [(r["name"], r["mean_f1_macro"], r["blend_weight"], r["fold_f1_macro"]) for r in ranked]
    args.report.write_text(json.dumps(report, indent=1, default=str))
    print("RANKING " + json.dumps(report["ranking"]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
