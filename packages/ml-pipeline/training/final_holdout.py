# packages/ml-pipeline/training/final_holdout.py
"""One-time evaluation of frozen models on the untouched holdout year.

    python -m training.final_holdout \
        --model new=results/retrain/candidate_artifact.json \
        --model a4bf76ca=../backend/app/services/ml/artifacts/drought_catboost_v2.json \
        --model 9c6edeab=../backend/app/services/ml/artifacts/drought_catboost_v2.previous.json \
        --out results/investigation_2026_12/final_holdout.json

Every model is scored on the *same* holdout rows (the rolling split of
training/retrain.py), with the decision rule its artifact serves, next to the
no-change baseline (today's class). Run this only after every development
decision is frozen: nothing here feeds back into training.

Reported per model: accuracy, macro / weighted F1, per-class precision,
recall, F1 and support, raw and row-normalised confusion matrices, block
bootstrap 95% intervals (resampling whole weeks, so neighbouring days that
move together are kept together), paired differences against the first
model, per-district and per-month scores, and probability calibration.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import f1_score

from preprocess import fit_state as fs
from preprocess.config import TARGET_COLUMN
from training import evaluate
from training.retrain import (SCORE_REGRESSION_FORMAT, artifact_proba, artifact_score_forecast, labelled_frame,
                              load_all_observations, rolling_split, served, window)

N = evaluate.N_CLASSES
NAMES = evaluate.CLASS_NAMES


def served_proba(artifact: dict, part: pd.DataFrame) -> np.ndarray:
    X = part[artifact["features"]].to_numpy("float64")
    today = part["drought_class"].astype("float64").to_numpy()
    return served(artifact, artifact_proba(artifact, X), today)


def persistence_proba(part: pd.DataFrame, fallback: int) -> np.ndarray:
    today = part["drought_class"].astype("float64").fillna(fallback).to_numpy().astype(int)
    return np.eye(N)[today]


def summary(y: np.ndarray, proba: np.ndarray) -> dict:
    m = evaluate.classification_metrics(y, proba)
    cm = np.asarray(m["confusion_matrix"], dtype=float)
    norm = np.divide(cm, cm.sum(1, keepdims=True), out=np.zeros_like(cm), where=cm.sum(1, keepdims=True) > 0)
    return {
        **{k: round(float(m[k]), 4) for k in ("accuracy", "f1_macro", "f1_weighted", "precision_macro",
                                               "recall_macro", "log_loss")},
        "per_class": m["per_class"], "confusion_matrix": m["confusion_matrix"],
        "confusion_matrix_row_normalised": np.round(norm, 4).tolist(),
        "labels_in_macro": m["labels_in_macro"],
        "ece": round(float(evaluate.expected_calibration_error(y, proba)), 4),
    }


def block_bootstrap(y: np.ndarray, preds: dict[str, np.ndarray], weeks: np.ndarray, reps: int, seed: int,
                    first: str) -> dict:
    """95% intervals for accuracy and macro F1 (and per-class F1) by resampling whole weeks."""
    rng = np.random.default_rng(seed)
    uniq = np.unique(weeks)
    index = {w: np.flatnonzero(weeks == w) for w in uniq}
    draws: dict[str, dict[str, list]] = {n: {"accuracy": [], "f1_macro": [], **{c: [] for c in NAMES[:4]}}
                                         for n in preds}
    diffs: dict[str, list] = {n: [] for n in preds if n != first}
    for _ in range(reps):
        pick = np.concatenate([index[w] for w in rng.choice(uniq, size=len(uniq), replace=True)])
        yt = y[pick]
        present = np.unique(yt)
        f1s = {}
        for n, p in preds.items():
            pp = p[pick]
            f1s[n] = f1_score(yt, pp, labels=present, average="macro", zero_division=0)
            draws[n]["accuracy"].append(float((pp == yt).mean()))
            draws[n]["f1_macro"].append(float(f1s[n]))
            per = f1_score(yt, pp, labels=range(4), average=None, zero_division=0)
            for c, v in zip(NAMES[:4], per):
                draws[n][c].append(float(v))
        for n in diffs:
            diffs[n].append(float(f1s[first] - f1s[n]))

    def ci(v):
        return [round(float(np.percentile(v, 2.5)), 4), round(float(np.percentile(v, 97.5)), 4)]

    return {"reps": reps, "blocks": int(len(uniq)), "block": "ISO week",
            "intervals": {n: {k: ci(v) for k, v in d.items()} for n, d in draws.items()},
            f"macro_f1_difference_{first}_minus": {n: {"ci95": ci(v), "share_positive": round(float(np.mean(np.array(v) > 0)), 3)}
                                                   for n, v in diffs.items()}}


def per_district(part: pd.DataFrame, y: np.ndarray, preds: dict[str, np.ndarray]) -> dict:
    rows = {}
    regions = part["region_id"].astype(str).to_numpy()
    names = part["district"].astype(str).to_numpy()
    for r in sorted(set(regions)):
        m = regions == r
        yt = y[m]
        present = np.unique(yt)
        entry = {"district": str(names[m][0]), "province": str(part.loc[m, "province"].iloc[0]), "n": int(m.sum()),
                 "classes": {NAMES[c]: int((yt == c).sum()) for c in present}}
        for n, p in preds.items():
            pp = p[m]
            fp = {NAMES[c]: int(((pp == c) & (yt != c)).sum()) for c in range(4)}
            fn = {NAMES[c]: int(((pp != c) & (yt == c)).sum()) for c in range(4)}
            entry[n] = {"accuracy": round(float((pp == yt).mean()), 4),
                        "f1_macro": round(float(f1_score(yt, pp, labels=present, average="macro", zero_division=0)), 4),
                        "false_positives": fp, "false_negatives": fn}
        rows[r] = entry
    return rows


def per_month(part: pd.DataFrame, y: np.ndarray, preds: dict[str, np.ndarray]) -> dict:
    month = part["observation_date"].dt.to_period("M").astype(str).to_numpy()
    out = {}
    for mth in sorted(set(month)):
        m = month == mth
        yt = y[m]
        present = np.unique(yt)
        out[mth] = {"n": int(m.sum()), "classes": {NAMES[c]: int((yt == c).sum()) for c in present},
                    **{n: {"accuracy": round(float((p[m] == yt).mean()), 4),
                           "f1_macro": round(float(f1_score(yt, p[m], labels=present, average="macro",
                                                            zero_division=0)), 4)} for n, p in preds.items()}}
    return out


def reliability(y: np.ndarray, proba: np.ndarray, bins: int = 10) -> dict:
    """Per class: mean predicted probability vs observed frequency in equal-width bins."""
    out = {}
    for c in range(4):
        p = proba[:, c]
        edges = np.linspace(0, 1, bins + 1)
        idx = np.clip(np.digitize(p, edges) - 1, 0, bins - 1)
        rows = []
        for b in range(bins):
            m = idx == b
            if m.sum():
                rows.append([round(float(p[m].mean()), 4), round(float((y[m] == c).mean()), 4), int(m.sum())])
        out[NAMES[c]] = rows
    return out


def pr_curves(y: np.ndarray, proba: np.ndarray, points: int = 60) -> dict:
    """Per class: average precision and a thinned precision-recall curve (one-vs-rest)."""
    from sklearn.metrics import average_precision_score, precision_recall_curve

    out = {}
    for c in range(4):
        pos = y == c
        if pos.sum() == 0 or pos.all():
            continue
        prec, rec, _ = precision_recall_curve(pos, proba[:, c])
        keep = np.unique(np.linspace(0, len(prec) - 1, points).round().astype(int))
        out[NAMES[c]] = {"average_precision": round(float(average_precision_score(pos, proba[:, c])), 4),
                         "prevalence": round(float(pos.mean()), 5),
                         "precision": np.round(prec[keep], 4).tolist(), "recall": np.round(rec[keep], 4).tolist()}
    return out


def score_forecast(models: dict[str, dict], hold: pd.DataFrame, frame: pd.DataFrame, horizon: int) -> dict:
    """For score-regression models: error of the forecast score against the score `horizon` days later,
    next to no change (today's score), and the coverage of the stated sd."""
    from models.score_regression import target_score

    key = ["region_id", "observation_date"]
    truth = target_score(frame[key + ["drought_score"]], horizon)
    t = frame[key].assign(target_score=truth.to_numpy())
    joined = hold[key].merge(t, on=key, how="left")["target_score"].to_numpy("float64")
    today = hold["drought_score"].to_numpy("float64")
    ok = ~np.isnan(joined)
    out = {"rows_with_score_at_horizon": int(ok.sum()),
           "no_change": {"rmse": round(float(np.sqrt(np.nanmean((today[ok] - joined[ok]) ** 2))), 4),
                         "mae": round(float(np.nanmean(np.abs(today[ok] - joined[ok]))), 4)}}
    for n, a in models.items():
        if a.get("format") != SCORE_REGRESSION_FORMAT:
            continue
        mean, sd = artifact_score_forecast(a, hold[a["features"]].to_numpy("float64"))
        err = mean[ok] - joined[ok]
        z = np.abs(err) / sd[ok]
        out[n] = {"rmse": round(float(np.sqrt(np.mean(err ** 2))), 4), "mae": round(float(np.mean(np.abs(err))), 4),
                  "bias": round(float(np.mean(err)), 4),
                  "within_1sd": round(float(np.mean(z <= 1)), 4), "within_2sd": round(float(np.mean(z <= 2)), 4)}
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--model", action="append", required=True, help="name=path/to/artifact.json (first = reference)")
    ap.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 12, 3))
    ap.add_argument("--years", type=int, default=10)
    ap.add_argument("--cache", type=Path, help="labelled frame built by the CURRENT preprocess code")
    ap.add_argument("--reps", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--out", type=Path, default=Path("results") / "investigation_2026_12" / "final_holdout.json")
    args = ap.parse_args(argv)

    models = {}
    for spec in args.model:
        name, path = spec.split("=", 1)
        models[name] = json.loads(Path(path).read_text())
    first = next(iter(models))
    config = fs.config_from_state(models[first]["fit_state"])
    if args.cache and args.cache.exists():
        frame = pd.read_parquet(args.cache)
        info = {"source": f"cache {args.cache.name}"}
    else:
        obs, info = load_all_observations("db", Path("unused"), "archive")
        frame = labelled_frame(obs, config)
    frame["observation_date"] = pd.to_datetime(frame["observation_date"])
    from training.retrain import within_window

    frame = within_window(frame[frame[TARGET_COLUMN].notna()], args.as_of, args.years)
    parts = rolling_split(frame, holdout_days=365, val_days=365, horizon_days=7)
    hold = parts["holdout"]
    y = hold[TARGET_COLUMN].to_numpy().astype(int)
    fallback = int(np.bincount(parts["training"][TARGET_COLUMN].to_numpy().astype(int)).argmax())

    probas = {n: served_proba(a, hold) for n, a in models.items()}
    probas["no_change"] = persistence_proba(hold, fallback)
    preds = {n: p.argmax(1) for n, p in probas.items()}
    weeks = hold["observation_date"].dt.strftime("%G-%V").to_numpy()

    report = {
        "evaluated_once": True, "data": info, "windows": {k: window(v) for k, v in parts.items()},
        "models": {n: {"model_version": a["model_version"], "features": len(a["features"]),
                       "decision_rule": a.get("decision_rule"), "class_bias": a.get("class_bias")}
                   for n, a in models.items()},
        "class_support": {NAMES[c]: int((y == c).sum()) for c in range(N)},
        "results": {n: summary(y, p) for n, p in probas.items()},
        "bootstrap": block_bootstrap(y, preds, weeks, args.reps, args.seed, first),
        "per_district": per_district(hold, y, preds),
        "per_month": per_month(hold, y, preds),
        "reliability": {n: reliability(y, p) for n, p in probas.items() if n != "no_change"},
        "pr_curves": {n: pr_curves(y, p) for n, p in probas.items() if n != "no_change"},
        "score_forecast": score_forecast(models, hold, frame, int(models[first].get("horizon_days", 7))),
        "sentinel_inputs_missing_share": round(float(hold[["s2_ndvi", "s2_evi", "backscatter_vv", "backscatter_vh",
                                                           "water_fraction"]].isna().all(axis=1).mean()), 4),
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1, default=str))
    for n, r in report["results"].items():
        print(f"{n:<12} acc {r['accuracy']:.4f}  macroF1 {r['f1_macro']:.4f}  wF1 {r['f1_weighted']:.4f}  "
              + "  ".join(f"{c[:3]} P{r['per_class'][c]['precision']:.3f}/R{r['per_class'][c]['recall']:.3f}"
                          for c in NAMES[:4]))
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
