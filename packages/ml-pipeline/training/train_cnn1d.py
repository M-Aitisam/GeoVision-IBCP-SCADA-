# packages/ml-pipeline/training/train_cnn1d.py
"""Train the 1D CNN on the 30-day windows.

    python -m training.train_cnn1d [--seeds 42 43 44]

Batch 64, up to 50 epochs, early stopping on validation loss (patience 5,
best weights restored, learning rate halved on a plateau), balanced class
weights, every 2nd daily training window (as for the LSTM/GRU).
`train_sequence_model` is shared with the TCN script.
"""
from __future__ import annotations

import time
from typing import Callable

import numpy as np

from models.cnn1d_model import build_cnn1d
from training.data import load_metadata, load_sequences
from training.extended_common import TRAINED_DIR, parse_args, run_seeds

SEQ_PARAMS = dict(batch_size=64, patience=5, train_stride=2, learning_rate=1e-3, loss="crossentropy")


def train_sequence_model(name: str, label: str, build: Callable, argv=None, epochs: int = 50) -> dict:
    from training.rnn import fit_recurrent, predict

    args = parse_args(f"Train {label}", argv)
    metadata = load_metadata()
    seqs = load_sequences()
    y = {s: seqs.targets[s] for s in ("training", "validation", "test")}
    print(f"{label}: windows ({seqs.window}, {seqs.X_flat.shape[1]}), "
          f"{len(seqs.ends['training'][::SEQ_PARAMS['train_stride']]):,} training windows", flush=True)

    def train_one(seed):
        model, history, cw, train_seconds = fit_recurrent(
            build, SEQ_PARAMS, seqs, metadata, seed=seed, epochs=epochs,
            class_weight_mode="balanced", tau_years=None)
        h = history.history
        proba = {"training": predict(model, seqs, "training"), "validation": predict(model, seqs, "validation")}
        started = time.perf_counter()
        proba["test"] = predict(model, seqs, "test")
        infer = time.perf_counter() - started
        curve = {"metric": "loss (class-weighted)", "training": [float(v) for v in h["loss"]],
                 "validation": [float(v) for v in h["val_loss"]]}
        extra = {"epochs_run": len(h["loss"]), "best_epoch": int(np.argmin(h["val_loss"])) + 1,
                 "n_parameters": int(model.count_params())}
        return model, proba, y, infer, train_seconds, curve, extra

    return run_seeds(
        name, label, train_one, seeds=args.seeds,
        model_path_for=lambda n: TRAINED_DIR / f"{n}_model.keras",
        save_model=lambda m, p: m.save(p),
        extra={"family": "sequence", "params": SEQ_PARAMS, "window": seqs.window,
               "n_features": int(seqs.X_flat.shape[1]), "features": seqs.features},
    )


def main(argv=None) -> None:
    train_sequence_model("cnn1d", "1D CNN", build_cnn1d, argv)


if __name__ == "__main__":
    main()
