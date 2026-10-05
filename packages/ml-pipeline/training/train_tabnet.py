# packages/ml-pipeline/training/train_tabnet.py
"""Train TabNet on the tabular features.

    python -m training.train_tabnet [--seeds 42 43 44]

Missing values are filled with training medians. Class balance comes from a
class-weighted cross-entropy loss. Early stopping uses validation log-loss
(patience 10, best weights restored by pytorch-tabnet).
"""
from __future__ import annotations

import time
from pathlib import Path

import numpy as np

from models.tabnet_model import FIT, build_tabnet, fit_imputer, impute
from training import evaluate
from training.extended_common import TRAINED_DIR, TabularData, parse_args, run_seeds, timed_predict


def main(argv=None) -> None:
    import torch

    torch.set_num_threads(8)
    args = parse_args("Train TabNet", argv)
    data = TabularData()
    med = fit_imputer(data.X["training"])
    X = {s: impute(v, med) for s, v in data.X.items()}
    weights = torch.tensor([data.class_weight[int(c)] for c in data.classes], dtype=torch.float32)
    print(f"TabNet: {len(data.features)} features, {len(data.y['training']):,} rows; "
          f"class weights {dict(zip(data.classes.tolist(), np.round(weights.numpy(), 2).tolist()))}",
          flush=True)

    def train_one(seed):
        model = build_tabnet(seed)
        started = time.perf_counter()
        model.fit(
            X["training"], data.yk("training"),
            eval_set=[(X["validation"][data.val_known], data.yk("validation")[data.val_known])],
            eval_name=["val"], eval_metric=["logloss"],
            loss_fn=torch.nn.CrossEntropyLoss(weight=weights),
            drop_last=False, **FIT,
        )
        train_seconds = time.perf_counter() - started
        proba, infer = timed_predict(lambda A: evaluate.pad_proba(model.predict_proba(A), data.classes), X)
        h = model.history.history
        curve = {"metric": "loss (training: class-weighted CE; validation: unweighted log-loss)",
                 "training": [float(v) for v in h["loss"]],
                 "validation": [float(v) for v in h["val_logloss"]]}
        extra = {"epochs_run": len(h["loss"]), "best_epoch": int(model.best_epoch) + 1}
        return model, proba, data.y, infer, train_seconds, curve, extra

    def save(model, path: Path):
        model.save_model(str(path.with_suffix("")))  # pytorch-tabnet appends .zip

    run_seeds(
        "tabnet", "TabNet", train_one, seeds=args.seeds,
        model_path_for=lambda n: TRAINED_DIR / f"{n}_model.zip",
        save_model=save,
        extra={"family": "tabular-dl", "params": {"FIT": FIT, "lr": 0.02, "n_d": 32, "n_a": 32,
                                                  "n_steps": 5, "gamma": 1.5},
               "n_features": len(data.features), "features": data.features},
    )


if __name__ == "__main__":
    main()
