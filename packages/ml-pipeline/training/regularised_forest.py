# packages/ml-pipeline/training/regularised_forest.py
"""Regularised Random Forest / ExtraTrees: settings picked on validation to stay under the 0.10 gap.

    python -m training.regularised_forest random_forest
    python -m training.regularised_forest extratrees

The requested forest settings (max_depth 10, min 10 rows per leaf) still
memorise the rare Normal/Severe episodes: leaves of 10 rows can isolate a
single district-fortnight. This script searches a small grid of larger
leaves and shallower trees with one seed. It keeps the setting with the best
validation weighted F1 among those whose train - validation macro-F1 gap is
below 0.10 (or the smallest gap, if none qualifies), then trains it with 3
seeds as `<model>_reg`. Test is not used.

Writes results/after_fix_extended/best_params_<model>_reg.json.
"""
from __future__ import annotations

import argparse
import itertools
import json

import numpy as np
from sklearn.metrics import f1_score

from models.lightgbm_model import build_extratrees, build_random_forest
from training import evaluate
from training.extended_common import EXT_DIR, TabularData
from training.train_lightgbm import train_lgbm_family

GRID = {"max_depth": [6, 8], "min_child_samples": [200, 1000]}
GAP = 0.10
BUILDERS = {"random_forest": build_random_forest, "extratrees": build_extratrees}
LABELS = {"random_forest": "Random Forest (regularised)", "extratrees": "ExtraTrees (regularised)"}


def _f1(y, p, average):
    return float(f1_score(y, p.argmax(1), labels=np.unique(y), average=average, zero_division=0))


def search(kind: str) -> dict:
    data = TabularData()
    build = BUILDERS[kind]
    trials = []
    for depth, leaf in itertools.product(GRID["max_depth"], GRID["min_child_samples"]):
        m = build(42, len(data.features), max_depth=depth, min_child_samples=leaf)
        m.fit(data.X["training"], data.yk("training"), sample_weight=data.w_train)
        p_tr = evaluate.pad_proba(m.predict_proba(data.X["training"]), data.classes)
        p_va = evaluate.pad_proba(m.predict_proba(data.X["validation"]), data.classes)
        t = {"max_depth": depth, "min_child_samples": leaf,
             "train_f1_macro": _f1(data.y["training"], p_tr, "macro"),
             "val_f1_macro": _f1(data.y["validation"], p_va, "macro"),
             "val_f1_weighted": _f1(data.y["validation"], p_va, "weighted")}
        t["gap"] = t["train_f1_macro"] - t["val_f1_macro"]
        trials.append(t)
        print(f"depth {depth} leaf {leaf}: train {t['train_f1_macro']:.4f} val {t['val_f1_macro']:.4f} "
              f"(weighted {t['val_f1_weighted']:.4f}) gap {t['gap']:+.4f}", flush=True)
    ok = [t for t in trials if t["gap"] < GAP]
    best = max(ok, key=lambda t: t["val_f1_weighted"]) if ok else min(trials, key=lambda t: t["gap"])
    out = {"model": f"{kind}_reg", "rule": f"best validation weighted F1 with train-val macro gap < {GAP} "
                                         "(else smallest gap); test not used",
           "trials": trials, "params": {"max_depth": best["max_depth"],
                                        "min_child_samples": best["min_child_samples"]}}
    (EXT_DIR / f"best_params_{kind}_reg.json").write_text(json.dumps(out, indent=2))
    print(f"chosen {out['params']}", flush=True)
    return out["params"]


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("kind", choices=list(BUILDERS))
    parser.add_argument("--seeds", type=int, nargs="+", default=[42, 43, 44])
    args = parser.parse_args(argv)
    params = search(args.kind)
    build = BUILDERS[args.kind]
    train_lgbm_family(f"{args.kind}_reg", LABELS[args.kind],
                      lambda seed, d: build(seed, len(d.features), **params), False,
                      ["--seeds", *map(str, args.seeds)])


if __name__ == "__main__":
    main()
