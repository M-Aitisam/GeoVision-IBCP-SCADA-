# packages/ml-pipeline/training/extended_common.py
"""Shared harness for the extended model comparison (results/after_fix_extended/).

Every model sees the same data as the earlier models:
* the same chronological splits (train 2016-2022, val 2023, test 2024-2026),
* tabular models: the same feature list minus `year` (47 features; `year`
  only increases, so test years are outside anything seen in training),
* sequence models: the same 30-day windows (42 features),
* balanced class weights (training.weights), early stopping on validation,
  3 seeds (mean ± std; the kept model is the best seed on validation).

Metrics come from training.evaluate.score_splits, the same code used for the
earlier models, so the comparison is like for like. Only the output folder
differs: evaluate's RESULTS_DIR is pointed at results/after_fix_extended/
at import time. Neither evaluate.py nor results/after_fix/ is modified.
"""
from __future__ import annotations

import argparse
import time
from typing import Callable

import numpy as np
import pandas as pd

from preprocess.config import PACKAGE_DIR
from training import config as cfg, evaluate, seeds as seed_utils
from training.data import RESULTS_ROOT, TRAINED_DIR, file_size_mb, load_metadata, load_splits, targets
from training.weights import sample_weights

EXT_DIR = RESULTS_ROOT / "after_fix_extended"  # see training.data.RESULTS_SUBDIR
EXT_DIR.mkdir(parents=True, exist_ok=True)
evaluate.RESULTS_DIR = EXT_DIR  # redirect save_proba / save_report / load_proba
EXCLUDED_FEATURES = ("year",)


def parse_class_weights(text: str) -> dict[int, float]:
    """"0:20,1:1,2:1,3:5,4:1" -> {0: 20.0, 1: 1.0, 2: 1.0, 3: 5.0, 4: 1.0}."""
    try:
        pairs = (item.split(":") for item in text.split(",") if item.strip())
        return {int(k): float(v) for k, v in pairs}
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"expected 'class:weight,...', got {text!r}") from exc


def class_weight_setting(manual: dict[int, float] | None = None) -> str | dict[int, float]:
    """Manual weights if given (flag, then config.MANUAL_CLASS_WEIGHTS), else "balanced"."""
    if manual is not None:
        return manual
    return cfg.MANUAL_CLASS_WEIGHTS if cfg.MANUAL_CLASS_WEIGHTS is not None else "balanced"


def parse_args(description: str, argv=None, default_seeds=(42, 43, 44)) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--seeds", type=int, nargs="+", default=list(default_seeds))
    parser.add_argument("--class-weights", type=parse_class_weights, default=None,
                        help="manual class weights, e.g. 0:20,1:1,2:1,3:5,4:1 "
                             "(default: config.MANUAL_CLASS_WEIGHTS, else balanced)")
    parser.add_argument("--run-name", default=None,
                        help="name for the saved model and metrics (default: the model's own name)")
    return parser.parse_args(argv)


class TabularData:
    """The Parquet splits as float32 matrices, plus class weights (balanced unless manual)."""

    def __init__(self, class_weight: str | dict[int, float] = "balanced"):
        self.metadata = load_metadata()
        splits = load_splits()
        self.features = [f for f in self.metadata["features"] if f not in EXCLUDED_FEATURES]
        self.X = {s: df[self.features].to_numpy("float32") for s, df in splits.items()}
        self.y = {s: targets(df) for s, df in splits.items()}
        self.classes = np.unique(self.y["training"])
        self.remap = np.full(evaluate.N_CLASSES, -1)
        self.remap[self.classes] = np.arange(len(self.classes))
        self.w_train, self.class_weight = sample_weights(
            self.y["training"], splits["training"]["observation_date"], class_weight=class_weight,
            tau_years=None, reference=pd.Timestamp(self.metadata["config"]["train_end"]))
        # Validation rows whose class never occurs in training can't be scored by
        # a model that only knows the training classes (none here, but be safe).
        self.val_known = np.isin(self.y["validation"], self.classes)

    def yk(self, split: str) -> np.ndarray:
        """Labels remapped to 0..k-1 (the classes present in training)."""
        return self.remap[self.y[split]]


def run_seeds(name: str, label: str, train_one: Callable[[int], tuple], *, seeds, model_path_for,
              save_model: Callable, extra: dict | None = None) -> dict:
    """train_one(seed) -> (model, proba dict with training/validation/test, infer_seconds,
    train_seconds, learning_curve dict | None, run_extra dict)."""
    y = None
    runs, models, extras = {}, {}, {}
    for seed in seeds:
        print(f"\n--- {label} seed {seed} ---", flush=True)
        model, proba, y, infer_seconds, train_seconds, curve, run_extra = train_one(seed)
        run_name = name if len(seeds) == 1 else f"{name}_seed{seed}"
        runs[seed] = evaluate.score_splits(run_name, y, proba, infer_seconds)
        extras[seed] = {"training_seconds": train_seconds, "learning_curve": curve, **(run_extra or {})}
        models[seed] = model
        print(f"trained in {train_seconds:.1f}s", flush=True)
    best = seed_utils.pick_best(runs)
    if len(seeds) > 1:
        for split in ("validation", "test"):
            evaluate.save_proba(name, split, evaluate.load_proba(f"{name}_seed{best}", split))
    path = model_path_for(name)
    save_model(models[best], path)
    report = evaluate.build_report(
        label, runs[best], seed=best, seed_summary=seed_utils.summarize(runs),
        **extras[best], model_size_mb=file_size_mb(path), **(extra or {}))
    out = evaluate.save_report(report, name)
    r = runs[best]
    print(f"\n{label}: kept seed {best}; train F1 macro {r['training']['f1_macro']:.4f}, "
          f"val {r['validation']['f1_macro']:.4f}, test {r['test_uncalibrated']['f1_macro']:.4f} "
          f"(weighted {r['test_uncalibrated']['f1_weighted']:.4f}); saved {path} and {out}", flush=True)
    return report


def timed_predict(predict: Callable[[np.ndarray], np.ndarray], X: dict) -> tuple[dict, float]:
    proba = {"training": predict(X["training"]), "validation": predict(X["validation"])}
    started = time.perf_counter()
    proba["test"] = predict(X["test"])
    return proba, time.perf_counter() - started


__all__ = ["EXT_DIR", "TRAINED_DIR", "TabularData", "class_weight_setting", "parse_args", "run_seeds",
           "timed_predict"]
