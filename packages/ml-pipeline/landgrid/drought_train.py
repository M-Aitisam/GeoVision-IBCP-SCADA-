"""Layer B: learn which drought signals explain real crop losses.

Two tasks: wheat (Rabi, warning end of February) and Kharif crops (rice,
cotton, sugarcane; warning end of August). Label = drought_impact from
labels.py (>= 15% below the district's own trend, not flood / pest, good
quality rows only).

Testing (nothing is tuned on the scores below):
  * leave-one-year-out: each year predicted by a model trained on all other
    years (a drought year is never seen in its own training);
  * leave-districts-out: 5 groups of districts.
Models: regularised logistic regression and small LightGBM trees on a small
set of physically motivated features (FEATURES); the simpler one is
preferred unless the trees are clearly better.
Baselines: base rate, and single signals (NDVI, rain, evaporation ratio).

    python -m landgrid.drought_train
Output: <DATA>/drought/layer_b_report.json, layer_b_<task>.pkl (final models)
"""
from __future__ import annotations

import json
import logging
import pickle

import lightgbm as lgb
import numpy as np
import pandas as pd
from scipy.stats import spearmanr
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .drought_signals import out_dir
from .drought_table import KHARIF

log = logging.getLogger("drought_train")
NOT_FEATURES = {"district_code", "district", "province", "crop", "year", "area_ha", "production_t",
                "yield_t_ha", "yield_trend", "yield_anomaly", "small_area", "repeated",
                "radar_flood_share", "radar_flood_excess", "flood", "pest", "cause",
                "drought_impact", "season", "kharif_year"}
LGB = dict(objective="binary", learning_rate=0.03, num_leaves=7, max_depth=3, min_data_in_leaf=40,
           feature_fraction=0.7, bagging_fraction=0.8, bagging_freq=1, lambda_l2=10.0,
           verbose=-1, seed=7, num_threads=4)
TREES = 200
# Few features, each with a physical reason (29 features over-fitted: wrong
# coefficient signs, no gain over single signals in leave-year-out tests).
FEATURES = {
    "wheat": ["et_ratio_late", "ndvi_late", "ndvi_stress_share", "rain_6m_rf", "soil_rf",
              "up_runoff_pct", "irrigated_share"],
    "kharif": ["et_ratio_late", "ndvi_late", "ndvi_stress_share", "rain_3m_rf", "soil_rf",
               "up_snowmelt_pct", "up_runoff_pct", "irrigated_share"],
}


def logistic():
    return make_pipeline(SimpleImputer(strategy="median"), StandardScaler(),
                         LogisticRegression(C=0.1, max_iter=2000, class_weight="balanced"))


def fit_predict(kind, Xtr, ytr, Xte):
    if kind == "logistic":
        m = logistic().fit(Xtr, ytr)
        return m.predict_proba(Xte)[:, 1], m
    m = lgb.train(LGB, lgb.Dataset(Xtr, ytr), TREES)
    return m.predict(Xte), m


def metrics(y, p, anomaly) -> dict:
    y = np.asarray(y)
    top = np.argsort(-p)[: max(1, int(round(0.1 * len(p))))]
    k = int(y.sum())
    return {"n": int(len(y)), "positives": k, "base_rate": round(float(y.mean()), 3),
            "pr_auc": round(float(average_precision_score(y, p)), 3),
            "roc_auc": round(float(roc_auc_score(y, p)), 3),
            "precision_top10pct": round(float(y[top].mean()), 3),
            "recall_top10pct": round(float(y[top].sum() / max(k, 1)), 3),
            "spearman_vs_yield_anomaly": round(float(-spearmanr(p, anomaly).statistic), 3)}


def cross_val(t, feats, kind, groups) -> np.ndarray:
    p = np.full(len(t), np.nan)
    X, y = t[feats], t["drought_impact"].to_numpy()
    if groups == "year":
        splits = [(np.where(t["year"] != yr)[0], np.where(t["year"] == yr)[0])
                  for yr in sorted(t["year"].unique())]
    else:
        splits = GroupKFold(n_splits=5).split(X, y, t["district_code"])
    for tr, te in splits:
        if y[tr].sum() == 0:
            continue
        p[te], _ = fit_predict(kind, X.iloc[tr], y[tr], X.iloc[te])
    return p


def run_task(name: str, t: pd.DataFrame) -> dict:
    t = t[t["drought_impact"].notna()].reset_index(drop=True)
    feats = FEATURES[name]
    y, anom = t["drought_impact"].to_numpy(), t["yield_anomaly"].to_numpy()
    rep = {"task": name, "rows": len(t), "positives": int(y.sum()), "features": feats,
           "baselines": {}, "models": {}}
    base = {
        "NDVI only (late window)": -t["ndvi_late"].fillna(50),
        "rain 6 months only": -t[["rain_6m_irr", "rain_6m_rf"]].mean(axis=1).fillna(50),
        "evaporation ratio only": -t["et_ratio_late"].fillna(50),
        "soil moisture only": -t[["soil_irr", "soil_rf"]].mean(axis=1).fillna(50),
    }
    for k, p in base.items():
        rep["baselines"][k] = metrics(y, p.to_numpy(), anom)
    rep["baselines"]["every year normal (base rate)"] = {"pr_auc": round(float(y.mean()), 3)}
    for kind in ("logistic", "lightgbm"):
        rep["models"][kind] = {}
        for groups in ("year", "district"):
            p = cross_val(t, feats, kind, groups)
            ok = np.isfinite(p)
            rep["models"][kind][f"leave_{groups}_out"] = metrics(y[ok], p[ok], anom[ok])
            if groups == "year":
                t[f"p_{kind}"] = p
    # Known-drought check: held-out-year predictions for 2001-2002 (and 2018 for Kharif).
    check_years = [2001, 2002] if name == "wheat" else [2018]
    chk = {}
    for yr in check_years:
        s = t[t["year"] == yr]
        if len(s):
            thr = np.nanquantile(t["p_logistic"], 0.9)
            hit = s["p_logistic"] >= thr
            chk[str(yr)] = {"districts": int(len(s)), "drought_impact": int(s["drought_impact"].sum()),
                            "flagged": int(hit.sum()),
                            "caught": int((hit & (s["drought_impact"] == 1)).sum())}
    rep["known_drought_years_logistic_top10pct_threshold"] = chk
    # Final models on all rows: weights for the per-square map (step 4).
    _, lm = fit_predict("logistic", t[feats], y, t[feats])
    coef = pd.Series(lm[-1].coef_[0], index=feats)
    rep["logistic_coefficients"] = coef.round(3).sort_values().to_dict()
    _, gm = fit_predict("lightgbm", t[feats], y, t[feats])
    gain = pd.Series(gm.feature_importance("gain"), index=feats)
    rep["lightgbm_top_features"] = (100 * gain / gain.sum()).sort_values(ascending=False).head(12).round(1).to_dict()
    with open(out_dir() / f"layer_b_{name}.pkl", "wb") as f:
        pickle.dump({"features": feats, "logistic": lm, "lightgbm": gm.model_to_string()}, f)
    for kind, r in rep["models"].items():
        log.info("%s %-9s year-out PR-AUC %.3f ROC %.3f | district-out PR-AUC %.3f | spearman %.3f",
                 name, kind, r["leave_year_out"]["pr_auc"], r["leave_year_out"]["roc_auc"],
                 r["leave_district_out"]["pr_auc"], r["leave_year_out"]["spearman_vs_yield_anomaly"])
    for k, b in rep["baselines"].items():
        log.info("%s baseline %-30s PR-AUC %.3f", name, k, b["pr_auc"])
    return rep


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    t = pd.read_parquet(out_dir() / "district_season.parquet")
    report = {"wheat": run_task("wheat", t[t["crop"] == "wheat"]),
              "kharif": run_task("kharif", t[t["crop"].isin(KHARIF)])}
    (out_dir() / "layer_b_report.json").write_text(json.dumps(report, indent=1, default=str))
    log.info("saved %s", out_dir() / "layer_b_report.json")


if __name__ == "__main__":
    main()
