# packages/ml-pipeline/training/evaluate.py
"""Metrics shared by every model, so the comparison is like for like.

Macro averages are taken over the classes present in the evaluated split's
ground truth. With the backend NDVI scaling (--no-vci), Extreme never
occurs, and counting it would add a fixed 0.0 to every macro average. With
VCI all five classes occur, so this rule changes nothing. The full 5x5
confusion matrix is always reported.

Post-hoc calibration (score_splits), all fitted on validation only:
temperature scaling, then per-class decision offsets. The offsets are
applied only if they pass a held-out check across validation districts.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    precision_recall_fscore_support,
    roc_auc_score,
)

from preprocess.target import CLASS_NAMES
from training import config as cfg
from training.data import RESULTS_DIR

N_CLASSES = len(CLASS_NAMES)


def pad_proba(proba: np.ndarray, classes: np.ndarray) -> np.ndarray:
    """Expand an (n, k) probability matrix for `classes` to all 5 classes."""
    full = np.zeros((len(proba), N_CLASSES), dtype="float64")
    full[:, classes] = proba
    return full


def classification_metrics(y_true: np.ndarray, proba: np.ndarray) -> dict:
    y_pred = proba.argmax(axis=1)
    present = np.unique(y_true)
    p, r, f, support = precision_recall_fscore_support(
        y_true, y_pred, labels=range(N_CLASSES), zero_division=0
    )
    roc = {}
    for c in present:
        positives = y_true == c
        if positives.all():
            continue
        roc[CLASS_NAMES[c]] = float(roc_auc_score(positives, proba[:, c]))
    return {
        "n_samples": int(len(y_true)),
        "log_loss": nll(y_true, proba),
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "f1_macro": float(f1_score(y_true, y_pred, labels=present, average="macro", zero_division=0)),
        "f1_weighted": float(f1_score(y_true, y_pred, labels=present, average="weighted", zero_division=0)),
        "precision_macro": float(np.mean(p[present])),
        "recall_macro": float(np.mean(r[present])),
        "precision_weighted": float(np.average(p[present], weights=support[present])),
        "recall_weighted": float(np.average(r[present], weights=support[present])),
        "roc_auc_per_class": roc,
        "roc_auc_macro": float(np.mean(list(roc.values()))) if roc else None,
        "per_class": {
            CLASS_NAMES[c]: {
                "precision": float(p[c]), "recall": float(r[c]),
                "f1": float(f[c]), "support": int(support[c]),
            }
            for c in range(N_CLASSES)
        },
        "confusion_matrix": confusion_matrix(y_true, y_pred, labels=range(N_CLASSES)).tolist(),
        "labels_in_macro": [CLASS_NAMES[c] for c in present],
    }


def timed_metrics(y_true: np.ndarray, proba: np.ndarray, infer_seconds: float) -> dict:
    metrics = classification_metrics(y_true, proba)
    metrics["inference_seconds"] = infer_seconds
    metrics["inference_ms_per_1k"] = 1e6 * infer_seconds / max(len(proba), 1)
    return metrics


def apply_bias(proba: np.ndarray, bias: np.ndarray) -> np.ndarray:
    """Shift each class's log-probability by `bias` and renormalise."""
    logits = np.log(np.clip(proba, 1e-12, 1.0)) + bias
    logits -= logits.max(axis=1, keepdims=True)
    out = np.exp(logits)
    return out / out.sum(axis=1, keepdims=True)


def fit_class_bias(proba: np.ndarray, y_true: np.ndarray, rounds: int = 3) -> np.ndarray:
    """Per-class decision offsets that maximise macro F1 on validation.

    Argmax picks the most likely class, which under-calls rare classes
    (Normal, Severe). This coordinate search moves each class's threshold
    while holding the others fixed. It is fitted on validation and then
    frozen for test, so the test numbers stay out-of-sample.
    """
    present = np.unique(y_true)
    bias = np.zeros(N_CLASSES)
    grid = np.linspace(-3.0, 3.0, 31)
    log_p = np.log(np.clip(proba, 1e-12, 1.0))

    def macro_f1(b: np.ndarray) -> float:
        pred = (log_p + b).argmax(axis=1)
        return f1_score(y_true, pred, labels=present, average="macro", zero_division=0)

    best = macro_f1(bias)
    for _ in range(rounds):
        improved = False
        for c in present:
            for value in grid:
                trial = bias.copy()
                trial[c] = value
                score = macro_f1(trial)
                if score > best + 1e-6:
                    best, bias, improved = score, trial, True
        if not improved:
            break
    return bias


def apply_temperature(proba: np.ndarray, temperature: float) -> np.ndarray:
    """softmax(log p / T). T > 1 softens over-confident outputs. Argmax is unchanged."""
    return apply_bias(np.exp(np.log(np.clip(proba, 1e-12, 1.0)) / temperature), np.zeros(proba.shape[1]))


def nll(y_true: np.ndarray, proba: np.ndarray) -> float:
    return float(-np.mean(np.log(np.clip(proba[np.arange(len(y_true)), y_true], 1e-12, 1.0))))


def expected_calibration_error(y_true: np.ndarray, proba: np.ndarray, bins: int = 15) -> float:
    """Gap between confidence and accuracy, averaged over confidence bins."""
    conf, pred = proba.max(axis=1), proba.argmax(axis=1)
    edges = np.linspace(0, 1, bins + 1)
    which = np.clip(np.digitize(conf, edges[1:-1]), 0, bins - 1)
    ece = 0.0
    for b in range(bins):
        mask = which == b
        if mask.any():
            ece += mask.mean() * abs((pred[mask] == y_true[mask]).mean() - conf[mask].mean())
    return float(ece)


def fit_temperature(proba: np.ndarray, y_true: np.ndarray) -> float:
    """Temperature that minimises validation log-loss (Guo et al. 2017)."""
    from scipy.optimize import minimize_scalar

    res = minimize_scalar(lambda log_t: nll(y_true, apply_temperature(proba, float(np.exp(log_t)))),
                          bounds=(np.log(0.05), np.log(20.0)), method="bounded")
    return float(np.exp(res.x))


def held_out_bias_check(proba: np.ndarray, y_true: np.ndarray, min_gain: float = 0.005) -> dict:
    """Do decision offsets generalise beyond the rows they were fitted on?

    Validation rows are ordered by district, so the first and second halves
    cover different districts. Offsets are fitted on one half and scored on
    the other, both ways round. They are used only if they raise macro F1 on
    the unseen half by at least `min_gain` on average. Test is never touched.
    """
    half = len(y_true) // 2
    parts = [(slice(0, half), slice(half, None)), (slice(half, None), slice(0, half))]
    gains = []
    for fit, held in parts:
        labels = np.unique(y_true[held])
        bias = fit_class_bias(proba[fit], y_true[fit])
        before = f1_score(y_true[held], proba[held].argmax(1), labels=labels, average="macro", zero_division=0)
        after = f1_score(y_true[held], apply_bias(proba[held], bias).argmax(1), labels=labels,
                         average="macro", zero_division=0)
        gains.append(float(after - before))
    return {"held_out_gains": gains, "mean_gain": float(np.mean(gains)),
            "helps": bool(np.mean(gains) >= min_gain)}


def score_splits(name: str, y: dict[str, np.ndarray], proba: dict[str, np.ndarray],
                 infer_seconds: float, *, temperature_scaling: bool = cfg.TEMPERATURE_SCALING,
                 decision_bias: bool = cfg.DECISION_BIAS) -> dict[str, dict]:
    """Metrics for validation and test, raw and with validation-fitted calibration.

    Calibration runs in two steps, both fitted on validation and frozen for
    test: (1) temperature scaling, which fixes probability confidence and
    never changes the predicted class; (2) per-class decision offsets, which
    move thresholds for rare classes. "test" (the headline) uses both.
    "test_uncalibrated" is the raw model with plain argmax.
    "validation_calibrated" is in-sample for the offsets, so it is optimistic.
    """
    temperature = fit_temperature(proba["validation"], y["validation"]) if temperature_scaling else 1.0
    tempered = {s: apply_temperature(p, temperature) for s, p in proba.items()}
    bias_check = held_out_bias_check(tempered["validation"], y["validation"]) if decision_bias else None
    use_bias = bool(bias_check and bias_check["helps"])
    bias = fit_class_bias(tempered["validation"], y["validation"]) if use_bias else np.zeros(N_CLASSES)
    final = {s: apply_bias(p, bias) for s, p in tempered.items()}
    calibration = {
        split: {
            "nll_raw": nll(y[split], proba[split]),
            "nll_temperature": nll(y[split], tempered[split]),
            "ece_raw": expected_calibration_error(y[split], proba[split]),
            "ece_temperature": expected_calibration_error(y[split], tempered[split]),
        }
        for split in ("validation", "test")
    }
    results = {
        "validation": classification_metrics(y["validation"], proba["validation"]),
        "validation_calibrated": classification_metrics(y["validation"], final["validation"]),
        "test_uncalibrated": classification_metrics(y["test"], proba["test"]),
        "test": timed_metrics(y["test"], final["test"], infer_seconds),
        "temperature": temperature,
        "class_bias": bias.tolist(),
        "class_bias_check": bias_check,
        "calibration": calibration,
    }
    print(f"temperature {temperature:.3f}; test log-loss {calibration['test']['nll_raw']:.4f} -> "
          f"{calibration['test']['nll_temperature']:.4f}, ECE {calibration['test']['ece_raw']:.4f} -> "
          f"{calibration['test']['ece_temperature']:.4f}; class bias {np.round(bias, 2).tolist()} "
          f"(held-out gain {bias_check['mean_gain'] if bias_check else 0:+.4f}, "
          f"{'applied' if use_bias else 'not applied'})")
    if "training" in proba:
        # Same model, same decision rule, on the rows it was trained on: the
        # train side of the overfitting gap.
        results["training"] = classification_metrics(y["training"], proba["training"])
        results["training_calibrated"] = classification_metrics(y["training"], final["training"])
    for split in ("validation", "test"):
        save_proba(name, split, proba[split])
    for key in ("training", "validation", "test_uncalibrated", "test"):
        if key in results:
            print(summary_line(key, results[key]))
    return results


def build_report(model: str, results: dict[str, dict], **extra) -> dict:
    return {"model": model, "class_names": list(CLASS_NAMES), **extra, **results}


def save_report(report: dict, name: str) -> Path:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    path = RESULTS_DIR / f"{name}_metrics.json"
    path.write_text(json.dumps(report, indent=2))
    return path


def save_proba(name: str, split: str, proba: np.ndarray) -> None:
    """Saved so compare.py can build the ensemble without retraining."""
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    np.save(RESULTS_DIR / f"{name}_{split}_proba.npy", proba.astype("float32"))


def load_proba(name: str, split: str) -> np.ndarray | None:
    path = RESULTS_DIR / f"{name}_{split}_proba.npy"
    return np.load(path) if path.exists() else None


def summary_line(label: str, m: dict) -> str:
    auc = m["roc_auc_macro"] if m["roc_auc_macro"] is not None else float("nan")
    return (f"{label:<18} acc {m['accuracy']:.4f}  F1 macro {m['f1_macro']:.4f}  "
            f"F1 weighted {m['f1_weighted']:.4f}  ROC-AUC {auc:.4f}")
