# packages/ml-pipeline/training/experiments_v2.py
"""Round 2 of the December 2026 drought-model investigation.

Round 1 (training/experiments.py, MODEL_INVESTIGATION_2026_12.md) selected a
CatBoost score regression (R01) on three walk-forward validation years. It
then failed the holdout's Normal-precision criterion, and the cause was
visible in validation: in the Normal-poor year (2023-24) it got 0 of 8 Normal
calls right, but the round-1 guardrails only compared three-year means.

This round answers what round 1 left open, on the same folds and with the same
decision search, so every number is comparable with round 1:

* **Baselines:** no change, seasonal persistence, the historical seasonal
  average, and multinomial logistic regression.
* **Other model families:** LightGBM, XGBoost, and Random Forest with balanced
  bootstrap class weights (imbalanced-learn's BalancedRandomForest is not
  installed; `class_weight="balanced_subsample"` is the closest available
  equivalent). Also a LightGBM score regression.
* **Better-founded inputs:** SPI at 1, 6 and 12 months (multi-scale drought,
  WMO practice), the Vegetation Condition Index (Kogan 1995) and a 30-day NDVI
  trend.
* **A season-aware spread** for the score regression. Round 1 estimated one sd
  on the Mar–Sep early-stopping window, which is too wide in calm months.
* **An ensemble** of the regression and the best classifier.

The selection rule, with **per-year** guardrails and a calibration guardrail,
is written to `preregistration.json` before any model is trained and is not
changed afterwards. The holdout year is never loaded by this module's
experiment path: `prepare()` drops it before anything else runs.

Usage (from packages/ml-pipeline):
    python -m training.experiments_v2 --cache <frame.parquet> --out <dir> --preregister
    python -m training.experiments_v2 --cache ... --out ... --run B_baselines M_lgbm_clf ...
    python -m training.experiments_v2 --out ... --select
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess import features as pf
from training import experiments as E

N, NAMES, HORIZON = E.N, E.NAMES, E.HORIZON
TARGET = E.TARGET_COLUMN

# ------------------------------------------------------------ pre-registration
SELECTION_V2 = {
    "primary": "mean leave-one-fold-out served macro F1 over the three validation years",
    "baseline_model": "E00_baseline (a4bf76ca's settings)",
    "per_year_guardrails_vs_E00": {
        "watch_f1_max_drop": 0.01,
        "moderate_f1_max_drop": 0.01,
        "normal_precision_no_drop": True,
        "severe_precision_no_drop": True,
        "macro_f1_max_drop": 0.01,
        "note": "every one of the three validation years, not the mean; no Normal call counts as precision 0",
    },
    "calibration_guardrail": "mean served top-label ECE (15 bins) at most E00's + 0.02",
    "tie": 0.002,
    "tie_break": "fewer inputs, then higher mean LOFO macro F1",
    "if_none_pass": "no new candidate; the served model stays",
    "holdout_acceptance": "unchanged from 2026-12-04 (results/investigation_2026_12/frozen_selection.json): served "
                          "macro F1 >= a4bf76ca; Normal and Severe precision >= a4bf76ca; Watch and Moderate F1 >= "
                          "a4bf76ca - 0.02; served macro F1 > no change",
    "holdout_note": "the 2025-09-24..2026-09-23 year was read once on 2026-12-04; no newer labelled year exists "
                    "(CHIRPS 2026 incomplete), so the final check of this round is a disclosed second reading of it",
}

MULTI = ("spi_1month", "spi_6month", "spi_12month", "vci", "ndvi_trend30")


# -------------------------------------------------------------- new features
def _daily_grid(dev: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    """One row per district per calendar day (missing days NaN), sorted region, date."""
    parts = []
    for rid, g in dev[["region_id", "observation_date", *cols]].groupby("region_id", sort=False):
        g = g.set_index("observation_date").sort_index()
        full = g.reindex(pd.date_range(g.index.min(), g.index.max(), freq="D"))
        full["region_id"] = rid
        parts.append(full.rename_axis("observation_date").reset_index())
    return pd.concat(parts, ignore_index=True)


def add_multi_scale(dev: pd.DataFrame, fit_end: pd.Timestamp) -> pd.DataFrame:
    """SPI-1/6/12, VCI and a 30-day NDVI trend; every statistic fitted on dates <= fit_end.

    Rolling sums run on a complete daily calendar, so a missing day can only
    make a value NaN, never stretch a window. Each value reads its own day and
    earlier days only.
    """
    grid = _daily_grid(dev, ["rainfall_mm", "ndvi_rolling30", "ndvi_rolling7"])
    for days, name in ((30, "spi_1month"), (180, "spi_6month"), (365, "spi_12month")):
        grid[name] = pf.compute_spi(grid, days, fit_end.date()).to_numpy()
    month = grid["observation_date"].dt.month
    fit = grid["observation_date"] <= fit_end
    lo = grid[fit].groupby([grid["region_id"], month])["ndvi_rolling30"].min()
    hi = grid[fit].groupby([grid["region_id"], month])["ndvi_rolling30"].max()
    key = pd.MultiIndex.from_arrays([grid["region_id"], month])
    lo_v, hi_v = lo.reindex(key).to_numpy(), hi.reindex(key).to_numpy()
    rng = np.where(hi_v - lo_v > 1e-6, hi_v - lo_v, np.nan)
    grid["vci"] = 100.0 * (grid["ndvi_rolling30"].to_numpy() - lo_v) / rng
    grid["ndvi_trend30"] = grid["ndvi_rolling7"] - grid.groupby("region_id")["ndvi_rolling7"].shift(30)
    keep = grid[["region_id", "observation_date", *MULTI]]
    return dev.merge(keep, on=["region_id", "observation_date"], how="left")


def feature_list(name: str, base: list[str]) -> list[str]:
    if name == "lst_corrected_multi":
        return E.feature_set("lst_corrected", base) + list(MULTI)
    return E.feature_set(name, base)


# ------------------------------------------------------------------ folds
def fold_masks(dev: pd.DataFrame, val_start: pd.Timestamp, n: int = 3, val_days: int = 365):
    """The same walk-forward folds as experiments.walk_forward, as boolean masks (no copies)."""
    d = dev["observation_date"]
    gap = pd.Timedelta(days=HORIZON)
    out = []
    for k in range(n - 1, -1, -1):
        start = val_start - pd.Timedelta(days=val_days * k)
        end = start + pd.Timedelta(days=val_days)
        tr = (d < start - gap).to_numpy()
        trd = d[tr]
        es_start = trd.max() - pd.Timedelta(days=E.ES_DAYS - 1)
        fit = tr & (d < es_start - gap).to_numpy()
        es = tr & (d >= es_start).to_numpy()
        out.append({"name": f"val_{start.date()}", "train_all": tr, "fit": fit, "es": es,
                    "val": ((d >= start) & (d < end - gap)).to_numpy()})
    return out


def _save(outdir: Path, run: str, fold: str, p_va, y_va, today_va, region_va, date_va, cw, p_tr, y_tr, today_tr,
          extra: dict | None = None) -> None:
    d = outdir / "runs" / run
    d.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(d / f"{fold}.npz", p_va=np.asarray(p_va, "float32"), y_va=y_va, today_va=today_va,
                        region_va=region_va, date_va=date_va, cw=cw, p_tr=np.asarray(p_tr, "float32"), y_tr=y_tr,
                        today_tr=today_tr, **(extra or {}))


def _part(dev, mask, cols):
    return dev.loc[mask, cols]


def _today(part):
    return part["drought_class"].astype("float64").to_numpy()


def _ids(part):
    return (part["region_id"].astype(str).to_numpy(),
            part["observation_date"].to_numpy().astype("datetime64[D]").astype(str))


def one_hot(cls: np.ndarray) -> np.ndarray:
    p = np.full((len(cls), N), 1e-6)
    p[np.arange(len(cls)), cls] = 1.0
    return p / p.sum(1, keepdims=True)


# --------------------------------------------------------------- baselines
def run_baselines(dev: pd.DataFrame, folds: list[dict], feats: list[str], outdir: Path, threads: int) -> None:
    """B01 no change, B02 seasonal persistence, B03 seasonal average, B04 logistic regression."""
    from sklearn.linear_model import LogisticRegression

    last_year = dev[["region_id", "observation_date", "drought_class"]].copy()
    # class on (target date - 365 days) = (row date + 7 - 365)
    last_year["observation_date"] += pd.Timedelta(days=365 - HORIZON)
    last_year = last_year.rename(columns={"drought_class": "class_last_year"})
    dev = dev.merge(last_year, on=["region_id", "observation_date"], how="left")
    for f in folds:
        cols = list(dict.fromkeys([*feats, TARGET, "drought_class", "class_last_year", "score_clim_ahead",
                                   "region_id", "observation_date"]))
        tr, va = _part(dev, f["train_all"], cols), _part(dev, f["val"], cols)
        y_tr, y_va = tr[TARGET].to_numpy(int), va[TARGET].to_numpy(int)
        majority = int(np.bincount(y_tr).argmax())
        reg, dt = _ids(va)

        def fill(x):
            x = np.asarray(x, "float64")
            return np.where(np.isnan(x), majority, x).astype(int)

        clim_cls = lambda s: np.digitize(-np.asarray(s, "float64"), [-79.5, -59.5, -39.5, -19.5])  # noqa: E731
        rules = {
            "B01_no_change": (fill(va["drought_class"]), fill(tr["drought_class"])),
            "B02_seasonal_persistence": (fill(va["class_last_year"]), fill(tr["class_last_year"])),
            "B03_seasonal_average": (fill(np.where(va["score_clim_ahead"].isna(), np.nan, clim_cls(va["score_clim_ahead"]))),
                                     fill(np.where(tr["score_clim_ahead"].isna(), np.nan, clim_cls(tr["score_clim_ahead"])))),
        }
        for name, (pv, pt) in rules.items():
            # rules are not tuned: one-hot probabilities, no prior correction, no blend in the grid
            _save(outdir, name, f["name"], one_hot(pv), y_va, _today(va), reg, dt, np.ones(N), one_hot(pt), y_tr,
                  _today(tr))
        t0 = time.perf_counter()
        X_tr = tr[feats].to_numpy("float64")
        med = np.nanmedian(X_tr, axis=0)
        med = np.where(np.isnan(med), 0.0, med)
        mu = np.nanmean(np.where(np.isnan(X_tr), med, X_tr), axis=0)
        sd = np.nanstd(np.where(np.isnan(X_tr), med, X_tr), axis=0)
        sd = np.where(sd > 0, sd, 1.0)

        def prep(X):
            X = np.where(np.isnan(X), med, X)
            return (X - mu) / sd

        lr = LogisticRegression(max_iter=400, class_weight="balanced", C=1.0)
        present = np.unique(y_tr)
        lr.fit(prep(X_tr), y_tr)

        def proba(X):
            p = np.full((len(X), N), 1e-9)
            p[:, present] = lr.predict_proba(prep(X))
            return p / p.sum(1, keepdims=True)

        cw = E.train_class_weights(y_tr, "balanced")
        _save(outdir, "B04_logistic", f["name"], proba(va[feats].to_numpy("float64")), y_va, _today(va), reg, dt, cw,
              proba(X_tr), y_tr, _today(tr))
        print(f"  baselines {f['name']} logistic {time.perf_counter() - t0:.0f}s", flush=True)
    for name in ("B01_no_change", "B02_seasonal_persistence", "B03_seasonal_average", "B04_logistic"):
        (outdir / "runs" / name / "meta.json").write_text(json.dumps({"n_features": 0 if name != "B04_logistic"
                                                                      else len(feats), "kind": "baseline"}))


# ----------------------------------------------------------- tree classifiers
def run_classifier(name: str, family: str, dev: pd.DataFrame, folds: list[dict], feats: list[str], outdir: Path,
                   threads: int, seed: int = 42) -> None:
    cols = list(dict.fromkeys([*feats, TARGET, "drought_class", "region_id", "observation_date"]))
    for f in folds:
        t0 = time.perf_counter()
        fit_p = _part(dev, f["fit"] if family != "rf" else f["train_all"], cols)
        es_p = _part(dev, f["es"], cols)
        va = _part(dev, f["val"], cols)
        y_fit = fit_p[TARGET].to_numpy(int)
        cw = E.train_class_weights(y_fit, "balanced")
        w = cw[y_fit]
        present = np.unique(y_fit)
        remap = {c: i for i, c in enumerate(present)}
        yi = np.array([remap[c] for c in y_fit])
        best = None
        if family == "lgbm":
            import lightgbm as lgb
            y_es = es_p[TARGET].to_numpy(int)
            keep = np.isin(y_es, present)
            m = lgb.LGBMClassifier(objective="multiclass", n_estimators=3000, learning_rate=0.03, num_leaves=31,
                                   min_child_samples=50, reg_lambda=3.0, subsample=0.8, subsample_freq=1,
                                   colsample_bytree=0.8, random_state=seed, n_jobs=threads, verbose=-1)
            m.fit(fit_p[feats], yi, sample_weight=w,
                  eval_set=[(es_p.loc[keep, feats], np.array([remap[c] for c in y_es[keep]]))],
                  eval_sample_weight=[cw[y_es[keep]]],
                  callbacks=[lgb.early_stopping(100, verbose=False)])
            best = int(m.best_iteration_ or m.n_estimators)
            pr = m.predict_proba
        elif family == "xgb":
            import xgboost as xgb
            y_es = es_p[TARGET].to_numpy(int)
            keep = np.isin(y_es, present)
            m = xgb.XGBClassifier(n_estimators=3000, learning_rate=0.03, max_depth=6, subsample=0.8,
                                  colsample_bytree=0.8, reg_lambda=3.0, min_child_weight=5, tree_method="hist",
                                  objective="multi:softprob", eval_metric="mlogloss", early_stopping_rounds=100,
                                  random_state=seed, n_jobs=threads)
            m.fit(fit_p[feats], yi, sample_weight=w,
                  eval_set=[(es_p.loc[keep, feats], np.array([remap[c] for c in y_es[keep]]))],
                  sample_weight_eval_set=[cw[y_es[keep]]], verbose=False)
            best = int(m.best_iteration) + 1
            pr = m.predict_proba
        elif family == "rf":
            from sklearn.ensemble import RandomForestClassifier
            m = RandomForestClassifier(n_estimators=300, max_depth=14, min_samples_leaf=20, max_features="sqrt",
                                       class_weight="balanced_subsample", n_jobs=threads, random_state=seed)
            m.fit(fit_p[feats].to_numpy("float32"), yi)
            best = 300
            pr = lambda X: m.predict_proba(X.to_numpy("float32"))  # noqa: E731
        else:
            raise ValueError(family)

        def proba(part):
            p = np.full((len(part), N), 1e-9)
            p[:, present] = pr(part[feats])
            return p / p.sum(1, keepdims=True)

        reg, dt = _ids(va)
        # RF has no early-stopping carve-out: weights from its own training rows
        _save(outdir, name, f["name"], proba(va), va[TARGET].to_numpy(int), _today(va), reg, dt, cw, proba(fit_p),
              y_fit, _today(fit_p), {"best_iteration": best})
        print(f"  {name} {f['name']} trees {best} {time.perf_counter() - t0:.0f}s", flush=True)
        del m
    (outdir / "runs" / name / "meta.json").write_text(json.dumps({"n_features": len(feats), "kind": family,
                                                                  "features": feats}))


# ----------------------------------------------------------- score regression
def seasonal_ratio(fit_p: pd.DataFrame, es_p: pd.DataFrame) -> dict[int, float]:
    """sd of the 7-day score change by calendar month, relative to the early-stopping window.

    From the fitted rows' observed changes only. The early-stopping sd (the
    model's residual) is then rescaled month by month: calm months get a
    narrower spread, volatile ones a wider one.
    """
    ch = (fit_p["target_score"] - fit_p["drought_score"])
    ok = ch.notna()
    by_m = ch[ok].groupby(fit_p.loc[ok, "observation_date"].dt.month).std()
    es_months = es_p["observation_date"].dt.month
    ref = float(np.sqrt(np.mean(by_m.reindex(es_months).to_numpy() ** 2)))
    return {int(m): float(v / ref) for m, v in by_m.items()}


def run_score_regression(name: str, family: str, dev: pd.DataFrame, folds: list[dict], feats: list[str],
                         outdir: Path, threads: int, sigma_mode: str = "constant", seed: int = 42) -> None:
    cols = list(dict.fromkeys([*feats, TARGET, "drought_class", "drought_score", "target_score", "score_clim_ahead",
                               "region_id", "observation_date"]))
    for f in folds:
        t0 = time.perf_counter()
        fit_p, es_p, va = _part(dev, f["fit"], cols), _part(dev, f["es"], cols), _part(dev, f["val"], cols)
        ok_f = (fit_p["target_score"].notna() & fit_p["drought_score"].notna()).to_numpy()
        ok_e = (es_p["target_score"].notna() & es_p["drought_score"].notna()).to_numpy()
        y_f = (fit_p["target_score"] - fit_p["drought_score"]).to_numpy()[ok_f]
        y_e = (es_p["target_score"] - es_p["drought_score"]).to_numpy()[ok_e]
        if family == "catboost":
            from catboost import CatBoostRegressor, Pool
            m = CatBoostRegressor(depth=6, learning_rate=0.03, l2_leaf_reg=3.0, loss_function="RMSE",
                                  iterations=3000, early_stopping_rounds=100, use_best_model=True,
                                  random_seed=seed, verbose=0, allow_writing_files=False, thread_count=threads)
            m.fit(Pool(fit_p.loc[ok_f, feats], y_f), eval_set=Pool(es_p.loc[ok_e, feats], y_e))
            best = int(m.get_best_iteration() or m.tree_count_ - 1) + 1
        else:
            import lightgbm as lgb
            m = lgb.LGBMRegressor(n_estimators=3000, learning_rate=0.03, num_leaves=31, min_child_samples=50,
                                  reg_lambda=3.0, subsample=0.8, subsample_freq=1, colsample_bytree=0.8,
                                  random_state=seed, n_jobs=threads, verbose=-1)
            m.fit(fit_p.loc[ok_f, feats], y_f, eval_set=[(es_p.loc[ok_e, feats], y_e)],
                  callbacks=[lgb.early_stopping(100, verbose=False)])
            best = int(m.best_iteration_ or 3000)
        d_e = m.predict(es_p.loc[ok_e, feats])
        sigma = float(np.sqrt(np.mean((d_e - y_e) ** 2)))
        ratio = seasonal_ratio(fit_p, es_p) if sigma_mode == "seasonal" else None

        def mu_sd(part):
            d = m.predict(part[feats])
            base = part["drought_score"].to_numpy("float64")
            mu = np.where(np.isnan(base), part["score_clim_ahead"].to_numpy("float64"), base + d)
            if ratio is None:
                sd = np.full(len(part), sigma)
            else:
                sd = sigma * part["observation_date"].dt.month.map(ratio).fillna(1.0).to_numpy()
            return mu, sd

        reg, dt = _ids(va)
        _save(outdir, name, f["name"], E.band_proba(*mu_sd(va)), va[TARGET].to_numpy(int), _today(va), reg, dt,
              E.REG_CW, E.band_proba(*mu_sd(fit_p)), fit_p[TARGET].to_numpy(int), _today(fit_p),
              {"best_iteration": best, "sigma": sigma,
               "sigma_ratio": np.array([ratio.get(k, 1.0) if ratio else 1.0 for k in range(1, 13)])})
        print(f"  {name} {f['name']} trees {best} sigma {sigma:.2f} {time.perf_counter() - t0:.0f}s", flush=True)
        del m
    (outdir / "runs" / name / "meta.json").write_text(json.dumps({"n_features": len(feats), "kind": f"{family}_regression",
                                                                  "sigma_mode": sigma_mode, "features": feats}))


# ---------------------------------------------------------------- ensemble
def run_ensemble(name: str, reg_dir: Path, clf_dir: Path, outdir: Path) -> None:
    """Mean of the regression's band probabilities and the classifier's probabilities with
    its training class weights fully divided out (fixed in advance, nothing tuned)."""
    for f in sorted(reg_dir.glob("val_*.npz")):
        r, c = np.load(f, allow_pickle=True), np.load(clf_dir / f.name, allow_pickle=True)
        assert (r["y_va"] == c["y_va"]).all() and len(r["y_tr"]) <= len(c["y_tr"]) + 10**7
        pc_va = E.decide(c["p_va"].astype(float), c["today_va"], c["cw"], 1.0, 0.0)
        p_va = 0.5 * (r["p_va"].astype(float) + pc_va)
        # training rows differ between the two (the regression drops its ES window): score the
        # ensemble's training fit on the regression's rows only where both exist is not possible
        # by index, so the training block is the regression's (reported as such)
        _save(outdir, name, f.stem, p_va, r["y_va"], r["today_va"], r["region_va"], r["date_va"], E.REG_CW,
              r["p_tr"], r["y_tr"], r["today_tr"])
    meta = {"kind": "ensemble", "members": [reg_dir.name, clf_dir.name],
            "n_features": max(json.loads((d / "meta.json").read_text())["n_features"] if (d / "meta.json").exists()
                              else 47 for d in (reg_dir, clf_dir))}
    (outdir / "runs" / name / "meta.json").write_text(json.dumps(meta))


# --------------------------------------------------------- decision + select
def ece(y: np.ndarray, p: np.ndarray, bins: int = 15) -> float:
    conf, pred = p.max(1), p.argmax(1)
    edges = np.linspace(0, 1, bins + 1)
    idx = np.clip(np.digitize(conf, edges) - 1, 0, bins - 1)
    e = 0.0
    for b in range(bins):
        s = idx == b
        if s.any():
            e += s.mean() * abs((pred[s] == y[s]).mean() - conf[s].mean())
    return float(e)


def decide_run(run_dir: Path, tuned: bool = True) -> dict:
    files = sorted(run_dir.glob("val_*.npz"))
    if tuned:
        d = E.decision_search(files)
    else:
        d = {"setting": {"alpha_normal": 0.0, "alpha_severe": 0.0, "alpha_watch_moderate": 0.0, "blend": 0.0},
             "folds": []}
        for f in files:
            z = np.load(f)
            va = E.metrics(z["y_va"], z["p_va"].astype(float))
            tr = E.metrics(z["y_tr"], z["p_tr"].astype(float))
            d["folds"].append({"fold": f.stem, "lofo_setting": d["setting"], "validation_served": va,
                               "training_served": tr,
                               "gap_served": {k: round(tr[k] - va[k], 4) for k in ("accuracy", "f1_macro", "f1_weighted")}})
        val = [r["validation_served"] for r in d["folds"]]
        d["mean_lofo_f1_macro"] = round(float(np.mean([v["f1_macro"] for v in val])), 4)
        d["fold_lofo_f1_macro"] = [v["f1_macro"] for v in val]
        d["worst_fold_f1_macro"] = min(v["f1_macro"] for v in val)
        d["mean_accuracy"] = round(float(np.mean([v["accuracy"] for v in val])), 4)
        d["mean_f1_weighted"] = round(float(np.mean([v["f1_weighted"] for v in val])), 4)
        d["per_class_mean"] = {c: {k: round(float(np.mean([v["per_class"][c][k] for v in val])), 4)
                                   for k in ("precision", "recall", "f1")} for c in NAMES[:4]}
        d["mean_train_f1_macro"] = round(float(np.mean([r["training_served"]["f1_macro"] for r in d["folds"]])), 4)
        d["mean_gap_f1_macro"] = round(float(np.mean([r["gap_served"]["f1_macro"] for r in d["folds"]])), 4)
    # extras on the served probabilities at each fold's LOFO setting
    for f, row in zip(files, d["folds"]):
        z = np.load(f)
        s = row["lofo_setting"]
        a = E.class_alpha(s["alpha_normal"], s["alpha_severe"], s["alpha_watch_moderate"])
        p = E.decide(z["p_va"].astype(float), z["today_va"], z["cw"], a, s["blend"])
        y = z["y_va"]
        pred = p.argmax(1)
        present = np.unique(y)
        row["balanced_accuracy"] = round(float(np.mean([(pred[y == c] == c).mean() for c in present])), 4)
        row["ece"] = round(ece(y, p), 4)
        row["calls"] = {NAMES[c]: int((pred == c).sum()) for c in range(4)}
        row["correct"] = {NAMES[c]: int(((pred == c) & (y == c)).sum()) for c in range(4)}
        if "best_iteration" in z:
            row["best_iteration"] = int(z["best_iteration"])
        tr_p = E.decide(z["p_tr"].astype(float), z["today_tr"], z["cw"], a, s["blend"])
        row["training_accuracy"] = round(float((tr_p.argmax(1) == z["y_tr"]).mean()), 4)
    d["mean_balanced_accuracy"] = round(float(np.mean([r["balanced_accuracy"] for r in d["folds"]])), 4)
    d["mean_ece"] = round(float(np.mean([r["ece"] for r in d["folds"]])), 4)
    d["mean_training_accuracy"] = round(float(np.mean([r["training_accuracy"] for r in d["folds"]])), 4)
    return d


def select_v2(decisions: dict[str, dict], meta: dict[str, dict]) -> dict:
    g = SELECTION_V2["per_year_guardrails_vs_E00"]
    base = decisions["E00_baseline"]
    rows = []
    for name, d in decisions.items():
        if meta.get(name, {}).get("kind") == "baseline" and name != "B04_logistic":
            eligible = False
        else:
            eligible = not meta.get(name, {}).get("ineligible")
        checks = {}
        for i, (r, b) in enumerate(zip(d["folds"], base["folds"])):
            v, bv = r["validation_served"], b["validation_served"]
            pc, bpc = v["per_class"], bv["per_class"]
            year = r["fold"]
            checks[f"{year}:watch_f1"] = pc["Watch"]["f1"] >= bpc["Watch"]["f1"] - g["watch_f1_max_drop"]
            checks[f"{year}:moderate_f1"] = pc["Moderate"]["f1"] >= bpc["Moderate"]["f1"] - g["moderate_f1_max_drop"]
            checks[f"{year}:normal_precision"] = pc["Normal"]["precision"] >= bpc["Normal"]["precision"] - 1e-9
            checks[f"{year}:severe_precision"] = pc["Severe"]["precision"] >= bpc["Severe"]["precision"] - 1e-9
            checks[f"{year}:macro_f1"] = v["f1_macro"] >= bv["f1_macro"] - g["macro_f1_max_drop"]
        checks["calibration"] = d["mean_ece"] <= base["mean_ece"] + 0.02
        failed = [k for k, ok in checks.items() if not ok]
        rows.append({"name": name, "mean_lofo_f1_macro": d["mean_lofo_f1_macro"], "eligible": eligible,
                     "passes": eligible and not failed, "failed": failed,
                     "n_features": meta.get(name, {}).get("n_features", 47)})
    rows.sort(key=lambda x: -x["mean_lofo_f1_macro"])
    passing = [x for x in rows if x["passes"] and x["name"] != "E00_baseline"]
    winner = None
    if passing:
        top = passing[0]["mean_lofo_f1_macro"]
        near = [x for x in passing if top - x["mean_lofo_f1_macro"] <= SELECTION_V2["tie"]]
        winner = min(near, key=lambda x: (x["n_features"], -x["mean_lofo_f1_macro"]))["name"]
    return {"rule": SELECTION_V2, "ranking": rows, "winner": winner}


def week_block_diff(a_dir: Path, b_dir: Path, setting_a: list, setting_b: list, n_boot: int = 1000,
                    seed: int = 0) -> dict:
    """Paired macro-F1 difference a - b pooled over the three validation years, ISO-week bootstrap."""
    rng = np.random.default_rng(seed)
    ys, pa, pb, wk = [], [], [], []
    for f, sa, sb in zip(sorted(a_dir.glob("val_*.npz")), setting_a, setting_b):
        za, zb = np.load(f), np.load(b_dir / f.name)
        assert (za["y_va"] == zb["y_va"]).all()
        for z, s, out in ((za, sa, pa), (zb, sb, pb)):
            a = E.class_alpha(s["alpha_normal"], s["alpha_severe"], s["alpha_watch_moderate"])
            out.append(E.decide(z["p_va"].astype(float), z["today_va"], z["cw"], a, s["blend"]).argmax(1))
        ys.append(za["y_va"])
        dts = pd.to_datetime(za["date_va"])
        wk.append(np.array([f"{f.stem}:{d.isocalendar()[0]}-{d.isocalendar()[1]}" for d in dts]))
    y, pa, pb, wk = map(np.concatenate, (ys, pa, pb, wk))
    weeks, inv = np.unique(wk, return_inverse=True)
    members = [np.flatnonzero(inv == i) for i in range(len(weeks))]
    point = E._fast_macro_f1(y, pa) - E._fast_macro_f1(y, pb)
    diffs = []
    for _ in range(n_boot):
        idx = np.concatenate([members[i] for i in rng.integers(0, len(weeks), len(weeks))])
        diffs.append(E._fast_macro_f1(y[idx], pa[idx]) - E._fast_macro_f1(y[idx], pb[idx]))
    lo, hi = np.percentile(diffs, [2.5, 97.5])
    return {"diff": round(float(point), 4), "ci95": [round(float(lo), 4), round(float(hi), 4)],
            "share_positive": round(float(np.mean(np.array(diffs) > 0)), 3), "weeks": len(weeks)}


# --------------------------------------------------------------------- main
def load_dev(cache: Path, artifact: dict, multi: bool, regression: bool) -> tuple[pd.DataFrame, dict]:
    frame, _ = E.load_frame(cache, date(2026, 12, 3), 10, artifact)
    dev, windows, _ = E.prepare(frame, artifact)
    del frame
    assert dev["observation_date"].max() < pd.Timestamp(windows["holdout"]["start"]), "holdout leaked into dev"
    if multi:
        dev = add_multi_scale(dev, pd.Timestamp(artifact["fit_state"]["config"]["train_end"]))
    if regression:
        dev = E.add_target_score(dev)
    return dev, windows


RUNS = {
    "B_baselines": ("baselines", "lst_corrected"),
    "M01_lgbm_clf": ("lgbm", "lst_corrected"),
    "M02_xgb_clf": ("xgb", "lst_corrected"),
    "M03_rf_balanced": ("rf", "lst_corrected"),
    "M04_lgbm_score": ("lgbm_reg", "lst_corrected"),
    "R10_score_multi": ("cat_reg", "lst_corrected_multi"),
    "R11_score_seasonal_sd": ("cat_reg_seasonal", "lst_corrected"),
    "R12_score_multi_seasonal_sd": ("cat_reg_seasonal", "lst_corrected_multi"),
}


def main(argv=None) -> int:
    from serving.export_model import ARTIFACT

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--round1", type=Path, help="round-1 experiments dir (E00 / R01 fold files)")
    ap.add_argument("--threads", type=int, default=6)
    ap.add_argument("--preregister", action="store_true")
    ap.add_argument("--run", nargs="*", default=[])
    ap.add_argument("--ensemble", nargs=3, metavar=("NAME", "REG_RUN", "CLF_RUN"))
    ap.add_argument("--select", action="store_true")
    args = ap.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)

    prereg = args.out / "preregistration.json"
    if args.preregister:
        if prereg.exists():
            raise SystemExit("preregistration.json exists; the rule is not rewritten")
        prereg.write_text(json.dumps({"written_at": pd.Timestamp.utcnow().isoformat(), "rule": SELECTION_V2,
                                      "runs": RUNS}, indent=1))
        print("preregistered", prereg)
        return 0
    if (args.run or args.ensemble or args.select) and not prereg.exists():
        raise SystemExit("write the preregistration first (--preregister)")
    if json.loads(prereg.read_text())["rule"] != SELECTION_V2:
        raise SystemExit("SELECTION_V2 differs from the preregistered rule")

    if args.run:
        artifact = json.loads(ARTIFACT.read_text())
        multi = any(RUNS[r][1].endswith("multi") for r in args.run)
        regression = any(RUNS[r][0].endswith(("reg", "reg_seasonal")) for r in args.run)
        dev, windows = load_dev(args.cache, artifact, multi, regression)
        folds = fold_masks(dev, pd.Timestamp(windows["validation"]["start"]))
        print(json.dumps([{"name": f["name"], "fit": int(f["fit"].sum()), "es": int(f["es"].sum()),
                           "val": int(f["val"].sum())} for f in folds]), flush=True)
        for r in args.run:
            kind, fset = RUNS[r]
            feats = feature_list(fset, artifact["features"])
            print(f"--- {r} ({kind}, {fset}, {len(feats)} inputs)", flush=True)
            if kind == "baselines":
                run_baselines(dev, folds, feats, args.out, args.threads)
            elif kind in ("lgbm", "xgb", "rf"):
                run_classifier(r, kind, dev, folds, feats, args.out, args.threads)
            elif kind == "lgbm_reg":
                run_score_regression(r, "lgbm", dev, folds, feats, args.out, args.threads)
            elif kind == "cat_reg":
                run_score_regression(r, "catboost", dev, folds, feats, args.out, args.threads)
            elif kind == "cat_reg_seasonal":
                run_score_regression(r, "catboost", dev, folds, feats, args.out, args.threads, "seasonal")
    if args.ensemble:
        name, reg, clf = args.ensemble
        def where(n):  # noqa: E306
            return args.out / "runs" / n if (args.out / "runs" / n).exists() else args.round1 / "runs" / n
        run_ensemble(name, where(reg), where(clf), args.out)
    if args.select:
        runs = {p.name: p for p in sorted((args.out / "runs").iterdir()) if p.is_dir()}
        for n in ("E00_baseline", "R01_score_lst_corrected"):
            runs.setdefault(n, args.round1 / "runs" / n)
        meta = {}
        for n, p in runs.items():
            mj = p / "meta.json"
            meta[n] = json.loads(mj.read_text()) if mj.exists() else {
                "n_features": {"E00_baseline": 47, "R01_score_lst_corrected": 42}.get(n, 47),
                "kind": "round1"}
        decisions = {}
        for n, p in runs.items():
            tuned = not n.startswith(("B01", "B02", "B03"))
            decisions[n] = decide_run(p, tuned=tuned)
            (args.out / f"decision_{n}.json").write_text(json.dumps(decisions[n], indent=1))
            d = decisions[n]
            print(f"DECISION {n}: lofo {d['mean_lofo_f1_macro']} folds {d['fold_lofo_f1_macro']} "
                  f"bal_acc {d['mean_balanced_accuracy']} ece {d['mean_ece']} "
                  f"N {d['per_class_mean']['Normal']} S {d['per_class_mean']['Severe']}", flush=True)
        sel = select_v2(decisions, meta)
        stats = {}
        for other in ("B01_no_change", "R01_score_lst_corrected", *([sel["winner"]] if sel["winner"] else [])):
            for a in ("E00_baseline", sel["winner"]):
                if a and other != a and a in runs and other in runs:
                    stats[f"{a} - {other}"] = week_block_diff(
                        runs[a], runs[other], [r["lofo_setting"] for r in decisions[a]["folds"]],
                        [r["lofo_setting"] for r in decisions[other]["folds"]])
        sel["paired_week_bootstrap"] = stats
        (args.out / "selection_v2.json").write_text(json.dumps(sel, indent=1))
        print("SELECTION_V2 " + json.dumps({"winner": sel["winner"],
                                            "ranking": [{k: r[k] for k in ("name", "mean_lofo_f1_macro", "passes",
                                                                           "failed")} for r in sel["ranking"]],
                                            "stats": stats}), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
