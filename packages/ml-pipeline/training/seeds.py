# packages/ml-pipeline/training/seeds.py
"""Multi-seed bookkeeping: mean ± std across seeds, and picking the kept run.

The run that is kept (saved as the model) is the seed with the best
validation macro F1, so test plays no part in the choice. The spread across
seeds goes into the report, so a lucky seed can't pass for a better model.
"""
from __future__ import annotations

import numpy as np

KEYS = ("accuracy", "f1_macro", "f1_weighted", "log_loss")
SPLITS = {"training": "training", "validation": "validation", "test": "test_uncalibrated",
          "test_calibrated": "test"}


def summarize(runs: dict[int, dict]) -> dict:
    out: dict = {"seeds": sorted(runs)}
    for label, key in SPLITS.items():
        for metric in KEYS:
            vals = [r[key][metric] for r in runs.values() if key in r and metric in r[key]]
            if vals:
                out[f"{label}_{metric}"] = {"mean": float(np.mean(vals)), "std": float(np.std(vals)),
                                            "values": [float(v) for v in vals]}
    return out


def pick_best(runs: dict[int, dict]) -> int:
    return max(runs, key=lambda s: runs[s]["validation"]["f1_macro"])
