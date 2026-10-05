# packages/ml-pipeline/training/params.py
"""Hyperparameter sets for each model: baseline, regularised default, tuned.

* ``baseline``: the original configuration (the task brief's LSTM spec and
  the first XGBoost settings). Kept so the overfitting diagnosis can compare
  before and after.
* ``default``: regularised settings to use before tuning has run.
* ``tuned``: results/after_fix/best_params_<model>.json, written by
  `python -m training.tune <model>`. Selected on validation (2023) only.

``resolve(kind, choice)`` with choice "auto" picks tuned when the file
exists and default otherwise. The scripts print which set they used.
"""
from __future__ import annotations

import json

from training.data import REPORT_DIR

XGBOOST = {
    "baseline": dict(
        n_estimators=1000, learning_rate=0.05, max_depth=6, min_child_weight=5,
        subsample=0.8, colsample_bytree=0.8, reg_alpha=0.0, reg_lambda=1.0, gamma=0.0,
        early_stopping_rounds=30,
    ),
    # The project specification exactly: 200 trees, depth 6, learning rate
    # 0.05, all 200 kept (no early stopping). Same regularisation as baseline.
    "spec": dict(
        n_estimators=200, learning_rate=0.05, max_depth=6, min_child_weight=5,
        subsample=0.8, colsample_bytree=0.8, reg_alpha=0.0, reg_lambda=1.0, gamma=0.0,
    ),
    "default": dict(
        n_estimators=4000, learning_rate=0.03, max_depth=5, min_child_weight=20,
        subsample=0.8, colsample_bytree=0.8, reg_alpha=0.1, reg_lambda=5.0, gamma=0.5,
        early_stopping_rounds=100,
    ),
}

# Recurrent models (LSTM and GRU share the search space).
RECURRENT_BASELINE = dict(
    units=[128, 64], dense_units=32, dropout=0.2, recurrent_dropout=0.0, l2=0.0,
    batch_norm=False, learning_rate=1e-3, batch_size=64, loss="crossentropy",
    patience=5, train_stride=2,
)
RECURRENT_DEFAULT = dict(
    units=[64, 32], dense_units=32, dropout=0.3, recurrent_dropout=0.1, l2=1e-4,
    batch_norm=True, learning_rate=1e-3, batch_size=128, loss="crossentropy",
    patience=3, train_stride=2,
)
RECURRENT = {"baseline": RECURRENT_BASELINE, "default": RECURRENT_DEFAULT}
SETS = {"xgboost": XGBOOST, "lstm": RECURRENT, "gru": RECURRENT}


def best_params_path(kind: str):
    return REPORT_DIR / f"best_params_{kind}.json"


def resolve(kind: str, choice: str = "auto") -> tuple[str, dict]:
    """Return (name of the set used, params)."""
    if choice in ("auto", "tuned"):
        path = best_params_path(kind)
        if path.exists():
            return "tuned", dict(json.loads(path.read_text())["params"])
        if choice == "tuned":
            raise FileNotFoundError(f"{path} not found. Run `python -m training.tune {kind}` first.")
        choice = "default"
    return choice, dict(SETS[kind][choice])
