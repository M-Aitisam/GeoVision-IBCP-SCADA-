# packages/ml-pipeline/training/experiments.py
"""Controlled, walk-forward experiments for the drought forecast model.

    python -m training.experiments --cache <frame.parquet> --out results/investigation_2026_12/experiments
    python -m training.experiments --only E00_baseline E03_no_sentinel ...

Same data, labels, features and rolling window as training/retrain.py (the
production fit_state, the 10-year window ending on --as-of, 7-day horizon).

**The holdout year is never read here.** Rows on or after the holdout start
are dropped right after the split, before any experiment runs, so no
configuration, feature set, class weighting, threshold or iteration count can
be chosen on it. training/final_holdout.py scores the frozen choice once.

Walk-forward folds (default 3): one-year validation windows ending where the
production validation window ends; each fold trains on every earlier labelled
row, with the 7-day horizon embargo before validation.

Early stopping. Production stops on the validation year it is then scored on
(`es="fold"`), which makes that score optimistic. Experiments default to
`es="inner"`: the last ES_DAYS of each fold's training window (after its own
embargo) is the early-stopping set, and the fold's validation year is touched
only to score.

Decision rule (served probabilities), applied after the model:

    p_adj  ∝ p × w_c^(−alpha)        prior correction: alpha=1 undoes the
                                     class weighting the model was trained
                                     with, alpha=0 keeps it
    p_srv  = (1−b) × p_adj + b × onehot(today's class)    persistence blend

(alpha, b) are chosen on the folds. Each fold is reported at the setting
picked on the *other* folds (leave-one-fold-out), so the fold score is never
scored with a rule fitted on itself.

Selection rule, fixed before any run (see SELECTION):
  primary   mean leave-one-fold-out served macro F1 over the folds;
  guardrails vs the baseline (E00): Watch and Moderate F1 each not more than
            0.01 lower; Normal and Severe precision (mean over folds) not
            lower; worst fold not more than 0.01 lower.
  ties      within 0.002 of the best: the simpler configuration.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import tempfile
import time
from dataclasses import asdict, dataclass, field
from datetime import date
from pathlib import Path
from typing import Any, Callable

import numpy as np
import pandas as pd

from preprocess import fit_state as fs
from preprocess.config import TARGET_COLUMN
from training import evaluate
from training.retrain import (class_weights, labelled_frame, load_all_observations, rolling_split,
                              rolling_window_start, window)

N = evaluate.N_CLASSES
NAMES = evaluate.CLASS_NAMES
HORIZON = 7
ES_DAYS = 180
ALPHA_GRID = (0.0, 0.25, 0.5, 0.75, 1.0)
BLEND_GRID = (0.0, 0.1, 0.2, 0.3, 0.4)
SENTINEL = ("s2_ndvi", "s2_evi", "backscatter_vv", "backscatter_vh", "water_fraction")
RAW_DAY_LST = ("lst_day_c", "lst_day_c_lag1", "lst_day_c_lag7", "lst_day_c_lag14",
               "lst_day_c_rolling7", "lst_day_c_rolling14", "lst_day_c_rolling30")

SELECTION = {
    "primary": "mean leave-one-fold-out served macro F1",
    "guardrails": {"watch_moderate_f1_max_drop": 0.01, "normal_severe_precision_no_drop": True,
                   "worst_fold_max_drop": 0.01},
    "tie": 0.002,
}

BASE_PARAMS = dict(depth=6, learning_rate=0.03, l2_leaf_reg=3.0, loss_function="MultiClass",
                   eval_metric="TotalF1:average=Macro", use_best_model=True, thread_count=-1)


# ----------------------------------------------------------------- features
def lst_drift_series(frame: pd.DataFrame, clim: dict[str, float], column: str, window_days: int = 365,
                     min_days: int = 90) -> pd.Series:
    """Country-wide trailing drift of `column` against its (region, month) climatology, per date.

    Same construction as features.lst_shared_drift (mean over districts per
    day, trailing `window_days` mean, only days up to t), applied to a raw
    level column. Returned indexed by date.
    """
    keys = frame["region_id"].astype(str) + "|" + frame["observation_date"].dt.month.astype(str)
    dep = frame[column].to_numpy() - keys.map(clim).to_numpy(dtype="float64")
    daily = pd.Series(dep, index=frame["observation_date"]).groupby(level=0).mean().sort_index()
    daily = daily.reindex(pd.date_range(daily.index.min(), daily.index.max(), freq="D"))
    return daily.rolling(window_days, min_periods=min_days).mean().fillna(0.0)


def add_corrected_lst(frame: pd.DataFrame, clim_day: dict, clim_night: dict | None) -> pd.DataFrame:
    """Drift-corrected copies of the raw day-LST level features (and night LST if clim_night)."""
    out = frame.copy()
    drift = lst_drift_series(frame, clim_day, "lst_day_c")
    d = frame["observation_date"]

    def at(shift: int) -> np.ndarray:
        return drift.reindex(d - pd.Timedelta(days=shift)).to_numpy()

    out["lst_day_c_dc"] = frame["lst_day_c"].to_numpy() - at(0)
    for k in (1, 7, 14):
        out[f"lst_day_c_lag{k}_dc"] = frame[f"lst_day_c_lag{k}"].to_numpy() - at(k)
    roll = {w: drift.rolling(w, min_periods=1).mean() for w in (7, 14, 30)}
    for w in (7, 14, 30):
        out[f"lst_day_c_rolling{w}_dc"] = frame[f"lst_day_c_rolling{w}"].to_numpy() - roll[w].reindex(d).to_numpy()
    if clim_night is not None:
        nd = lst_drift_series(frame, clim_night, "lst_night_c")
        out["lst_night_c_dc"] = frame["lst_night_c"].to_numpy() - nd.reindex(d).to_numpy()
    return out


def add_transition_features(frame: pd.DataFrame) -> pd.DataFrame:
    """Causal features about how close the score is to changing class.

    Every value uses only today's and earlier rows of the same district.
    """
    out = frame.sort_values(["region_id", "observation_date"]).copy()
    s = out["drought_score"]
    floors = np.array([80, 60, 40, 20])
    sv = s.to_numpy(dtype="float64")
    # Signed distance to the floor of the current class (>= 0) and to the next floor above (< 0).
    cls = out["drought_class"].astype("float64").to_numpy()
    lower = np.where(np.isnan(cls) | (cls >= 4), np.nan, floors[np.clip(np.nan_to_num(cls, nan=0).astype(int), 0, 3)])
    upper = np.where(np.isnan(cls) | (cls <= 0), np.nan,
                     floors[np.clip(np.nan_to_num(cls, nan=1).astype(int) - 1, 0, 3)])
    out["dist_to_lower_floor"] = sv - lower
    out["dist_to_upper_floor"] = upper - sv
    expected = sv + out["score_clim_change"].to_numpy(dtype="float64")
    out["expected_score_ahead"] = expected
    out["expected_class_ahead"] = np.select([expected >= f for f in floors], range(4), default=4).astype("float64")
    out.loc[np.isnan(expected), "expected_class_ahead"] = np.nan
    g = out.groupby("region_id", sort=False)
    out["score_std14"] = g["drought_score"].transform(lambda x: x.rolling(14, min_periods=7).std())
    out["score_mean7"] = g["drought_score"].transform(lambda x: x.rolling(7, min_periods=4).mean())
    # Days the district has been in today's class (capped at 60).
    change = g["drought_class"].transform(lambda x: x.astype("float64").diff().fillna(0).ne(0).astype(int).cumsum())
    out["days_in_class"] = out.groupby([out["region_id"], change]).cumcount().clip(upper=60).astype("float64")
    out["class_changes_28"] = g["drought_class"].transform(
        lambda x: x.astype("float64").diff().ne(0).astype(float).rolling(28, min_periods=7).sum())
    return out.sort_values(["observation_date", "region_id"]).reset_index(drop=True)


TRANSITION = ("dist_to_lower_floor", "dist_to_upper_floor", "expected_score_ahead", "expected_class_ahead",
              "score_std14", "score_mean7", "days_in_class", "class_changes_28")


def feature_set(name: str, base: list[str]) -> list[str]:
    no_sent = [f for f in base if f not in SENTINEL]
    corrected = [f"{f}_dc" if f in RAW_DAY_LST else f for f in no_sent]
    sets = {
        "base47": list(base),
        "no_sentinel": no_sent,
        "no_raw_day_lst": [f for f in no_sent if f not in RAW_DAY_LST],
        "lst_corrected": corrected,
        "lst_corrected_night": [("lst_night_c_dc" if f == "lst_night_c" else f) for f in corrected],
        "lst_corrected_transition": corrected + list(TRANSITION),
        "no_sentinel_transition": no_sent + list(TRANSITION),
        "lst_corrected_geo": corrected + list(GEO),
    }
    return sets[name]


#: District centroid (FAO GAUL 2015 level 2 boundaries, area-weighted), the
#: only geographic inputs tried. Not a district identifier: two districts with
#: similar climate sit close together.
GEO = ("centroid_lat", "centroid_lon")


def add_geo(frame: pd.DataFrame, centroids: dict[str, dict]) -> pd.DataFrame:
    out = frame.copy()
    rid = out["region_id"].astype(str)
    out["centroid_lat"] = rid.map({k: v["lat"] for k, v in centroids.items()}).astype("float64")
    out["centroid_lon"] = rid.map({k: v["lon"] for k, v in centroids.items()}).astype("float64")
    return out


# ------------------------------------------------------------------ configs
@dataclass(frozen=True)
class Config:
    name: str
    features: str = "base47"
    weighting: str = "balanced"
    params: dict = field(default_factory=dict)
    iterations: int = 3000
    early_stopping: int = 100
    es: str = "inner"               # inner | fold
    recency: bool = False           # train on everything before the fold, fixed iterations (no ES set)
    note: str = ""

    def exp_id(self) -> str:
        blob = json.dumps({k: v for k, v in asdict(self).items() if k not in ("name", "note")}, sort_keys=True)
        return hashlib.sha256(blob.encode()).hexdigest()[:10]


CONFIGS: list[Config] = [
    Config("E00_baseline", note="production a4bf76ca settings, honest (inner) early stopping"),
    Config("E04_no_sentinel", features="no_sentinel"),
    Config("E06_lst_corrected", features="lst_corrected"),
    Config("E07_lst_corrected_night", features="lst_corrected_night"),
    Config("E05_no_raw_day_lst", features="no_raw_day_lst"),
    Config("E02_sqrt_weights", weighting="sqrt"),
    Config("E03_no_weights", weighting="none"),
    Config("E08_transition", features="no_sentinel_transition"),
    Config("E09_lst_corrected_transition", features="lst_corrected_transition"),
    Config("E18_lst_corrected_geo", features="lst_corrected_geo"),
    Config("E14_rsm05", params={"rsm": 0.5}),
    Config("E15_bernoulli08", params={"bootstrap_type": "Bernoulli", "subsample": 0.8}),
    Config("E13_l2_30", params={"l2_leaf_reg": 30.0}),
    Config("E12_l2_10", params={"l2_leaf_reg": 10.0}),
    Config("E10_depth4", params={"depth": 4}),
    Config("E11_depth8", params={"depth": 8}),
    Config("E16_random_strength5", params={"random_strength": 5.0}),
    Config("E17_lr006", params={"learning_rate": 0.06}),
    Config("E01_baseline_fold_es", es="fold", note="production exactly: early stop on the fold's validation year"),
    Config("E19_recency_fixed800", recency=True, iterations=800,
           note="train on every row before the fold (no early-stopping carve-out), fixed 800 trees"),
]


# --------------------------------------------------------------- decision
def train_class_weights(y: np.ndarray, mode: str) -> np.ndarray:
    """Per-class weight vector (length N) used in training; absent classes 1."""
    counts = np.bincount(y, minlength=N).astype(float)
    present = counts > 0
    balanced = np.where(present, len(y) / (present.sum() * np.maximum(counts, 1)), 1.0)
    return {"balanced": balanced, "sqrt": np.sqrt(balanced), "none": np.ones(N)}[mode]


def decide(proba: np.ndarray, today: np.ndarray, cw: np.ndarray, alpha, b: float) -> np.ndarray:
    """`alpha` is one number for every class, or a length-N vector (one per class)."""
    p = proba * cw ** (-np.asarray(alpha, dtype=float))
    p = p / p.sum(axis=1, keepdims=True)
    known = ~np.isnan(today)
    if b > 0 and known.any():
        p = p.copy()
        idx = np.flatnonzero(known)
        p[idx] *= 1 - b
        p[idx, today[known].round().astype(int)] += b
    return p


def macro_f1(y: np.ndarray, pred: np.ndarray) -> float:
    from sklearn.metrics import f1_score
    return float(f1_score(y, pred, labels=np.unique(y), average="macro", zero_division=0))


def metrics(y: np.ndarray, proba: np.ndarray) -> dict:
    m = evaluate.classification_metrics(y, proba)
    keep = ("accuracy", "f1_macro", "f1_weighted", "precision_macro", "recall_macro", "log_loss")
    return {**{k: round(float(m[k]), 4) for k in keep},
            "per_class": {c: {k: (round(v[k], 4) if k != "support" else v[k]) for k in v}
                          for c, v in m["per_class"].items()},
            "confusion_matrix": m["confusion_matrix"]}


# ------------------------------------------------------------------- folds
def walk_forward(frame: pd.DataFrame, val_start: pd.Timestamp, n: int, val_days: int = 365):
    d = frame["observation_date"]
    gap = pd.Timedelta(days=HORIZON)
    folds = []
    for k in range(n - 1, -1, -1):
        start = val_start - pd.Timedelta(days=val_days * k)
        end = start + pd.Timedelta(days=val_days)
        folds.append({"name": f"val_{start.date()}", "start": start,
                      "training": frame[d < start - gap].reset_index(drop=True),
                      "validation": frame[(d >= start) & (d < end - gap)].reset_index(drop=True)})
    return folds


def es_split(tr: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Last ES_DAYS of the training window for early stopping, with the horizon embargo before it."""
    d = tr["observation_date"]
    es_start = d.max() - pd.Timedelta(days=ES_DAYS - 1)
    return (tr[d < es_start - pd.Timedelta(days=HORIZON)].reset_index(drop=True),
            tr[d >= es_start].reset_index(drop=True))


# ------------------------------------------------------------------- train
def fit(cfg: Config, tr: pd.DataFrame, es: pd.DataFrame | None, feats: list[str], seed: int,
        iterations: int | None = None):
    from catboost import CatBoostClassifier, Pool

    y = tr[TARGET_COLUMN].to_numpy(int)
    w = class_weights(y, cfg.weighting)
    params = {**BASE_PARAMS, **cfg.params, "iterations": iterations or cfg.iterations}
    if es is None:
        params.pop("use_best_model", None)
        model = CatBoostClassifier(**params, random_seed=seed, verbose=0, allow_writing_files=False)
        model.fit(Pool(tr[feats], y, weight=w))
        return model
    y_es = es[TARGET_COLUMN].to_numpy(int)
    known = np.isin(y_es, np.unique(y))
    model = CatBoostClassifier(**params, early_stopping_rounds=cfg.early_stopping, random_seed=seed, verbose=0,
                               train_dir=tempfile.mkdtemp(prefix="cb_"))
    model.fit(Pool(tr[feats], y, weight=w), eval_set=Pool(es[feats][known], y_es[known]))
    return model


def proba_of(model, X: pd.DataFrame) -> np.ndarray:
    return evaluate.pad_proba(model.predict_proba(X), np.asarray(model.classes_).astype(int))


def learning_curve(model, parts: dict[str, pd.DataFrame], feats: list[str], every: int = 100,
                   train_sample: int = 60_000, seed: int = 0) -> dict:
    """Accuracy / macro F1 / weighted F1 / log loss / per-class F1 at every `every` trees, argmax rule."""
    from sklearn.metrics import f1_score, log_loss

    out: dict[str, Any] = {"iterations": []}
    data = {}
    for name, part in parts.items():
        p = part.sample(n=min(train_sample, len(part)), random_state=seed) if name == "training" else part
        data[name] = (p[feats], p[TARGET_COLUMN].to_numpy(int))
        out[name] = {"accuracy": [], "f1_macro": [], "f1_weighted": [], "log_loss": [],
                     "per_class_f1": {c: [] for c in NAMES[:4]}}
    classes = np.asarray(model.classes_).astype(int)
    gens = {n: model.staged_predict_proba(X, eval_period=every) for n, (X, _) in data.items()}
    it = every
    while True:
        try:
            staged = {n: next(g) for n, g in gens.items()}
        except StopIteration:
            break
        out["iterations"].append(min(it, model.tree_count_))
        for n, pr in staged.items():
            y = data[n][1]
            full = evaluate.pad_proba(pr, classes)
            pred = full.argmax(1)
            present = np.unique(y)
            o = out[n]
            o["accuracy"].append(round(float((pred == y).mean()), 4))
            o["f1_macro"].append(round(float(f1_score(y, pred, labels=present, average="macro", zero_division=0)), 4))
            o["f1_weighted"].append(round(float(f1_score(y, pred, labels=present, average="weighted",
                                                         zero_division=0)), 4))
            o["log_loss"].append(round(float(log_loss(y, np.clip(full, 1e-12, 1), labels=range(N))), 4))
            pcs = f1_score(y, pred, labels=range(4), average=None, zero_division=0)
            for c, v in zip(NAMES[:4], pcs):
                o["per_class_f1"][c].append(round(float(v), 4))
        it += every
    return out


# -------------------------------------------------------------------- run
def run_config(cfg: Config, folds: list[dict], base_features: list[str], seed: int, outdir: Path,
               curves: bool) -> dict:
    feats = feature_set(cfg.features, base_features)
    fold_rows = []
    for fold in folds:
        t0 = time.perf_counter()
        tr_all, va = fold["training"], fold["validation"]
        if cfg.recency:
            tr, es = tr_all, None
        elif cfg.es == "fold":
            tr, es = tr_all, va
        else:
            tr, es = es_split(tr_all)
        model = fit(cfg, tr, es, feats, seed, iterations=cfg.iterations)
        best = int(model.get_best_iteration() if es is not None and model.get_best_iteration() is not None
                   else model.tree_count_ - 1) + 1
        y_tr, y_va = tr[TARGET_COLUMN].to_numpy(int), va[TARGET_COLUMN].to_numpy(int)
        p_tr, p_va = proba_of(model, tr[feats]), proba_of(model, va[feats])
        cw = train_class_weights(y_tr, cfg.weighting)
        fold_dir = outdir / "runs" / cfg.name
        fold_dir.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(fold_dir / f"{fold['name']}.npz", p_va=p_va.astype("float32"), y_va=y_va,
                            today_va=va["drought_class"].astype("float64").to_numpy(),
                            region_va=va["region_id"].astype(str).to_numpy(),
                            date_va=va["observation_date"].to_numpy().astype("datetime64[D]").astype(str), cw=cw,
                            p_tr=p_tr.astype("float32"), y_tr=y_tr,
                            today_tr=tr["drought_class"].astype("float64").to_numpy(),
                            best_iteration=best)
        row = {"fold": fold["name"], "best_iteration": best, "train_rows": int(len(tr)),
               "es_rows": int(len(es)) if es is not None else 0, "val_rows": int(len(va)),
               "train_window": window(tr), "es_window": window(es) if es is not None else None,
               "val_window": window(va), "class_weights": [round(float(x), 4) for x in cw],
               "grid": {}, "_p_tr": p_tr, "_y_tr": y_tr,
               "_today_tr": tr["drought_class"].astype("float64").to_numpy(),
               "_p_va": p_va, "_y_va": y_va, "_today_va": va["drought_class"].astype("float64").to_numpy()}
        for a in ALPHA_GRID:
            for b in BLEND_GRID:
                row["grid"][f"{a}|{b}"] = round(macro_f1(y_va, decide(p_va, row["_today_va"], cw, a, b).argmax(1)), 4)
        if curves:
            parts = {"training": tr, "validation": va}
            row["learning_curve"] = learning_curve(model, parts, feats)
        if cfg.name in ("E00_baseline",) or curves:
            imp = model.get_feature_importance(type="PredictionValuesChange")
            row["feature_importance"] = dict(sorted(zip(feats, [round(float(v), 3) for v in imp]),
                                                    key=lambda kv: -kv[1]))
        row["seconds"] = round(time.perf_counter() - t0)
        fold_rows.append(row)
        print(f"  {cfg.name} {fold['name']} best_it {best} {row['seconds']}s "
              f"F1@(0,.2) {row['grid']['0.0|0.2']}", flush=True)

    # Decision setting: best mean over folds (for serving), and leave-one-fold-out per fold.
    keys = list(fold_rows[0]["grid"])
    mean_by = {k: float(np.mean([r["grid"][k] for r in fold_rows])) for k in keys}
    best_key = max(keys, key=lambda k: (round(mean_by[k], 4), -float(k.split("|")[1]), -float(k.split("|")[0])))
    for i, r in enumerate(fold_rows):
        others = [x for j, x in enumerate(fold_rows) if j != i] or [r]
        k_i = max(keys, key=lambda k: (round(float(np.mean([x["grid"][k] for x in others])), 4),
                                       -float(k.split("|")[1]), -float(k.split("|")[0])))
        r["lofo_setting"] = k_i
        a, b = map(float, k_i.split("|"))
        cw = np.asarray(r["class_weights"])
        r["validation_served"] = metrics(r["_y_va"], decide(r["_p_va"], r["_today_va"], cw, a, b))
        r["training_served"] = metrics(r["_y_tr"], decide(r["_p_tr"], r["_today_tr"], cw, a, b))
        r["validation_argmax"] = metrics(r["_y_va"], r["_p_va"])
        r["training_argmax"] = metrics(r["_y_tr"], r["_p_tr"])
        r["gap_served"] = {k: round(r["training_served"][k] - r["validation_served"][k], 4)
                           for k in ("accuracy", "f1_macro", "f1_weighted")}
        for k in [k for k in r if k.startswith("_")]:
            del r[k]
    val = [r["validation_served"] for r in fold_rows]

    def pc(cls, k):
        return round(float(np.mean([v["per_class"][cls][k] for v in val])), 4)

    summary = {
        "mean_lofo_f1_macro": round(float(np.mean([v["f1_macro"] for v in val])), 4),
        "fold_lofo_f1_macro": [v["f1_macro"] for v in val],
        "worst_fold_f1_macro": min(v["f1_macro"] for v in val),
        "mean_accuracy": round(float(np.mean([v["accuracy"] for v in val])), 4),
        "mean_f1_weighted": round(float(np.mean([v["f1_weighted"] for v in val])), 4),
        "mean_train_f1_macro": round(float(np.mean([r["training_served"]["f1_macro"] for r in fold_rows])), 4),
        "mean_gap_f1_macro": round(float(np.mean([r["gap_served"]["f1_macro"] for r in fold_rows])), 4),
        "per_class_mean": {c: {k: pc(c, k) for k in ("precision", "recall", "f1")} for c in NAMES[:4]},
        "serving_setting": {"alpha": float(best_key.split("|")[0]), "blend": float(best_key.split("|")[1]),
                            "mean_f1_macro": round(mean_by[best_key], 4)},
        "mean_best_iteration": round(float(np.mean([r["best_iteration"] for r in fold_rows]))),
        "seconds": sum(r["seconds"] for r in fold_rows),
    }
    result = {"name": cfg.name, "exp_id": cfg.exp_id(), "config": asdict(cfg), "features": feats,
              "n_features": len(feats), "summary": summary, "folds": fold_rows}
    (outdir / "runs" / cfg.name / "result.json").write_text(json.dumps(result, indent=1, default=str))
    return result


# ------------------------------------------------------- score regression
#: Class bands of the rounded drought score, as continuous edges (score >= 79.5
#: rounds to >= 80, i.e. Normal). Order: Normal, Watch, Moderate, Severe, Extreme.
BAND_EDGES = (np.inf, 79.5, 59.5, 39.5, 19.5, -np.inf)


def add_target_score(frame: pd.DataFrame) -> pd.DataFrame:
    """drought_score 7 days after each row (same district), by date, not by row offset."""
    k = frame[["region_id", "observation_date", "drought_score"]].copy()
    k["observation_date"] -= pd.Timedelta(days=HORIZON)
    k = k.rename(columns={"drought_score": "target_score"})
    out = frame.merge(k, on=["region_id", "observation_date"], how="left")
    return out


def band_proba(mu: np.ndarray, sigma) -> np.ndarray:
    """P(class) = P(score in the class band) under N(mu, sigma²)."""
    from scipy.stats import norm

    sigma = np.broadcast_to(np.asarray(sigma, dtype=float), mu.shape)
    cdf = [norm.cdf((e - mu) / sigma) if np.isfinite(e) else (np.ones_like(mu) if e > 0 else np.zeros_like(mu))
           for e in BAND_EDGES]
    p = np.stack([cdf[i] - cdf[i + 1] for i in range(N)], axis=1)
    p = np.clip(p, 1e-9, None)
    return p / p.sum(axis=1, keepdims=True)


#: Pseudo class weights for regression runs so decision_search's per-class
#: alpha *raises* a class: cw**(-alpha) = e**alpha for Normal and Severe.
REG_CW = np.array([np.exp(-1.0), 1.0, 1.0, np.exp(-1.0), 1.0])


def run_regression(name: str, folds: list[dict], feats: list[str], seed: int, outdir: Path,
                   params: dict | None = None, iterations: int = 3000) -> dict:
    """Forecast the 7-day score change (no class weights), then class probabilities from the bands."""
    from catboost import CatBoostRegressor, Pool

    summary_rows = []
    for fold in folds:
        t0 = time.perf_counter()
        tr, es = es_split(fold["training"])
        va = fold["validation"]
        ok_tr = tr["target_score"].notna() & tr["drought_score"].notna()
        ok_es = es["target_score"].notna() & es["drought_score"].notna()
        y_tr = (tr["target_score"] - tr["drought_score"])[ok_tr].to_numpy()
        y_es = (es["target_score"] - es["drought_score"])[ok_es].to_numpy()
        p = {"depth": 6, "learning_rate": 0.03, "l2_leaf_reg": 3.0, "loss_function": "RMSE",
             "thread_count": BASE_PARAMS["thread_count"], **(params or {})}
        model = CatBoostRegressor(**p, iterations=iterations, early_stopping_rounds=100, use_best_model=True,
                                  random_seed=seed, verbose=0, allow_writing_files=False)
        model.fit(Pool(tr.loc[ok_tr, feats], y_tr), eval_set=Pool(es.loc[ok_es, feats], y_es))
        hetero = p["loss_function"].startswith("RMSEWithUncertainty")

        def raw(part: pd.DataFrame) -> tuple[np.ndarray, np.ndarray | None]:
            r = model.predict(part[feats], prediction_type="RawFormulaVal")
            return (r[:, 0], np.exp(r[:, 1])) if hetero else (r, None)

        d_es, s_es = raw(es.loc[ok_es])
        if hetero:
            # One factor so the per-row spread is calibrated on the early-stopping window.
            k = float(np.sqrt(np.mean(((y_es - d_es) / s_es) ** 2)))
            sigma = None
        else:
            k, sigma = 1.0, float(np.sqrt(np.mean((d_es - y_es) ** 2)))

        def mu_sd(part: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
            d, s = raw(part)
            base = part["drought_score"].to_numpy("float64")
            mu = np.where(np.isnan(base), part["score_clim_ahead"].to_numpy("float64"), base + d)
            return mu, (k * s if hetero else np.full(len(part), sigma))

        def mu_of(part: pd.DataFrame) -> np.ndarray:
            return mu_sd(part)[0]

        p_tr, p_va = band_proba(*mu_sd(tr)), band_proba(*mu_sd(va))
        sigma = sigma if sigma is not None else float(np.median(mu_sd(es)[1]))
        y_tr_c, y_va_c = tr[TARGET_COLUMN].to_numpy(int), va[TARGET_COLUMN].to_numpy(int)
        best = int(model.get_best_iteration() or model.tree_count_ - 1) + 1
        fold_dir = outdir / "runs" / name
        fold_dir.mkdir(parents=True, exist_ok=True)
        np.savez_compressed(fold_dir / f"{fold['name']}.npz", p_va=p_va.astype("float32"), y_va=y_va_c,
                            today_va=va["drought_class"].astype("float64").to_numpy(),
                            region_va=va["region_id"].astype(str).to_numpy(),
                            date_va=va["observation_date"].to_numpy().astype("datetime64[D]").astype(str),
                            cw=REG_CW, p_tr=p_tr.astype("float32"), y_tr=y_tr_c,
                            today_tr=tr["drought_class"].astype("float64").to_numpy(), best_iteration=best,
                            sigma=sigma)
        m = metrics(y_va_c, p_va)
        row = {"fold": fold["name"], "best_iteration": best, "sigma_es": round(sigma, 3),
               "rmse_val_change": round(float(np.sqrt(np.nanmean((mu_of(va) - va["target_score"].to_numpy("float64")) ** 2))), 3),
               "rmse_val_no_change": round(float(np.sqrt(np.nanmean((va["drought_score"] - va["target_score"]).to_numpy("float64") ** 2))), 3),
               "validation_argmax": m, "seconds": round(time.perf_counter() - t0)}
        summary_rows.append(row)
        print(f"  {name} {fold['name']} best_it {best} sigma {sigma:.2f} rmse {row['rmse_val_change']} "
              f"(no change {row['rmse_val_no_change']}) F1 {m['f1_macro']} {row['seconds']}s", flush=True)
    result = {"name": name, "kind": "score_regression", "features": feats, "n_features": len(feats),
              "folds": summary_rows,
              "summary": {"mean_argmax_f1_macro": round(float(np.mean([r["validation_argmax"]["f1_macro"]
                                                                        for r in summary_rows])), 4)}}
    (outdir / "runs" / name / "result.json").write_text(json.dumps(result, indent=1, default=str))
    return result


def regression_learning_curve(name: str, folds: list[dict], feats: list[str], seed: int, setting: dict,
                              params: dict | None = None, iterations: int = 2000, every: int = 100,
                              train_sample: int = 60_000) -> dict:
    """Learning curves of a score-regression run, trained PAST its early-stopping point.

    Same split and settings as run_regression, but use_best_model=False and a
    fixed number of trees, so the curves show what happens after the point
    early stopping (100 rounds on the independent window) would have chosen.
    Per iteration: RMSE of the 7-day score change on training, early-stopping
    and validation rows. Every `every` trees: served accuracy / macro F1 /
    per-class F1 at the run's decision `setting`, with sigma re-estimated on
    the early-stopping window at that tree count, as the production export does.
    """
    from catboost import CatBoostRegressor, Pool

    alpha = class_alpha(setting["alpha_normal"], setting["alpha_severe"], setting["alpha_watch_moderate"])
    out = {"name": name, "setting": setting, "iterations": iterations, "every": every, "folds": []}
    for fold in folds:
        t0 = time.perf_counter()
        tr, es = es_split(fold["training"])
        va = fold["validation"]
        tr_s = tr.sample(n=min(train_sample, len(tr)), random_state=seed).reset_index(drop=True)
        ok = {n: (p["target_score"].notna() & p["drought_score"].notna()).to_numpy()
              for n, p in (("training", tr), ("early_stopping", es), ("validation", va))}
        change = {n: (p["target_score"] - p["drought_score"]).to_numpy("float64")
                  for n, p in (("training", tr), ("early_stopping", es), ("validation", va))}
        p = {"depth": 6, "learning_rate": 0.03, "l2_leaf_reg": 3.0, "loss_function": "RMSE",
             "thread_count": BASE_PARAMS["thread_count"], **(params or {})}
        model = CatBoostRegressor(**p, iterations=iterations, use_best_model=False, random_seed=seed, verbose=0,
                                  allow_writing_files=False)
        model.fit(Pool(tr.loc[ok["training"], feats], change["training"][ok["training"]]),
                  eval_set=Pool(es.loc[ok["early_stopping"], feats], change["early_stopping"][ok["early_stopping"]]))
        ev = model.get_evals_result()
        rmse = {"training": ev["learn"]["RMSE"], "early_stopping": ev["validation"]["RMSE"],
                "validation": model.eval_metrics(Pool(va.loc[ok["validation"], feats],
                                                      change["validation"][ok["validation"]]), ["RMSE"])["RMSE"]}
        # The tree count production early stopping (100 rounds, independent window) would keep.
        es_curve = np.asarray(rmse["early_stopping"])
        best_i, stop = 0, len(es_curve)
        for i, v in enumerate(es_curve):
            if v < es_curve[best_i]:
                best_i = i
            elif i - best_i >= 100:
                stop = i + 1
                break
        parts = {"training": tr_s, "early_stopping": es, "validation": va}
        gens = {n: model.staged_predict(part[feats], eval_period=every) for n, part in parts.items()}
        served_curve = {n: {"accuracy": [], "f1_macro": [], "per_class_f1": {c: [] for c in NAMES[:4]}} for n in parts}
        ticks, it = [], every
        while True:
            try:
                staged = {n: next(g) for n, g in gens.items()}
            except StopIteration:
                break
            ticks.append(min(it, model.tree_count_))
            es_ok = ok["early_stopping"]
            sigma = float(np.sqrt(np.mean((staged["early_stopping"][es_ok] - change["early_stopping"][es_ok]) ** 2)))
            for n, part in parts.items():
                base = part["drought_score"].to_numpy("float64")
                mu = np.where(np.isnan(base), part["score_clim_ahead"].to_numpy("float64"), base + staged[n])
                pr = decide(band_proba(mu, sigma), part["drought_class"].astype("float64").to_numpy(), REG_CW,
                            alpha, setting["blend"])
                y, pred = part[TARGET_COLUMN].to_numpy(int), pr.argmax(1)
                s = served_curve[n]
                s["accuracy"].append(round(float((pred == y).mean()), 4))
                s["f1_macro"].append(round(_fast_macro_f1(y, pred), 4))
                cm = np.bincount(y * N + pred, minlength=N * N).reshape(N, N)
                for k, c in enumerate(NAMES[:4]):
                    tp, fp, fn = cm[k, k], cm[:, k].sum() - cm[k, k], cm[k].sum() - cm[k, k]
                    s["per_class_f1"][c].append(round(float(2 * tp / (2 * tp + fp + fn)) if tp + fp + fn else 0.0, 4))
            it += every
        row = {"fold": fold["name"], "best_iteration": best_i + 1, "early_stopping_stop": stop,
               "rmse_every_10": {n: [round(float(v), 4) for v in c[9::10]] for n, c in rmse.items()},
               "served_iterations": ticks, "served": served_curve,
               "rows": {n: int(len(part)) for n, part in parts.items()}, "seconds": round(time.perf_counter() - t0)}
        out["folds"].append(row)
        print(f"  curves {name} {fold['name']} best {best_i + 1} (stop {stop}) "
              f"val rmse at best {rmse['validation'][best_i]:.3f} at end {rmse['validation'][-1]:.3f} "
              f"min {min(rmse['validation']):.3f}@{int(np.argmin(rmse['validation'])) + 1} {row['seconds']}s", flush=True)
    return out


#: Per-class decision search (offline, from the saved fold probabilities).
#: alpha_N / alpha_S correct the Normal / Severe weighting separately, alpha_WM
#: the Watch / Moderate pair; b is the persistence blend.
CLASS_ALPHA_GRID = {
    "N": (0.0, 0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5),
    "S": (0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.75, 1.0),
    "WM": (0.0, 0.5, 1.0),
    "b": (0.0, 0.1, 0.2, 0.3),
}


def _fast_macro_f1(y: np.ndarray, pred: np.ndarray) -> float:
    present = np.unique(y)
    cm = np.bincount(y * N + pred, minlength=N * N).reshape(N, N)
    tp = np.diag(cm)[present].astype(float)
    prec = np.divide(tp, cm[:, present].sum(0), out=np.zeros_like(tp), where=cm[:, present].sum(0) > 0)
    rec = tp / cm[present].sum(1)
    f = np.divide(2 * prec * rec, prec + rec, out=np.zeros_like(tp), where=(prec + rec) > 0)
    return float(f.mean())


def class_alpha(aN: float, aS: float, aWM: float) -> np.ndarray:
    return np.array([aN, aWM, aWM, aS, 0.0])


def decision_search(fold_files: list[Path]) -> dict:
    """Per-class prior correction + blend, chosen on the folds' mean macro F1; each fold
    reported at the setting chosen on the other folds (leave-one-fold-out)."""
    folds = [np.load(f, allow_pickle=True) for f in fold_files]
    keys = [(aN, aS, aWM, b) for aN in CLASS_ALPHA_GRID["N"] for aS in CLASS_ALPHA_GRID["S"]
            for aWM in CLASS_ALPHA_GRID["WM"] for b in CLASS_ALPHA_GRID["b"]]
    scores = np.zeros((len(folds), len(keys)))
    for i, z in enumerate(folds):
        p, y, t, cw = z["p_va"].astype(float), z["y_va"], z["today_va"], z["cw"]
        for j, (aN, aS, aWM, b) in enumerate(keys):
            scores[i, j] = _fast_macro_f1(y, decide(p, t, cw, class_alpha(aN, aS, aWM), b).argmax(1))

    def best(rows: np.ndarray) -> int:
        mean = scores[rows].mean(0)
        top = np.round(mean, 4).max()
        # Ties: the smallest blend, then the smallest corrections (closest to the trained model).
        cands = [j for j in range(len(keys)) if round(mean[j], 4) == top]
        return min(cands, key=lambda j: (keys[j][3], sum(keys[j][:3])))

    all_rows = np.arange(len(folds))
    j_all = best(all_rows)
    out = {"setting": dict(zip(("alpha_normal", "alpha_severe", "alpha_watch_moderate", "blend"), keys[j_all])),
           "mean_f1_macro_at_setting": round(float(scores[:, j_all].mean()), 4), "folds": []}
    for i, (f, z) in enumerate(zip(fold_files, folds)):
        j = best(all_rows[all_rows != i]) if len(folds) > 1 else j_all
        aN, aS, aWM, b = keys[j]
        cw = z["cw"]
        va = metrics(z["y_va"], decide(z["p_va"].astype(float), z["today_va"], cw, class_alpha(aN, aS, aWM), b))
        row = {"fold": f.stem, "lofo_setting": dict(zip(("alpha_normal", "alpha_severe", "alpha_watch_moderate",
                                                           "blend"), keys[j])), "validation_served": va}
        if "p_tr" in z:
            tr = metrics(z["y_tr"], decide(z["p_tr"].astype(float), z["today_tr"], cw, class_alpha(aN, aS, aWM), b))
            row["training_served"] = tr
            row["gap_served"] = {k: round(tr[k] - va[k], 4) for k in ("accuracy", "f1_macro", "f1_weighted")}
        out["folds"].append(row)
    val = [r["validation_served"] for r in out["folds"]]
    out["mean_lofo_f1_macro"] = round(float(np.mean([v["f1_macro"] for v in val])), 4)
    out["fold_lofo_f1_macro"] = [v["f1_macro"] for v in val]
    out["worst_fold_f1_macro"] = min(v["f1_macro"] for v in val)
    out["mean_accuracy"] = round(float(np.mean([v["accuracy"] for v in val])), 4)
    out["mean_f1_weighted"] = round(float(np.mean([v["f1_weighted"] for v in val])), 4)
    out["per_class_mean"] = {c: {k: round(float(np.mean([v["per_class"][c][k] for v in val])), 4)
                                 for k in ("precision", "recall", "f1")} for c in NAMES[:4]}
    if all("training_served" in r for r in out["folds"]):
        out["mean_train_f1_macro"] = round(float(np.mean([r["training_served"]["f1_macro"] for r in out["folds"]])), 4)
        out["mean_gap_f1_macro"] = round(float(np.mean([r["gap_served"]["f1_macro"] for r in out["folds"]])), 4)
    return out


def select(results: dict[str, dict], baseline: str = "E00_baseline") -> dict:
    """Apply SELECTION. Returns the ranking with each config's guardrail verdicts."""
    base = results[baseline]["summary"]
    g = SELECTION["guardrails"]
    rows = []
    for name, r in results.items():
        s = r["summary"]
        checks = {
            "watch_ok": s["per_class_mean"]["Watch"]["f1"] >= base["per_class_mean"]["Watch"]["f1"] - g["watch_moderate_f1_max_drop"],
            "moderate_ok": s["per_class_mean"]["Moderate"]["f1"] >= base["per_class_mean"]["Moderate"]["f1"] - g["watch_moderate_f1_max_drop"],
            "normal_precision_ok": s["per_class_mean"]["Normal"]["precision"] >= base["per_class_mean"]["Normal"]["precision"] - 1e-9,
            "severe_precision_ok": s["per_class_mean"]["Severe"]["precision"] >= base["per_class_mean"]["Severe"]["precision"] - 1e-9,
            "worst_fold_ok": s["worst_fold_f1_macro"] >= base["worst_fold_f1_macro"] - g["worst_fold_max_drop"],
        }
        why_not = r.get("ineligible")
        rows.append({"name": name, "mean_lofo_f1_macro": s["mean_lofo_f1_macro"],
                     "passes": all(checks.values()) and not why_not, "checks": checks,
                     "n_features": r["n_features"], **({"ineligible": why_not} if why_not else {})})
    rows.sort(key=lambda x: -x["mean_lofo_f1_macro"])
    passing = [x for x in rows if x["passes"]]
    winner = None
    if passing:
        top = passing[0]["mean_lofo_f1_macro"]
        near = [x for x in passing if top - x["mean_lofo_f1_macro"] <= SELECTION["tie"]]
        winner = min(near, key=lambda x: (x["n_features"], -x["mean_lofo_f1_macro"]))["name"]
    return {"rule": SELECTION, "ranking": rows, "winner": winner}


def grouped_regression_eval(name: str, fold: dict, feats: list[str], seed: int, params: dict,
                            setting: dict, k: int = 5) -> dict:
    """grouped_district_eval for a score-regression run: the same five district
    groups (same seed), production training code (models/score_regression.py),
    scored at the run's frozen decision setting (decision.json)."""
    from models import score_regression as sr

    regions = np.array(sorted(fold["training"]["region_id"].astype(str).unique()))
    rng = np.random.default_rng(seed)
    groups = np.array_split(rng.permutation(regions), k)
    tr_all, va = fold["training"], fold["validation"]
    kw = dict(horizon_days=HORIZON, seed=seed, params=params, early_stopping_days=ES_DAYS,
              thread_count=BASE_PARAMS["thread_count"])
    full = sr.train(tr_all, feats, **kw)
    y_all, p_unseen, p_seen, today, region = [], [], [], [], []
    for g in groups:
        keep = ~tr_all["region_id"].astype(str).isin(g)
        m = sr.train(tr_all[keep].reset_index(drop=True), feats, **kw)
        v = va[va["region_id"].astype(str).isin(g)]
        y_all.append(v[TARGET_COLUMN].to_numpy(int))
        p_unseen.append(m.proba(v))
        p_seen.append(full.proba(v))
        today.append(v["drought_class"].astype("float64").to_numpy())
        region.append(v["region_id"].astype(str).to_numpy())
        print(f"  grouped {name}: group of {len(g)} districts done", flush=True)
    y, t = np.concatenate(y_all), np.concatenate(today)
    alpha = class_alpha(setting["alpha_normal"], setting["alpha_severe"], setting["alpha_watch_moderate"])
    out = {"fold": fold["name"], "groups": k, "rows": int(len(y)), "setting": setting}
    for label, p in (("unseen_districts", np.concatenate(p_unseen)), ("seen_districts", np.concatenate(p_seen))):
        served_p = decide(p, t, REG_CW, alpha, setting["blend"])
        out[label] = {"served": metrics(y, served_p)}
        # Per district macro F1, to see whether a few districts carry the loss.
        reg = np.concatenate(region)
        pred = served_p.argmax(1)
        out[label]["per_district_f1"] = {r: round(macro_f1(y[reg == r], pred[reg == r]), 4) for r in np.unique(reg)}
    return out


# --------------------------------------------------------------------- data
def load_frame(cache: Path | None, as_of: date, years: int, artifact: dict) -> tuple[pd.DataFrame, dict]:
    config = fs.config_from_state(artifact["fit_state"])
    if cache and cache.exists():
        frame = pd.read_parquet(cache)
        info = {"source": f"cache {cache.name}"}
    else:
        obs, info = load_all_observations("db", Path("unused"), "archive")
        frame = labelled_frame(obs, config)
    frame["observation_date"] = pd.to_datetime(frame["observation_date"])
    frame = frame[frame[TARGET_COLUMN].notna()]
    frame = frame[frame["observation_date"] >= rolling_window_start(as_of, years)]
    frame = frame.sort_values(["observation_date", "region_id"]).reset_index(drop=True)
    return frame, info


def grouped_district_eval(cfg: Config, fold: dict, base_features: list[str], seed: int, k: int = 5,
                          setting: dict | None = None) -> dict:
    """Generalisation to districts the model never trained on.

    Districts are split into k groups. For each group, a model is trained on
    the other groups' training rows (same early stopping as the experiment)
    and scored on that group's validation rows; a model trained on all
    districts is scored on the same rows. Rows are pooled over the groups.
    """
    feats = feature_set(cfg.features, base_features)
    regions = np.array(sorted(fold["training"]["region_id"].astype(str).unique()))
    rng = np.random.default_rng(seed)
    groups = np.array_split(rng.permutation(regions), k)
    tr_all, va = fold["training"], fold["validation"]
    tr, es = es_split(tr_all) if cfg.es == "inner" else (tr_all, va)
    full = fit(cfg, tr, es, feats, seed)
    y_all, p_unseen, p_seen, today = [], [], [], []
    for g in groups:
        keep_tr = ~tr["region_id"].astype(str).isin(g)
        keep_es = ~es["region_id"].astype(str).isin(g)
        m = fit(cfg, tr[keep_tr].reset_index(drop=True), es[keep_es].reset_index(drop=True), feats, seed)
        v = va[va["region_id"].astype(str).isin(g)]
        y_all.append(v[TARGET_COLUMN].to_numpy(int))
        p_unseen.append(proba_of(m, v[feats]))
        p_seen.append(proba_of(full, v[feats]))
        today.append(v["drought_class"].astype("float64").to_numpy())
    y = np.concatenate(y_all)
    t = np.concatenate(today)
    cw = train_class_weights(tr[TARGET_COLUMN].to_numpy(int), cfg.weighting)
    out = {"fold": fold["name"], "groups": k, "rows": int(len(y))}
    for name, p in (("unseen_districts", np.concatenate(p_unseen)), ("seen_districts", np.concatenate(p_seen))):
        out[name] = {f"{a}|{b}": metrics(y, decide(p, t, cw, a, b)) for a, b in ((0.0, 0.2), (0.5, 0.2), (0.5, 0.1))}
        if setting is not None:
            alpha = class_alpha(setting["alpha_normal"], setting["alpha_severe"], setting["alpha_watch_moderate"])
            out[name]["served"] = metrics(y, decide(p, t, cw, alpha, setting["blend"]))
    out["setting"] = setting
    return out


def prepare(frame: pd.DataFrame, artifact: dict) -> tuple[pd.DataFrame, dict[str, pd.DataFrame], dict]:
    """Derived feature columns, the production split, and the holdout dropped."""
    parts = rolling_split(frame, holdout_days=365, val_days=365, horizon_days=HORIZON)
    windows = {k: window(v) for k, v in parts.items()}
    holdout_start = pd.Timestamp(windows["holdout"]["start"])
    dev = frame[frame["observation_date"] < holdout_start].reset_index(drop=True)
    del parts
    fit_end = pd.Timestamp(artifact["fit_state"]["config"]["train_end"])
    clim_day = artifact["fit_state"]["lst_climatology"]
    base = dev[dev["observation_date"] <= fit_end]
    night = base.groupby([base["region_id"].astype(str), base["observation_date"].dt.month])["lst_night_c"].mean()
    clim_night = {f"{r}|{m}": float(v) for (r, m), v in night.items() if pd.notna(v)}
    dev = add_corrected_lst(dev, clim_day, clim_night)
    dev = add_transition_features(dev)
    return dev, windows, {"clim_night_regions": len(clim_night)}


def attach_geo(dev: pd.DataFrame, path: Path | None) -> pd.DataFrame:
    if path and path.exists():
        return add_geo(dev, json.loads(path.read_text()))
    return dev


def main(argv=None) -> int:
    from serving.export_model import ARTIFACT

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", type=Path)
    ap.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 12, 3),
                    help="rolling-window date; default = the a4bf76ca promotion run, for like-for-like folds")
    ap.add_argument("--years", type=int, default=10)
    ap.add_argument("--folds", type=int, default=3)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--only", nargs="*")
    ap.add_argument("--curves", nargs="*", default=["E00_baseline"], help="configs that record learning curves")
    ap.add_argument("--artifact", type=Path, default=ARTIFACT)
    ap.add_argument("--centroids", type=Path, help="JSON {region_id: {lat, lon}} for the geographic feature set")
    ap.add_argument("--grouped", nargs="*", default=[], help="configs to also score on unseen districts (last fold)")
    ap.add_argument("--decide", nargs="*", help="only re-run the per-class decision search for these runs")
    ap.add_argument("--threads", type=int, default=-1, help="CatBoost threads (-1 = all cores)")
    ap.add_argument("--regression", nargs="*", default=[],
                    help="score-regression runs as name=featureset (e.g. R00_score_base47=base47)")
    ap.add_argument("--grouped-regression", nargs="*", default=[],
                    help="name=featureset[:k=v,...] of a finished regression run: unseen-district check, last fold")
    ap.add_argument("--regression-curves", nargs="*", default=[],
                    help="name=featureset[:k=v,...] of a finished regression run: learning curves past early stopping")
    ap.add_argument("--out", type=Path, default=Path("results") / "investigation_2026_12" / "experiments")
    args = ap.parse_args(argv)

    if args.decide is not None:
        names = args.decide or sorted(p.name for p in (args.out / "runs").iterdir() if p.is_dir())
        table = {}
        for name in names:
            files = sorted((args.out / "runs" / name).glob("val_*.npz"))
            if not files:
                continue
            d = decision_search(files)
            (args.out / "runs" / name / "decision.json").write_text(json.dumps(d, indent=1))
            table[name] = {k: d[k] for k in ("setting", "mean_lofo_f1_macro", "fold_lofo_f1_macro",
                                             "worst_fold_f1_macro", "mean_accuracy", "per_class_mean")}
            table[name]["mean_gap_f1_macro"] = d.get("mean_gap_f1_macro")
            print("DECISION " + json.dumps({"name": name, **table[name]}), flush=True)
        results = {n: {"summary": {**t, "per_class_mean": t["per_class_mean"]}, "n_features": None} for n, t in table.items()}
        for n in results:
            rj = args.out / "runs" / n / "result.json"
            rj_data = json.loads(rj.read_text()) if rj.exists() else {}
            results[n]["n_features"] = rj_data.get("n_features", 99)
            if (rj_data.get("config") or {}).get("es") == "fold":
                # Early-stopped on the fold it is scored on: its fold scores are
                # optimistic, so it measures that optimism and cannot be selected.
                results[n]["ineligible"] = "early stopping on the scored fold (diagnostic run)"
        if "E00_baseline" in results:
            sel = select(results)
            (args.out / "selection.json").write_text(json.dumps(sel, indent=1))
            print("SELECTION " + json.dumps(sel["ranking"][:8]) + " WINNER " + str(sel["winner"]), flush=True)
        return 0

    BASE_PARAMS["thread_count"] = args.threads
    artifact = json.loads(args.artifact.read_text())
    frame, info = load_frame(args.cache, args.as_of, args.years, artifact)
    dev, windows, extra = prepare(frame, artifact)
    dev = attach_geo(dev, args.centroids)
    assert dev["observation_date"].max() < pd.Timestamp(windows["holdout"]["start"]), "holdout leaked into dev"
    folds = walk_forward(dev, pd.Timestamp(windows["validation"]["start"]), args.folds)
    args.out.mkdir(parents=True, exist_ok=True)
    header = {"as_of": str(args.as_of), "years": args.years, "windows": windows, "data": info,
              "holdout_read": False, "folds": [{"name": f["name"], "training": window(f["training"]),
                                                "validation": window(f["validation"])} for f in folds],
              "selection": SELECTION, "es_days": ES_DAYS, "alpha_grid": ALPHA_GRID, "blend_grid": BLEND_GRID}
    (args.out / "setup.json").write_text(json.dumps(header, indent=1, default=str))
    print(json.dumps(header["folds"]), flush=True)

    def parse_spec(spec: str) -> tuple[str, str, dict]:
        # name=featureset[:key=value,key=value]  e.g. R03=lst_corrected:loss_function=RMSEWithUncertainty
        name, rest = spec.split("=", 1)
        fset, _, kv = rest.partition(":")
        params = {}
        for item in filter(None, kv.split(",")):
            k, v = item.split("=", 1)
            try:
                params[k] = float(v) if "." in v else int(v)
            except ValueError:
                params[k] = v
        return name, fset, params

    for spec in args.grouped_regression:
        name, fset, params = parse_spec(spec)
        setting = json.loads((args.out / "runs" / name / "decision.json").read_text())["setting"]
        print(f"--- grouped {name} ({fset}, {params}) at {setting}", flush=True)
        g = grouped_regression_eval(name, folds[-1], feature_set(fset, artifact["features"]), args.seed, params, setting)
        (args.out / "runs" / name / "grouped.json").write_text(json.dumps(g, indent=1))
        print("GROUPED " + json.dumps({"name": name, **{k: v["served"]["f1_macro"] for k, v in g.items()
                                                       if isinstance(v, dict) and "served" in v}}), flush=True)

    if args.regression or args.regression_curves:
        dev = add_target_score(dev)
        folds = walk_forward(dev, pd.Timestamp(windows["validation"]["start"]), args.folds)
    for spec in args.regression_curves:
        name, fset, params = parse_spec(spec)
        setting = json.loads((args.out / "runs" / name / "decision.json").read_text())["setting"]
        print(f"--- curves {name} ({fset}, {params}) at {setting}", flush=True)
        c = regression_learning_curve(name, folds, feature_set(fset, artifact["features"]), args.seed, setting, params)
        (args.out / f"curves_{name}.json").write_text(json.dumps(c, separators=(",", ":")))
        print("CURVES " + json.dumps({"name": name, "folds": [{k: f[k] for k in ("fold", "best_iteration",
                                                                               "early_stopping_stop")}
                                                             for f in c["folds"]]}), flush=True)
    if args.regression:
        for spec in args.regression:
            name, fset, params = parse_spec(spec)
            print(f"--- {name} (score regression, {fset}, {params})", flush=True)
            r = run_regression(name, folds, feature_set(fset, artifact["features"]), args.seed, args.out,
                               params=params)
            r["params"] = params
            (args.out / "runs" / name / "result.json").write_text(json.dumps(r, indent=1, default=str))
            print("REGRESSION " + json.dumps({"name": name, **r["summary"],
                                              "folds": [{k: f[k] for k in ("fold", "best_iteration", "sigma_es",
                                                                           "rmse_val_change", "rmse_val_no_change")}
                                                        for f in r["folds"]]}), flush=True)

    results = {}
    for cfg in CONFIGS:
        if args.only is not None and cfg.name not in args.only:
            continue
        if args.only is None and (args.regression or args.regression_curves or args.grouped_regression):
            continue
        print(f"--- {cfg.name} ({cfg.exp_id()})", flush=True)
        results[cfg.name] = run_config(cfg, folds, artifact["features"], args.seed, args.out,
                                       curves=cfg.name in (args.curves or []))
        print("SUMMARY " + json.dumps({"name": cfg.name, **results[cfg.name]["summary"]}), flush=True)
    by_name = {c.name: c for c in CONFIGS}
    for name in args.grouped or []:
        print(f"--- grouped {name}", flush=True)
        dj = args.out / "runs" / name / "decision.json"
        setting = json.loads(dj.read_text())["setting"] if dj.exists() else None
        g = grouped_district_eval(by_name[name], folds[-1], artifact["features"], args.seed, setting=setting)
        (args.out / "runs" / name).mkdir(parents=True, exist_ok=True)
        (args.out / "runs" / name / "grouped.json").write_text(json.dumps(g, indent=1))
        print("GROUPED " + json.dumps({"name": name, **{k: {s: v[s]["f1_macro"] for s in v} for k, v in g.items()
                                                       if isinstance(v, dict) and k != "setting"}}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
