"""Step 4: per-square drought maps.

Wheat (Rabi) risk map, issued at the end of February for harvest year Y:
  the Layer B wheat model (logistic, 7 physical features) applied to each
  1 km farmland square's own signals. For every past year the model is
  trained WITHOUT that year (leave-one-year-out), so historical maps are
  honest tests; the newest year uses the model trained on all years.
  Each square also gets its main driver (largest contribution to its risk).

Kharif condition map (end of August): NOT a crop-loss forecast (Layer B
  found no skill for rice / cotton / sugarcane). An equal-weight condition
  index of rain (3 months), root-zone soil, NDVI and evaporation ratio
  percentiles, plus the canal-supply (upstream runoff) percentile for context.

Risk levels for wheat come from the district-level leave-one-year-out
predictions (quantiles), and the share of real drought losses in each level
is reported, so the levels mean something measurable.

    python -m landgrid.drought_map
Outputs in <DATA>/drought/: wheat_risk_squares.parquet,
  kharif_condition_squares.parquet, drought_map_report.json
"""
from __future__ import annotations

import json
import logging

import numpy as np
import pandas as pd

from . import config
from .drought_signals import out_dir
from .drought_table import upstream
from .drought_train import FEATURES, logistic

log = logging.getLogger("drought_map")
SIG = ["rain_3m_pct", "rain_6m_pct", "soil_pct", "ndvi_pct", "et_ratio_pct"]
LEVELS = (("watch", 0.75), ("warning", 0.90), ("severe", 0.97))
NAMES = {"et_ratio_late": "low evaporation ratio (water stress)", "ndvi_late": "crop greenness",
         "ndvi_stress_share": "browning / stressed crop", "rain_6m_rf": "low 6-month rain",
         "soil_rf": "dry soil", "up_runoff_pct": "low canal supply (mountain runoff)",
         "irrigated_share": "little irrigation"}


def square_features(code: int, years) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Per square and year: wheat features (Nov-Feb, late = Jan-Feb) and the
    Kharif condition (Jun-Aug, late = Aug)."""
    s = pd.read_parquet(out_dir() / f"signals_{code}.parquet",
                        columns=["cell_id", "step_start"] + SIG)
    for c in SIG:
        s[c] = s[c].astype("float32")
    irr = pd.read_parquet(config.DATA_DIR / "grid" / f"irrigation_{code}.parquet",
                          columns=["cell_id", "irrigated_share"])
    m, y = s["step_start"].dt.month, s["step_start"].dt.year
    # Wheat harvest year: Nov/Dec belong to the next year.
    s["wy"] = np.where(m >= 11, y + 1, y)
    late = s[m.isin([1, 2])]
    full = s[m.isin([11, 12, 1, 2])]
    w = full.groupby(["cell_id", "wy"]).agg(rain_6m_rf=("rain_6m_pct", "mean"),
                                            soil_rf=("soil_pct", "mean")).join(
        late.groupby(["cell_id", "wy"]).agg(
            et_ratio_late=("et_ratio_pct", "mean"), ndvi_late=("ndvi_pct", "mean"),
            ndvi_stress_share=("ndvi_pct", lambda v: float((v < 20).mean()))))
    w = w.reset_index().rename(columns={"wy": "year"}).merge(irr, on="cell_id", how="left")
    w = w[w["year"].isin(years)]
    k = s[m.isin([6, 7, 8])].groupby(["cell_id", y.rename("year")])[
        ["rain_3m_pct", "soil_pct", "ndvi_pct", "et_ratio_pct"]].mean().reset_index()
    k["condition"] = k[["rain_3m_pct", "soil_pct", "ndvi_pct", "et_ratio_pct"]].mean(axis=1)
    k = k[k["year"].isin(years)]
    w.insert(0, "district_code", code)
    k.insert(0, "district_code", code)
    return w, k


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    feats = FEATURES["wheat"]
    tab = pd.read_parquet(out_dir() / "district_season.parquet")
    tab = tab[(tab["crop"] == "wheat") & tab["drought_impact"].notna()].reset_index(drop=True)
    years = list(range(2001, config.YEARS.stop))
    up = upstream(years)

    # One model per held-out year (and one on everything for the newest year).
    models = {}
    for yr in years:
        tr = tab[tab["year"] != yr]
        models[yr] = logistic().fit(tr[feats], tr["drought_impact"])
    full = logistic().fit(tab[feats], tab["drought_impact"])
    latest = int(tab["year"].max())
    for yr in years:
        if yr > latest:
            models[yr] = full  # no label for it yet: same as live use

    # District-level held-out predictions -> risk thresholds.
    tab["p_loyo"] = [models[r.year].predict_proba(tab.loc[[i], feats])[0, 1] for i, r in tab.iterrows()]
    cuts = {name: float(tab["p_loyo"].quantile(q)) for name, q in LEVELS}

    def level(p):
        out = np.full(len(p), "normal", dtype=object)
        for name, c in cuts.items():
            out[p >= c] = name
        return out

    tab["level"] = level(tab["p_loyo"].to_numpy())
    calib = tab.groupby("level")["drought_impact"].agg(["size", "mean"]).round(3)

    wparts, kparts = [], []
    for code in config.DISTRICTS:
        if not (out_dir() / f"signals_{code}.parquet").exists():
            continue
        w, k = square_features(code, years)
        w = w.merge(up[up["season"] == "rabi"][["year", "up_runoff_pct"]], on="year", how="left")
        w["p"] = np.nan
        w["main_driver"] = ""
        for yr, g in w.groupby("year"):
            m = models[yr]
            X = g[feats]
            w.loc[g.index, "p"] = m.predict_proba(X)[:, 1]
            # Contribution of each feature on the model's standardised scale.
            z = m[:-1].transform(X)
            contrib = z * m[-1].coef_[0]
            w.loc[g.index, "main_driver"] = [NAMES[feats[j]] for j in contrib.argmax(axis=1)]
        w["level"] = level(w["p"].to_numpy())
        k = k.merge(up[up["season"] == "kharif"][["year", "up_runoff_pct"]], on="year", how="left")
        wparts.append(w)
        kparts.append(k)
    W = pd.concat(wparts, ignore_index=True)
    K = pd.concat(kparts, ignore_index=True)
    for c in W.select_dtypes("float64").columns:
        W[c] = W[c].astype("float32")
    for c in K.select_dtypes("float64").columns:
        K[c] = K[c].astype("float32")
    W.to_parquet(out_dir() / "wheat_risk_squares.parquet", index=False)
    K.to_parquet(out_dir() / "kharif_condition_squares.parquet", index=False)

    # Checks: squares averaged per district vs district predictions and labels.
    agg = W.groupby(["district_code", "year"])["p"].mean().rename("p_squares").reset_index()
    j = tab.merge(agg, on=["district_code", "year"])
    from sklearn.metrics import average_precision_score, roc_auc_score
    from scipy.stats import spearmanr
    rep = {
        "risk_level_cutoffs": cuts,
        "district_level_held_out_drought_rate_by_level": calib.to_dict(),
        "squares_vs_district_model_spearman": round(float(spearmanr(j["p_squares"], j["p_loyo"]).statistic), 3),
        "squares_averaged_per_district_vs_labels": {
            "pr_auc": round(float(average_precision_score(j["drought_impact"], j["p_squares"])), 3),
            "roc_auc": round(float(roc_auc_score(j["drought_impact"], j["p_squares"])), 3),
            "base_rate": round(float(j["drought_impact"].mean()), 3)},
        "share_of_squares_by_level_per_year": (W.groupby("year")["level"].value_counts(normalize=True)
                                               .unstack().fillna(0).round(3).to_dict(orient="index")),
        "test_districts": {},
    }
    for code in (40400, 40295, 23671):
        s = j[j["district_code"] == code]
        rep["test_districts"][str(code)] = s[["year", "yield_anomaly", "drought_impact", "p_squares",
                                              "p_loyo"]].round(3).to_dict(orient="records")
    (out_dir() / "drought_map_report.json").write_text(json.dumps(rep, indent=1, default=str))
    log.info("wheat squares %d rows, kharif %d rows; report saved", len(W), len(K))


if __name__ == "__main__":
    main()
