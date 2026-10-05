# packages/ml-pipeline/training/cv.py
"""Forward-chaining (expanding-window) cross-validation over years.

    python -m training.cv                       # XGBoost, 5 folds
    python -m training.cv --models xgboost lstm gru

Fold k trains on 2016 .. Y-1 and scores year Y, for Y = 2019 .. 2023. That
gives five folds, and the last one is the main train/validation split. Test
(2024 onward) is never used.

Why not stratified (random) k-fold: adjacent days of one district are nearly
identical, so random folds put near-copies of every held-out row in
training. That measures memorisation, not forecasting. Forward chaining is
the time-series version of k-fold: every fold forecasts a year the model
has not seen, using only earlier years.

Every fold re-runs the full preprocessing with its own cut-off, so clip
bounds, SPI gamma fits, climatologies and scalers are fitted on that fold's
training years only. Training length is fixed in advance (XGBoost: trees
from the main tuned fit; LSTM/GRU: best epoch from the main fit), so the
held-out year never steers training.

Writes results/after_fix/cv_results.json.
"""
from __future__ import annotations

import argparse
import json
import time
from dataclasses import replace
from datetime import date

import numpy as np
import pandas as pd

from preprocess.config import DEFAULT_INPUT, TARGET_COLUMN, PipelineConfig
from preprocess.load import load_observations
from preprocess.run import run_pipeline
from preprocess.sequence import build_sequences
from training import config as cfg
from training import evaluate, params as param_sets
from training.data import REPORT_DIR, RESULTS_DIR, load_metadata

FOLD_YEARS = (2019, 2020, 2021, 2022, 2023)
KEYS = ("accuracy", "f1_macro", "f1_weighted")


def _main_report(name: str) -> dict | None:
    path = RESULTS_DIR / f"{name}_metrics.json"
    return json.loads(path.read_text()) if path.exists() else None


def _persistence(frame: pd.DataFrame, fallback: int) -> dict:
    today = frame["drought_class"].astype("float64").fillna(fallback).to_numpy().astype(int)
    return evaluate.classification_metrics(frame[TARGET_COLUMN].to_numpy().astype(int),
                                           np.eye(evaluate.N_CLASSES)[today])


def _xgboost_fold(splits, metadata, n_trees: int, seed: int) -> tuple[dict, dict]:
    from training.train_xgboost import fit_one, prepare

    _, params = param_sets.resolve("xgboost", "auto")
    params = {**params, "n_estimators": n_trees, "early_stopping_rounds": None}
    _, X, y, classes, remap, w_train, w_val, val_known, _ = prepare(
        metadata, splits, cfg.CLASS_WEIGHT, cfg.TIME_DECAY_TAU_YEARS)
    model, _ = fit_one(params, seed, X, y, remap, w_train, w_val, val_known, record_curve=True)
    p_train = evaluate.pad_proba(model.predict_proba(X["training"]), classes)
    p_val = evaluate.pad_proba(model.predict_proba(X["validation"]), classes)
    return (evaluate.classification_metrics(y["training"], p_train),
            evaluate.classification_metrics(y["validation"], p_val))


def _recurrent_fold(kind, splits, metadata, features, epochs: int, stride: int, seed: int):
    from models.gru_model import build_gru
    from models.lstm_model import build_lstm
    from training.rnn import fit_recurrent, predict

    build = {"lstm": build_lstm, "gru": build_gru}[kind]
    _, params = param_sets.resolve(kind, "auto")
    params = {**params, "train_stride": stride}
    seqs = build_sequences(splits, features)
    model, _, _, _ = fit_recurrent(
        build, params, seqs, metadata, seed=seed, epochs=epochs, class_weight_mode=cfg.CLASS_WEIGHT,
        tau_years=cfg.TIME_DECAY_TAU_YEARS, verbose=0, early_stopping=False,
        train_dates=splits["training"]["observation_date"].to_numpy())
    ends = seqs.ends["training"][::stride]
    sub = type(seqs)(seqs.X_flat, {"training": ends}, {"training": seqs.targets["training"][::stride]},
                     seqs.features, seqs.mean, seqs.std, seqs.window)
    p_train = predict(model, sub, "training")
    p_val = predict(model, seqs, "validation")
    return (evaluate.classification_metrics(sub.targets["training"], p_train),
            evaluate.classification_metrics(seqs.targets["validation"], p_val))


def summarize(folds: list[dict]) -> dict:
    out = {}
    for split in ("training", "holdout"):
        for k in KEYS:
            vals = [f[split][k] for f in folds]
            out[f"{split}_{k}"] = {"mean": float(np.mean(vals)), "std": float(np.std(vals))}
    gaps = [f["training"]["f1_macro"] - f["holdout"]["f1_macro"] for f in folds]
    out["gap_f1_macro"] = {"mean": float(np.mean(gaps)), "std": float(np.std(gaps))}
    return out


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--models", nargs="+", default=["xgboost"], choices=("xgboost", "lstm", "gru"))
    parser.add_argument("--rnn-stride", type=int, default=4,
                        help="Training-window stride for LSTM/GRU folds (speed)")
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args(argv)

    main_meta = load_metadata()
    base_cfg = replace(PipelineConfig(), use_vci_for_ndvi=main_meta.get("ndvi_component") == "vci")
    print("loading observations ...")
    observations, _ = load_observations(DEFAULT_INPUT, log=lambda _m: None)

    out_path = REPORT_DIR / "cv_results.json"
    results = json.loads(out_path.read_text()) if out_path.exists() else {}
    results.setdefault("folds", {})
    results["method"] = ("forward-chaining by year: train 2016..Y-1, hold out Y, Y in "
                         f"{list(FOLD_YEARS)}; preprocessing refitted per fold; test never used")
    per_model: dict[str, list] = {m: [] for m in args.models}
    persistence = []

    for year in FOLD_YEARS:
        config = replace(base_cfg, train_end=date(year - 1, 12, 31), val_end=date(year, 12, 31))
        started = time.perf_counter()
        splits, meta = run_pipeline(observations, config, log=lambda _m: None)
        fallback = int(np.bincount(splits["training"][TARGET_COLUMN].astype(int)).argmax())
        persistence.append({"year": year, "holdout": _persistence(splits["validation"], fallback)})
        print(f"\nfold {year}: train {len(splits['training']):,} rows, holdout {len(splits['validation']):,} "
              f"(preprocessing {time.perf_counter() - started:.0f}s)")
        for model in args.models:
            started = time.perf_counter()
            if model == "xgboost":
                rep = _main_report("xgboost")
                n_trees = int(rep["best_iteration"]) + 1 if rep else 1000
                tr, ho = _xgboost_fold(splits, meta, n_trees, args.seed)
            else:
                rep = _main_report(model)
                epochs = int(rep["best_epoch"]) if rep else 8
                tr, ho = _recurrent_fold(model, splits, meta, main_meta["sequence"]["features"],
                                         epochs, args.rnn_stride, args.seed)
            per_model[model].append({"year": year, "training": tr, "holdout": ho})
            print(f"  {model:<8} train F1 macro {tr['f1_macro']:.4f}  holdout F1 macro {ho['f1_macro']:.4f}  "
                  f"weighted {ho['f1_weighted']:.4f}  ({time.perf_counter() - started:.0f}s)")

    for model, folds in per_model.items():
        results["folds"][model] = {"folds": folds, "summary": summarize(folds)}
    results["folds"]["persistence"] = {
        "folds": persistence,
        "summary": {f"holdout_{k}": {"mean": float(np.mean([f["holdout"][k] for f in persistence])),
                                     "std": float(np.std([f["holdout"][k] for f in persistence]))}
                    for k in KEYS},
    }
    out_path.write_text(json.dumps(results, indent=2))
    print(f"\nwrote {out_path}")
    for model, block in results["folds"].items():
        s = block["summary"]
        print(f"  {model:<11} holdout F1 macro {s['holdout_f1_macro']['mean']:.4f} ± "
              f"{s['holdout_f1_macro']['std']:.4f}")


if __name__ == "__main__":
    main()
