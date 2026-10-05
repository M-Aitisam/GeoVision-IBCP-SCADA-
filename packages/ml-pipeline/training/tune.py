# packages/ml-pipeline/training/tune.py
"""Hyperparameter search with Optuna (TPE sampler). Selection uses validation only.

    python -m training.tune xgboost --trials 50
    python -m training.tune lstm --trials 20
    python -m training.tune gru --trials 12

Objective: validation macro F1 (plain argmax, class-balanced training),
minus an overfitting penalty. Any train - validation macro-F1 gap above
0.10 is subtracted, so a trial that wins validation only by memorising the
training years cannot be selected. Test data is never loaded.

Speed-ups that keep the search honest:
* XGBoost searches with learning_rate 0.1 on every 2nd training row
  (consecutive days are near-duplicates). The final model is refitted on all
  rows with learning_rate 0.03 and more trees. A lower rate with early
  stopping is at least as good, so the tree-shape parameters carry over.
* LSTM/GRU search on every 4th training window, at most 15 epochs, and
  stop early. Optuna's median pruner drops trials that trail the median
  after 3 epochs. The final model trains on every 2nd window for up to
  50 epochs.

Writes results/after_fix/best_params_<model>.json (read automatically by the
training scripts) and results/after_fix/tuning_<model>_trials.csv.
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone

import keras
import numpy as np
import optuna
from sklearn.metrics import f1_score

from training import params as param_sets
from training.data import REPORT_DIR, load_metadata, load_sequences, load_splits

SEARCH_SEED = 42
GAP_LIMIT = 0.10


def _score(trial: optuna.Trial, train_f1: float, val_f1: float) -> float:
    gap = train_f1 - val_f1
    trial.set_user_attr("train_f1_macro", train_f1)
    trial.set_user_attr("val_f1_macro", val_f1)
    trial.set_user_attr("gap_f1_macro", gap)
    return val_f1 - max(0.0, gap - GAP_LIMIT)


def _macro_f1(y, proba) -> float:
    return float(f1_score(y, proba.argmax(axis=1), labels=np.unique(y), average="macro", zero_division=0))


# --------------------------------------------------------------------- XGBoost
def tune_xgboost(n_trials: int) -> tuple[dict, optuna.Study]:
    from training.train_xgboost import fit_one, prepare
    from training import config as cfg

    metadata = load_metadata()
    splits = load_splits()
    splits.pop("test")  # never needed here
    features, X, y, classes, remap, w_train, w_val, val_known, _ = prepare(
        metadata, splits, cfg.CLASS_WEIGHT, cfg.TIME_DECAY_TAU_YEARS)
    sub = slice(None, None, 2)
    X_s = {"training": X["training"].iloc[sub], "validation": X["validation"]}
    y_s = {"training": y["training"][sub], "validation": y["validation"]}
    w_s = w_train[sub] / w_train[sub].mean()

    def objective(trial: optuna.Trial) -> float:
        params = dict(
            n_estimators=2000, learning_rate=0.1, early_stopping_rounds=50,
            max_depth=trial.suggest_int("max_depth", 3, 8),
            min_child_weight=trial.suggest_float("min_child_weight", 1, 100, log=True),
            subsample=trial.suggest_float("subsample", 0.5, 1.0),
            colsample_bytree=trial.suggest_float("colsample_bytree", 0.4, 1.0),
            reg_alpha=trial.suggest_float("reg_alpha", 1e-3, 10, log=True),
            reg_lambda=trial.suggest_float("reg_lambda", 0.1, 50, log=True),
            gamma=trial.suggest_float("gamma", 0.0, 5.0),
        )
        model, _ = fit_one(params, SEARCH_SEED, X_s, y_s, remap, w_s, w_val, val_known, record_curve=False)
        from training.evaluate import pad_proba
        p_val = pad_proba(model.predict_proba(X_s["validation"]), classes)
        p_tr = pad_proba(model.predict_proba(X_s["training"]), classes)
        trial.set_user_attr("best_iteration", int(model.best_iteration))
        return _score(trial, _macro_f1(y_s["training"], p_tr), _macro_f1(y_s["validation"], p_val))

    study = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=SEARCH_SEED))
    # Start from the two hand-written sets so the search can only improve on them.
    for start in ("baseline", "default"):
        p = param_sets.XGBOOST[start]
        study.enqueue_trial({k: p[k] for k in ("max_depth", "min_child_weight", "subsample",
                                               "colsample_bytree", "reg_lambda", "gamma")}
                            | {"reg_alpha": max(p["reg_alpha"], 1e-3)})
    study.optimize(objective, n_trials=n_trials)
    best = dict(study.best_params)
    best.update(n_estimators=6000, learning_rate=0.03, early_stopping_rounds=150)
    return best, study


# --------------------------------------------------------------- LSTM / GRU
class _EpochF1(keras.callbacks.Callback):
    """Reports validation macro F1 after each epoch for pruning."""

    def __init__(self, trial, seqs):
        super().__init__()
        self.trial, self.seqs = trial, seqs
        self.scores: list[float] = []

    def on_epoch_end(self, epoch, logs=None):
        from training.rnn import predict
        f1 = _macro_f1(self.seqs.targets["validation"], predict(self.model, self.seqs, "validation"))
        self.scores.append(f1)
        self.trial.report(f1, epoch)
        if self.trial.should_prune():
            self.model.stop_training = True
            raise optuna.TrialPruned()


def tune_recurrent(kind: str, n_trials: int, max_epochs: int = 15,
                   stride: int = 4) -> tuple[dict, optuna.Study]:
    from models.gru_model import build_gru
    from models.lstm_model import build_lstm
    from training import config as cfg
    from training.rnn import fit_recurrent, predict

    build = {"lstm": build_lstm, "gru": build_gru}[kind]
    metadata = load_metadata()
    seqs = load_sequences()
    widths = {"small": [32, 16], "medium": [64, 32], "large": [128, 64]}

    def objective(trial: optuna.Trial) -> float:
        params = dict(
            units=widths[trial.suggest_categorical("width", list(widths))],
            dense_units=trial.suggest_categorical("dense_units", [16, 32]),
            dropout=trial.suggest_float("dropout", 0.2, 0.5),
            recurrent_dropout=trial.suggest_categorical("recurrent_dropout", [0.0, 0.1, 0.2]),
            l2=trial.suggest_categorical("l2", [0.0, 1e-5, 1e-4, 1e-3]),
            batch_norm=trial.suggest_categorical("batch_norm", [False, True]),
            learning_rate=trial.suggest_float("learning_rate", 3e-4, 3e-3, log=True),
            batch_size=trial.suggest_categorical("batch_size", [64, 128, 256]),
            loss=trial.suggest_categorical("loss", ["crossentropy", "focal"]),
            patience=3,
            train_stride=stride,
        )
        cb = _EpochF1(trial, seqs)
        started = time.perf_counter()
        model, history, _, _ = fit_recurrent(
            build, params, seqs, metadata, seed=SEARCH_SEED, epochs=max_epochs,
            class_weight_mode=cfg.CLASS_WEIGHT, tau_years=cfg.TIME_DECAY_TAU_YEARS,
            extra_callbacks=[cb], verbose=0)
        f1 = _macro_f1(seqs.targets["validation"], predict(model, seqs, "validation"))
        train_view = type(seqs)(seqs.X_flat, {"training": seqs.ends["training"][::stride]},
                                {"training": seqs.targets["training"][::stride]},
                                seqs.features, seqs.mean, seqs.std, seqs.window)
        train_f1 = _macro_f1(train_view.targets["training"], predict(model, train_view, "training"))
        trial.set_user_attr("epochs_run", len(history.history["loss"]))
        trial.set_user_attr("best_epoch", int(np.argmin(history.history["val_loss"])) + 1)
        trial.set_user_attr("seconds", round(time.perf_counter() - started, 1))
        score = _score(trial, train_f1, f1)
        print(f"trial {trial.number}: val macro F1 {f1:.4f} train {train_f1:.4f} score {score:.4f} "
              f"{trial.params}", flush=True)
        return score

    study = optuna.create_study(
        direction="maximize", sampler=optuna.samplers.TPESampler(seed=SEARCH_SEED),
        pruner=optuna.pruners.MedianPruner(n_startup_trials=4, n_warmup_steps=3))
    base = param_sets.RECURRENT_BASELINE
    study.enqueue_trial({"width": "large", "dense_units": base["dense_units"], "dropout": base["dropout"],
                         "recurrent_dropout": 0.0, "l2": 0.0, "batch_norm": False,
                         "learning_rate": base["learning_rate"], "batch_size": 64, "loss": "crossentropy"})
    study.optimize(objective, n_trials=n_trials, catch=(MemoryError,))
    bp = study.best_params
    best = dict(
        units=widths[bp["width"]], dense_units=bp["dense_units"], dropout=bp["dropout"],
        recurrent_dropout=bp["recurrent_dropout"], l2=bp["l2"], batch_norm=bp["batch_norm"],
        learning_rate=bp["learning_rate"], batch_size=bp["batch_size"], loss=bp["loss"],
        patience=3, train_stride=2,
    )
    return best, study


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model", choices=("xgboost", "lstm", "gru"))
    parser.add_argument("--trials", type=int, default=None)
    parser.add_argument("--epochs", type=int, default=15, help="LSTM/GRU: max epochs per trial")
    parser.add_argument("--stride", type=int, default=4, help="LSTM/GRU: training-window stride per trial")
    args = parser.parse_args(argv)
    n_trials = args.trials or {"xgboost": 50, "lstm": 20, "gru": 12}[args.model]
    optuna.logging.set_verbosity(optuna.logging.WARNING)
    REPORT_DIR.mkdir(parents=True, exist_ok=True)

    started = time.perf_counter()
    if args.model == "xgboost":
        best, study = tune_xgboost(n_trials)
    else:
        best, study = tune_recurrent(args.model, n_trials, args.epochs, args.stride)
    trials = study.trials_dataframe()
    trials.to_csv(REPORT_DIR / f"tuning_{args.model}_trials.csv", index=False)
    complete = trials[trials["state"] == "COMPLETE"]
    out = {
        "model": args.model,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "objective": (f"validation macro F1 (argmax) minus max(0, train-val gap - {GAP_LIMIT}); "
                      "class-balanced training; test never used"),
        "n_trials": len(trials),
        "n_complete": int(len(complete)),
        "n_pruned": int((trials["state"] == "PRUNED").sum()),
        "best_trial": study.best_trial.number,
        "best_value": study.best_value,
        "best_trial_attrs": study.best_trial.user_attrs,
        "first_trial_value": float(complete.iloc[0]["value"]) if len(complete) else None,
        "search_seconds": round(time.perf_counter() - started, 1),
        "params": best,
    }
    path = param_sets.best_params_path(args.model)
    path.write_text(json.dumps(out, indent=2, default=float))
    print(f"\nbest score {study.best_value:.4f} (trial {study.best_trial.number}, "
          f"{study.best_trial.user_attrs}); "
          f"wrote {path}")


if __name__ == "__main__":
    main()
