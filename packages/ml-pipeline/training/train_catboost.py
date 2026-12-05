# packages/ml-pipeline/training/train_catboost.py
"""Train CatBoost on the tabular features.

    python -m training.train_catboost [--seeds 42 43 44]
    python -m training.train_catboost --class-weights 0:20,1:1,2:1,3:5,4:1 --run-name catboost_cw_n20

Per-row class weights: balanced by default, or manual (--class-weights, or
training/config.py MANUAL_CLASS_WEIGHTS). Use --run-name with manual weights
so the default "catboost" model and metrics are not overwritten. Early stopping after 50 rounds without
improvement in validation macro F1, keeping the best iteration. Multi-class
log-loss on training and validation is recorded for the learning curve.
"""
from __future__ import annotations

import time

from catboost import Pool

from models.catboost_model import PARAMS, build_catboost
from training import evaluate
from training.extended_common import (TRAINED_DIR, TabularData, class_weight_setting, parse_args, run_seeds,
                                      timed_predict)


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
    weighting = class_weight_setting(args.class_weights)
    name = args.run_name or "catboost"
    data = TabularData(class_weight=weighting)
    train_pool = Pool(data.X["training"], data.yk("training"), weight=data.w_train)
    val_pool = Pool(data.X["validation"][data.val_known], data.yk("validation")[data.val_known])
    print(f"CatBoost: {len(data.features)} features, {len(data.y['training']):,} training rows; "
          f"class weights {weighting if isinstance(weighting, str) else 'manual'} -> "
          f"{ {k: round(v, 3) for k, v in data.class_weight.items()} }", flush=True)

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
        name, "CatBoost", train_one, seeds=args.seeds,
        model_path_for=lambda n: TRAINED_DIR / f"{n}_model.cbm",
        save_model=lambda m, p: m.save_model(str(p)),
        extra={"family": "tree", "params": {**PARAMS, **overrides},
               "class_weighting": weighting if isinstance(weighting, str) else "manual",
               "class_weights": {str(k): v for k, v in data.class_weight.items()},
               "n_features": len(data.features), "features": data.features},
    )


if __name__ == "__main__":
    main()
