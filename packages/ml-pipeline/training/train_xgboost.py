# packages/ml-pipeline/training/train_xgboost.py
"""Train the XGBoost baseline.

    python -m training.train_xgboost                        # tuned params if present, else regularised default
    python -m training.train_xgboost --params baseline --name xgboost_baseline
    python -m training.train_xgboost --seeds 42 43 44       # mean ± std over seeds
    python -m training.train_xgboost --time-decay-tau 2 --name xgb_tau2

Class balance (and optional recency) are applied as per-row sample weights
(XGBoost's scale_pos_weight only exists for binary tasks). Early stopping
watches plain (unweighted) validation log-loss: on validation it gave a
higher macro F1 than class-weighted log-loss (0.434 vs 0.426 with the
original settings, a tie with the regularised ones). Training and validation
log-loss are recorded every boosting round for the learning curve, on the
same unweighted basis. Test is scored once at the end.
"""
from __future__ import annotations

import argparse
import time

import joblib
import numpy as np
import pandas as pd

from models.xgboost_model import build_xgboost, select_features
from training import config as cfg
from training import evaluate, params as param_sets, seeds as seed_utils
from training.data import (
    TRAINED_DIR, ensure_output_dirs, file_size_mb, load_metadata, load_splits, targets,
)
from training.weights import sample_weights


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Train the XGBoost drought baseline")
    parser.add_argument("--name", default="xgboost", help="Output name for model and results files")
    parser.add_argument("--params", choices=("auto", "tuned", "default", "baseline", "spec"), default="auto")
    parser.add_argument("--seeds", type=int, nargs="+", default=[42])
    parser.add_argument("--class-weight", choices=("balanced", "none"), default=cfg.CLASS_WEIGHT)
    parser.add_argument("--time-decay-tau", type=float, default=cfg.TIME_DECAY_TAU_YEARS,
                        help="Recency weighting time constant in years (0 or omitted = off)")
    return parser.parse_args(argv)


def prepare(metadata, splits, class_weight, tau):
    features = select_features(metadata["features"])
    X = {s: df[features].astype("float32") for s, df in splits.items()}
    y = {s: targets(df) for s, df in splits.items()}
    # XGBoost needs labels 0..k-1: remap the classes present, pad back to 5 later.
    classes = np.unique(y["training"])
    remap = np.full(evaluate.N_CLASSES, -1)
    remap[classes] = np.arange(len(classes))
    w_train, cw = sample_weights(
        y["training"], splits["training"]["observation_date"], class_weight=class_weight,
        tau_years=tau, reference=pd.Timestamp(metadata["config"]["train_end"]),
    )
    val_known = np.isin(y["validation"], classes)
    w_val = np.vectorize(lambda c: cw.get(c, 1.0))(y["validation"][val_known]).astype("float32")
    return features, X, y, classes, remap, w_train, w_val, val_known, cw


def _best_iteration(model) -> int:
    try:
        return int(model.best_iteration)
    except AttributeError:
        return int(model.get_booster().num_boosted_rounds()) - 1


def fit_one(params, seed, X, y, remap, w_train, w_val, val_known, record_curve=True):
    model = build_xgboost(params, random_state=seed)
    # Early stopping uses the LAST eval set (validation), unweighted.
    eval_set = [(X["validation"][val_known], remap[y["validation"][val_known]])]
    if record_curve:
        eval_set = [(X["training"], remap[y["training"]])] + eval_set
    started = time.perf_counter()
    model.fit(X["training"], remap[y["training"]], sample_weight=w_train,
              eval_set=eval_set, verbose=200)
    return model, time.perf_counter() - started


def main(argv=None) -> None:
    args = parse_args(argv)
    ensure_output_dirs()
    metadata = load_metadata()
    splits = load_splits()
    set_name, params = param_sets.resolve("xgboost", args.params)
    features, X, y, classes, remap, w_train, w_val, val_known, cw = prepare(
        metadata, splits, args.class_weight, args.time_decay_tau)
    print(f"XGBoost [{args.name}] params={set_name} {params}")
    print(f"  {len(features)} features, {len(y['training']):,} training rows, classes {classes.tolist()}; "
          f"class weights ({args.class_weight}) {({k: round(v, 2) for k, v in cw.items()})}; "
          f"time decay tau = {args.time_decay_tau or 'off'}")

    runs, models, extras = {}, {}, {}
    for seed in args.seeds:
        print(f"\n--- seed {seed} ---")
        model, train_seconds = fit_one(params, seed, X, y, remap, w_train, w_val, val_known)
        # Without early stopping (the spec set keeps all trees) there is no
        # best_iteration; the number of trees fitted is the honest answer.
        best_it = _best_iteration(model)
        print(f"trained in {train_seconds:.1f}s, best iteration {best_it}")
        proba = {"training": evaluate.pad_proba(model.predict_proba(X["training"]), classes),
                 "validation": evaluate.pad_proba(model.predict_proba(X["validation"]), classes)}
        started = time.perf_counter()
        proba["test"] = evaluate.pad_proba(model.predict_proba(X["test"]), classes)
        infer_seconds = time.perf_counter() - started
        run_name = args.name if len(args.seeds) == 1 else f"{args.name}_seed{seed}"
        runs[seed] = evaluate.score_splits(run_name, y, proba, infer_seconds)
        curve = model.evals_result()
        extras[seed] = {
            "training_seconds": train_seconds,
            "best_iteration": _best_iteration(model),
            "learning_curve": {"metric": "mlogloss (unweighted)",
                               "training": curve["validation_0"]["mlogloss"],
                               "validation": curve["validation_1"]["mlogloss"]},
        }
        models[seed] = model

    best = seed_utils.pick_best(runs)
    if len(args.seeds) > 1:
        # Keep the best-on-validation seed under the plain name.
        for split in ("validation", "test"):
            evaluate.save_proba(args.name, split, evaluate.load_proba(f"{args.name}_seed{best}", split))
    model = models[best]
    importance = dict(sorted(
        zip(features, model.feature_importances_.astype(float).tolist()), key=lambda kv: -kv[1]
    ))
    model_path = TRAINED_DIR / f"{args.name}_model.pkl"
    joblib.dump({"model": model, "features": features, "classes": classes.tolist()}, model_path)
    report = evaluate.build_report(
        "XGBoost", runs[best],
        param_set=set_name,
        params=params,
        seed=best,
        seed_summary=seed_utils.summarize(runs),
        **extras[best],
        n_features=len(features),
        features=features,
        model_size_mb=file_size_mb(model_path),
        class_weight_mode=args.class_weight,
        class_weight={str(k): v for k, v in cw.items()},
        time_decay_tau_years=args.time_decay_tau,
        ndvi_component=metadata.get("ndvi_component"),
        feature_importance=importance,
    )
    print(f"\nkept seed {best}; saved {model_path} ({report['model_size_mb']} MB)\n"
          f"saved {evaluate.save_report(report, args.name)}")


if __name__ == "__main__":
    main()
