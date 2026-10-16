# packages/ml-pipeline/training/train_lightgbm.py
"""Train LightGBM (boosted trees) on the tabular features.

    python -m training.train_lightgbm [--seeds 42 43 44]

Balanced per-row class weights. Early stopping after 50 rounds without
improvement in validation multi-class log-loss. Training and validation
log-loss are recorded every round for the learning curve.
`train_lgbm_family` is shared with the Random Forest and ExtraTrees scripts.
"""
from __future__ import annotations

import time
from typing import Callable

import joblib
import lightgbm as lgb

from models.lightgbm_model import EARLY_STOPPING_ROUNDS, build_lightgbm
from training import evaluate
from training.extended_common import TRAINED_DIR, TabularData, parse_args, run_seeds, timed_predict


def train_lgbm_family(name: str, label: str, build: Callable[[int, TabularData], object],
                      early_stopping: bool, argv=None) -> dict:
    args = parse_args(f"Train {label}", argv)
    data = TabularData()
    print(f"{label}: {len(data.features)} features, {len(data.y['training']):,} training rows, "
          f"classes {data.classes.tolist()}", flush=True)

    def train_one(seed):
        model = build(seed, data)
        X_tr, y_tr = data.X["training"], data.yk("training")
        X_va, y_va = data.X["validation"][data.val_known], data.yk("validation")[data.val_known]
        callbacks = [lgb.log_evaluation(100)]
        if early_stopping:
            callbacks.append(lgb.early_stopping(EARLY_STOPPING_ROUNDS, first_metric_only=True, verbose=True))
        started = time.perf_counter()
        model.fit(X_tr, y_tr, sample_weight=data.w_train,
                  eval_set=[(X_tr, y_tr), (X_va, y_va)], eval_names=["training", "validation"],
                  eval_metric="multi_logloss", callbacks=callbacks)
        train_seconds = time.perf_counter() - started
        proba, infer = timed_predict(lambda X: evaluate.pad_proba(model.predict_proba(X), data.classes), data.X)
        hist = model.evals_result_
        curve = {"metric": "multi_logloss (unweighted)",
                 "training": [float(v) for v in hist["training"]["multi_logloss"]],
                 "validation": [float(v) for v in hist["validation"]["multi_logloss"]]}
        best_it = getattr(model, "best_iteration_", None) or len(curve["validation"])
        return model, proba, data.y, infer, train_seconds, curve, {"best_iteration": int(best_it)}

    return run_seeds(
        name, label, train_one, seeds=args.seeds,
        model_path_for=lambda n: TRAINED_DIR / f"{n}_model.pkl",
        save_model=lambda m, p: joblib.dump({"model": m, "features": data.features,
                                             "classes": data.classes.tolist()}, p),
        extra={"family": "tree", "params": build(0, data).get_params(), "n_features": len(data.features),
               "features": data.features},
    )


def main(argv=None) -> None:
    train_lgbm_family("lightgbm", "LightGBM", lambda seed, d: build_lightgbm(seed), True, argv)


if __name__ == "__main__":
    main()
