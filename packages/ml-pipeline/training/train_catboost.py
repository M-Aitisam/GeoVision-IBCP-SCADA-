# packages/ml-pipeline/training/train_catboost.py
"""Train CatBoost on the tabular features.

    python -m training.train_catboost [--seeds 42 43 44]

Balanced per-row class weights. Early stopping after 50 rounds without
improvement in validation macro F1, keeping the best iteration. Multi-class
log-loss on training and validation is recorded for the learning curve.
"""
from __future__ import annotations

import time

from catboost import Pool

from models.catboost_model import PARAMS, build_catboost
from training import evaluate
from training.extended_common import TRAINED_DIR, TabularData, parse_args, run_seeds, timed_predict


def main(argv=None) -> None:
    import argparse

    pre = argparse.ArgumentParser(add_help=False)
    # Early-stopping metric. Macro F1 (the default) is unstable when the
    # validation window holds only a handful of rows of some classes; log-loss
    # ("MultiClass") is the stable alternative and is recorded in the metrics.
    pre.add_argument("--eval-metric", default=PARAMS["eval_metric"])
    known, rest = pre.parse_known_args(argv)
    args = parse_args("Train CatBoost", rest)
    overrides = {} if known.eval_metric == PARAMS["eval_metric"] else {"eval_metric": known.eval_metric}
    data = TabularData()
    train_pool = Pool(data.X["training"], data.yk("training"), weight=data.w_train)
    val_pool = Pool(data.X["validation"][data.val_known], data.yk("validation")[data.val_known])
    print(f"CatBoost: {len(data.features)} features, {len(data.y['training']):,} training rows", flush=True)

    def train_one(seed):
        model = build_catboost(seed, **overrides)
        started = time.perf_counter()
        model.fit(train_pool, eval_set=val_pool)
        train_seconds = time.perf_counter() - started
        proba, infer = timed_predict(lambda X: evaluate.pad_proba(model.predict_proba(X), data.classes), data.X)
        hist = model.get_evals_result()
        curve = {"metric": "MultiClass log-loss (training: class-weighted; validation: unweighted)",
                 "training": [float(v) for v in hist["learn"]["MultiClass"]],
                 "validation": [float(v) for v in hist["validation"]["MultiClass"]],
                 "validation_macro_f1": [float(v) for v in hist["validation"].get("TotalF1:average=Macro", [])]}
        return model, proba, data.y, infer, train_seconds, curve, {"best_iteration": int(model.get_best_iteration())}

    run_seeds(
        "catboost", "CatBoost", train_one, seeds=args.seeds,
        model_path_for=lambda n: TRAINED_DIR / f"{n}_model.cbm",
        save_model=lambda m, p: m.save_model(str(p)),
        extra={"family": "tree", "params": {**PARAMS, **overrides},
               "n_features": len(data.features), "features": data.features},
    )


if __name__ == "__main__":
    main()
