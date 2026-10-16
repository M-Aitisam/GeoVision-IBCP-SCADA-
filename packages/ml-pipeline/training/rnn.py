# packages/ml-pipeline/training/rnn.py
"""Shared training loop for the recurrent models (LSTM, GRU).

Windows are gathered from the compact sequence store one batch at a time
(see preprocess/sequence.py), so memory stays at one batch rather than
the full ~1.6 GB window tensor.

Hyperparameters come from training/params.py: tuned (best_params_<model>.json)
if present, else the regularised default, or `--params baseline` for the
original spec. Every set uses early stopping on validation loss (best
weights restored) and halves the learning rate on a plateau. Balanced class
weights (and optional recency weights) are applied as per-sample weights.
Validation uses the same class weights, so the early-stopping loss measures
the same objective as training.
"""
from __future__ import annotations

import argparse
import math
import time
from typing import Callable

import keras
import numpy as np
import pandas as pd

from models.losses import make_loss
from preprocess.sequence import SequenceData, gather_windows
from training import config as cfg
from training import evaluate, params as param_sets, seeds as seed_utils
from training.data import (
    PROCESSED_DIR, TRAINED_DIR, ensure_output_dirs, file_size_mb, load_metadata, load_sequences,
)
from training.weights import sample_weights

# Keys of a recurrent param set that go to the model builder.
BUILD_KEYS = ("units", "dense_units", "dropout", "recurrent_dropout", "l2", "batch_norm", "learning_rate")


class WindowBatches(keras.utils.PyDataset):
    """Yields (windows, labels[, sample_weights]) batches built on the fly."""

    def __init__(self, X_flat, ends, window, batch_size, y=None, sample_weight=None,
                 shuffle=False, seed=42, **kwargs):
        super().__init__(**kwargs)
        self.X_flat, self.ends, self.window = X_flat, ends, window
        self.batch_size, self.y, self.sample_weight = batch_size, y, sample_weight
        self.shuffle = shuffle
        self.rng = np.random.default_rng(seed)
        self.order = np.arange(len(ends))
        if shuffle:
            self.rng.shuffle(self.order)

    def __len__(self) -> int:
        return math.ceil(len(self.ends) / self.batch_size)

    def __getitem__(self, i):
        idx = self.order[i * self.batch_size:(i + 1) * self.batch_size]
        x = gather_windows(self.X_flat, self.ends[idx], self.window)
        if self.y is None:
            return x
        if self.sample_weight is None:
            return x, self.y[idx]
        return x, self.y[idx], self.sample_weight[idx]

    def on_epoch_end(self) -> None:
        if self.shuffle:
            self.rng.shuffle(self.order)


def predict(model: keras.Model, seqs: SequenceData, split: str) -> np.ndarray:
    data = WindowBatches(seqs.X_flat, seqs.ends[split], seqs.window, 2048)
    return model.predict(data, verbose=0).astype("float64")


def fit_recurrent(build: Callable[..., keras.Model], params: dict, seqs: SequenceData,
                  metadata: dict, *, seed: int, epochs: int, class_weight_mode: str,
                  tau_years: float | None, extra_callbacks=(), verbose: int = 2,
                  train_dates=None, early_stopping: bool = True):
    """Train one model. Returns (model, history, class_weight_map, seconds).

    early_stopping=False trains for exactly `epochs` (used by cross-validation,
    where the held-out fold must not steer training).
    """
    keras.backend.clear_session()
    keras.utils.set_random_seed(seed)
    stride = int(params.get("train_stride", 1))
    train_ends = seqs.ends["training"][::stride]
    y_train = seqs.targets["training"][::stride]
    # Sequence rows follow the Parquet row order, so dates line up 1:1.
    if train_dates is None:
        train_dates = pd.read_parquet(PROCESSED_DIR / "training_data.parquet",
                                      columns=["observation_date"])["observation_date"].to_numpy()
    train_dates = np.asarray(train_dates)[::stride]
    sw, cw = sample_weights(y_train, train_dates, class_weight=class_weight_mode, tau_years=tau_years,
                            reference=pd.Timestamp(metadata["config"]["train_end"]))
    y_val = seqs.targets["validation"]
    val_w = np.vectorize(lambda c: cw.get(c, 1.0))(y_val).astype("float32")

    model = build(timesteps=seqs.window, n_features=seqs.X_flat.shape[1],
                  loss=make_loss(params.get("loss", "crossentropy"), params.get("focal_gamma", cfg.FOCAL_GAMMA)),
                  **{k: params[k] for k in BUILD_KEYS if k in params})
    train_data = WindowBatches(seqs.X_flat, train_ends, seqs.window, int(params["batch_size"]),
                               y=y_train, sample_weight=sw, shuffle=True, seed=seed)
    val_data = WindowBatches(seqs.X_flat, seqs.ends["validation"], seqs.window, 1024,
                             y=y_val, sample_weight=val_w)
    patience = int(params.get("patience", 3))
    callbacks = [*extra_callbacks]
    if early_stopping:
        callbacks += [
            keras.callbacks.EarlyStopping(monitor="val_loss", patience=patience,
                                          restore_best_weights=True, verbose=1),
            keras.callbacks.ReduceLROnPlateau(monitor="val_loss", factor=0.5,
                                              patience=max(1, patience - 2), min_lr=1e-5, verbose=1),
        ]
    started = time.perf_counter()
    history = model.fit(train_data, validation_data=val_data, epochs=epochs,
                        callbacks=callbacks, verbose=verbose)
    return model, history, cw, time.perf_counter() - started


def parse_args(description: str, argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--params", choices=("auto", "tuned", "default", "baseline"), default="auto")
    parser.add_argument("--epochs", type=int, default=50)
    parser.add_argument("--seeds", type=int, nargs="+", default=[42])
    parser.add_argument("--train-stride", type=int, default=None,
                        help="Override the param set's stride (every k-th training window)")
    parser.add_argument("--loss", choices=("crossentropy", "focal"), default=None,
                        help="Override the param set's loss")
    parser.add_argument("--class-weight", choices=("balanced", "none"), default=cfg.CLASS_WEIGHT)
    parser.add_argument("--time-decay-tau", type=float, default=cfg.TIME_DECAY_TAU_YEARS,
                        help="Recency weighting time constant in years (0 or omitted = off)")
    parser.add_argument("--name", default=None, help="Output name (default: lstm / gru)")
    return parser.parse_args(argv)


def train_recurrent(name: str, label: str, build: Callable[..., keras.Model], argv=None) -> None:
    args = parse_args(f"Train the {label} drought model", argv)
    kind = name
    name = args.name or name
    ensure_output_dirs()
    metadata = load_metadata()
    seqs = load_sequences()
    set_name, params = param_sets.resolve(kind, args.params)
    if args.train_stride:
        params["train_stride"] = args.train_stride
    if args.loss:
        params["loss"] = args.loss
    print(f"{label} [{name}] params={set_name} {params}")
    print(f"  windows ({seqs.window}, {seqs.X_flat.shape[1]}); "
          f"{len(seqs.ends['training'][::int(params['train_stride'])]):,} training windows; "
          f"time decay tau = {args.time_decay_tau or 'off'}")

    y = {s: seqs.targets[s] for s in ("training", "validation", "test")}
    runs, models, extras = {}, {}, {}
    for seed in args.seeds:
        print(f"\n--- seed {seed} ---")
        model, history, cw, train_seconds = fit_recurrent(
            build, params, seqs, metadata, seed=seed, epochs=args.epochs,
            class_weight_mode=args.class_weight, tau_years=args.time_decay_tau)
        h = history.history
        best_epoch = int(np.argmin(h["val_loss"])) + 1
        print(f"trained in {train_seconds:.1f}s ({len(h['loss'])} epochs, best {best_epoch})")
        proba = {"training": predict(model, seqs, "training"), "validation": predict(model, seqs, "validation")}
        started = time.perf_counter()
        proba["test"] = predict(model, seqs, "test")
        infer_seconds = time.perf_counter() - started
        run_name = name if len(args.seeds) == 1 else f"{name}_seed{seed}"
        runs[seed] = evaluate.score_splits(run_name, y, proba, infer_seconds)
        extras[seed] = {
            "training_seconds": train_seconds,
            "epochs_run": len(h["loss"]),
            "best_epoch": best_epoch,
            "class_weight": {str(k): v for k, v in cw.items()},
            "learning_curve": {"metric": "loss (class-weighted)",
                               "training": [float(v) for v in h["loss"]],
                               "validation": [float(v) for v in h["val_loss"]]},
            "history": {k: [float(v) for v in vals] for k, vals in h.items()},
        }
        models[seed] = model

    best = seed_utils.pick_best(runs)
    if len(args.seeds) > 1:
        for split in ("validation", "test"):
            evaluate.save_proba(name, split, evaluate.load_proba(f"{name}_seed{best}", split))
    model = models[best]
    model_path = TRAINED_DIR / f"{name}_model.keras"
    model.save(model_path)
    report = evaluate.build_report(
        label, runs[best],
        param_set=set_name,
        params=params,
        seed=best,
        seed_summary=seed_utils.summarize(runs),
        **extras[best],
        n_parameters=int(model.count_params()),
        model_size_mb=file_size_mb(model_path),
        window=seqs.window,
        n_features=int(seqs.X_flat.shape[1]),
        features=seqs.features,
        train_stride=int(params["train_stride"]),
        loss=params.get("loss", "crossentropy"),
        class_weight_mode=args.class_weight,
        time_decay_tau_years=args.time_decay_tau,
        ndvi_component=metadata.get("ndvi_component"),
    )
    print(f"\nkept seed {best}; saved {model_path} ({report['model_size_mb']} MB)\n"
          f"saved {evaluate.save_report(report, name)}")
