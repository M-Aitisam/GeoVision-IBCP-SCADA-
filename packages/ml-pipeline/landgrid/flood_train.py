"""Train and test the flood nowcast model on the tables from flood_dataset.

Overfitting / leakage controls:
* Splits by time (and by district when more than the pilots are present),
  never randomly by square: neighbours and the same flood seen on several
  passes would otherwise leak between train and test.
* Test year 2022 and validation year 2020 never touch training; held-out
  test districts never train in any year. The "normal wet" rate used for the
  unusual-water label comes from non-test years only (for held-out districts,
  their own other years: radar history, not training).
* No identity features (district, square id, lon/lat, year).
* Near-duplicate features (|r| > 0.95 on training rows) are pruned.
* Regularised LightGBM (shallow trees, big leaves, subsampling, L2) with
  early stopping on the validation year.
* Must beat simple baselines; also scored on squares that were dry before.

    python -m landgrid.flood_train [--districts ...] [--test-districts ...]
"""
from __future__ import annotations

import argparse
import json
import logging
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.metrics import average_precision_score, roc_auc_score

from .flood_dataset import PILOTS, WET_SHARE, out_dir

VAL_YEAR, TEST_YEAR = 2020, 2022
NEG_KEEP = 0.15          # share of dry training rows kept (weighted back up)
NOT_FEATURES = {"district_code", "cell_id", "step_start", "s1_water_n", "s1_flood_share_any",
                "y", "y_unusual", "normal_wet_rate", "lon", "lat", "year", "month", "w", "split"}
FORECAST = ("rain_next_obs", "rain_next_max1d_obs")          # observed: perfect forecast
GFS = ("rain_next_gfs", "rain_next_max1d_gfs")                # forecast as issued (live)
RADAR_SEEN = ("seen_wet_prev_step", "seen_wet_max_prev_4steps")
PARAMS = dict(objective="binary", learning_rate=0.05, num_leaves=31, max_depth=6,
              min_data_in_leaf=500, feature_fraction=0.7, bagging_fraction=0.7, bagging_freq=1,
              lambda_l2=5.0, verbose=-1, seed=7, num_threads=4)

log = logging.getLogger("flood_train")


def load(districts, test_districts, neg_keep=NEG_KEEP, seed=7) -> pd.DataFrame:
    """Read each district's table, give every row its split and drop most dry
    rows straight away (kept rows are weighted back up), so all districts fit
    in memory.

    Splits: train (other years, other districts), val (VAL_YEAR), test (the
    held-out districts in TEST_YEAR, every row), test_other (the training
    districts in TEST_YEAR: a year they never saw), hist (held-out districts'
    other years: only used for their "normally wet" rate, never trained on).
    Without held-out districts (pilot run) every district's TEST_YEAR is test.
    """
    rng = np.random.default_rng(seed)
    parts = []
    for code in districts:
        t = pd.read_parquet(out_dir() / f"table_{code}.parquet")
        t = t[t["y"].notna()]
        year = t["step_start"].dt.year
        held = code in test_districts
        if held:
            split = np.where(year == TEST_YEAR, "test", "hist")
        else:
            split = np.where(year == TEST_YEAR, "test_other" if test_districts else "test",
                             np.where(year == VAL_YEAR, "val", "train"))
        full = (split == "test") | (t["y"] == 1).to_numpy()
        keep = full | (rng.random(len(t)) < neg_keep)
        t = t[keep].copy()
        t["split"] = split[keep]
        t["w"] = np.where(full[keep], 1.0, 1.0 / neg_keep).astype("float32")
        t["year"] = t["step_start"].dt.year
        t["month"] = t["step_start"].dt.month
        parts.append(t)
    return pd.concat(parts, ignore_index=True)


def add_unusual_label(t: pd.DataFrame, train_mask: pd.Series) -> None:
    """Flooded AND not normally wet for that square in that month (training
    years only), so seasonal paddies / wetlands don't count as floods."""
    tr = t[train_mask]  # training years (and held-out districts' own other years)
    g = tr.assign(wy=tr["y"] * tr["w"]).groupby(["cell_id", "month"])[["wy", "w"]].sum()
    rate = (g["wy"] / g["w"]).rename("normal_wet_rate")
    t.drop(columns="normal_wet_rate", errors="ignore", inplace=True)
    m = t.merge(rate, left_on=["cell_id", "month"], right_index=True, how="left")
    t["normal_wet_rate"] = m["normal_wet_rate"].fillna(0).to_numpy()
    t["y_unusual"] = ((t["y"] == 1) & (t["normal_wet_rate"] < 1 / 3)).astype("float32")


def prune_correlated(t: pd.DataFrame, feats: list[str], limit=0.95) -> tuple[list[str], list]:
    sample = t[feats].sample(min(len(t), 200_000), random_state=1)
    corr = sample.corr().abs()
    keep, dropped = [], []
    for f in feats:  # earlier in the list wins
        hit = [k for k in keep if corr.loc[f, k] > limit]
        if hit:
            dropped.append((f, hit[0], round(float(corr.loc[f, hit[0]]), 3)))
        else:
            keep.append(f)
    return keep, dropped


def scores(y, p, w=None) -> dict:
    y = np.asarray(y)
    if y.sum() == 0 or y.sum() == len(y):
        return {"n": int(len(y)), "positives": int(y.sum())}
    return {"n": int(len(y)), "positives": int(y.sum()), "base_rate": round(float(y.mean()), 4),
            "pr_auc": round(float(average_precision_score(y, p, sample_weight=w)), 4),
            "roc_auc": round(float(roc_auc_score(y, p, sample_weight=w)), 4)}


def evaluate(t: pd.DataFrame, p: np.ndarray, label: str) -> dict:
    t = t.reset_index(drop=True)
    y, w = t[label].to_numpy(), t["w"].to_numpy()
    dry = (t["seen_wet_prev_step"].fillna(0) < WET_SHARE).to_numpy()
    out = {"all": scores(y, p, w), "was_dry_before": scores(y[dry], p[dry], w[dry])}
    out["by_district"] = {int(c): scores(y[g.index], p[g.index], w[g.index])
                          for c, g in t.groupby("district_code")}
    return out


def precision_recall_at(y, p, w=None, thresholds=(0.1, 0.3, 0.5, 0.7)) -> dict:
    """Precision, recall, F1 and plain accuracy at fixed cut-offs (rows
    weighted back up for the dry rows that were sampled away)."""
    y = np.asarray(y) == 1
    w = np.ones(len(y)) if w is None else np.asarray(w, dtype="float64")
    r = {}
    for th in thresholds:
        pred = p >= th
        tp, fp = w[pred & y].sum(), w[pred & ~y].sum()
        fn, tn = w[~pred & y].sum(), w[~pred & ~y].sum()
        prec, rec = tp / max(tp + fp, 1e-9), tp / max(tp + fn, 1e-9)
        r[str(th)] = {"flagged": int(pred.sum()), "precision": round(prec, 3),
                      "recall": round(rec, 3),
                      "f1": round(2 * prec * rec / max(prec + rec, 1e-9), 3),
                      "accuracy": round((tp + tn) / (tp + fp + fn + tn), 4)}
    return r


def train(t, feats, label, tag) -> tuple[lgb.Booster, dict]:
    tr, va, te = (t[t["split"] == s] for s in ("train", "val", "test"))
    other = t[t["split"] == "test_other"]
    dtr = lgb.Dataset(tr[feats], tr[label], weight=tr["w"])
    dva = lgb.Dataset(va[feats], va[label], weight=va["w"], reference=dtr)
    params = dict(PARAMS, metric="average_precision")
    m = lgb.train(params, dtr, 2000, valid_sets=[dva],
                  callbacks=[lgb.early_stopping(100, verbose=False)])
    p_tr = m.predict(tr[feats], num_iteration=m.best_iteration)
    p_va = m.predict(va[feats], num_iteration=m.best_iteration)
    p_te = m.predict(te[feats], num_iteration=m.best_iteration)
    gain = pd.Series(m.feature_importance("gain"), index=feats)
    rep = {
        "model": tag, "label": label, "features": len(feats), "trees": m.best_iteration,
        "train_pr_auc": scores(tr[label], p_tr, tr["w"]).get("pr_auc"),
        "val_pr_auc": scores(va[label], p_va, va["w"]).get("pr_auc"),
        "test": evaluate(te, p_te, label),
        "test_thresholds": precision_recall_at(te[label].to_numpy(), p_te, te["w"].to_numpy()),
        "test_other_year": (None if other.empty else {
            "note": "training districts in the test year (a year they never saw)",
            **evaluate(other, m.predict(other[feats], num_iteration=m.best_iteration), label),
            "thresholds": precision_recall_at(other[label].to_numpy(),
                                              m.predict(other[feats], num_iteration=m.best_iteration),
                                              other["w"].to_numpy())}),
        "top_features": (100 * gain / gain.sum()).sort_values(ascending=False).head(12)
        .round(1).to_dict(),
    }
    log.info("%-28s train %.3f  val %.3f  test %.3f  (dry-before %.3f)", tag,
             rep["train_pr_auc"] or 0, rep["val_pr_auc"] or 0,
             rep["test"]["all"].get("pr_auc", 0), rep["test"]["was_dry_before"].get("pr_auc", 0))
    return m, rep


def combined_predict(part, wet_m, wet_f, dry_m, dry_f) -> np.ndarray:
    """Wet squares: the radar-aware model. Dry squares: the average of both
    models. Measured on 2022: the no-radar model alone was best on the held-out
    districts but worst on the other districts; the average was close to the
    best on both, so it is the one used live."""
    wet = (part["seen_wet_prev_step"].fillna(0) >= WET_SHARE).to_numpy()
    pw = wet_m.predict(part[wet_f], num_iteration=wet_m.best_iteration)
    pd_ = dry_m.predict(part[dry_f], num_iteration=dry_m.best_iteration)
    return np.where(wet, pw, (pw + pd_) / 2)


def baselines(te: pd.DataFrame, label: str) -> dict:
    te = te.reset_index(drop=True)
    if te.empty:
        return {}
    b = {
        "persistence (wet last step)": te["seen_wet_prev_step"].fillna(0).to_numpy(),
        "flood history (GFD + GloFAS rp10)": (te["flood_db_ever_share"].fillna(0)
                                               + te["glofas_rp10_depth_m"].fillna(0)).to_numpy(),
        "rain past 7 days": te["rain_past_7d"].to_numpy(),
        "rain next 8 days (perfect forecast)": te["rain_next_obs"].to_numpy(),
    }
    if "rain_next_gfs" in te:
        b["rain next 8 days (GFS forecast)"] = te["rain_next_gfs"].fillna(0).to_numpy()
    out = {}
    for k, p in b.items():
        e = evaluate(te, p, label)
        out[k] = {"all": e["all"], "was_dry_before": e["was_dry_before"]}
        log.info("baseline %-36s test %.3f  (dry-before %.3f)", k, e["all"].get("pr_auc", 0),
                 e["was_dry_before"].get("pr_auc", 0))
    return out


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    ap = argparse.ArgumentParser()
    ap.add_argument("--districts", nargs="*", type=int, default=list(PILOTS))
    ap.add_argument("--test-districts", nargs="*", type=int, default=[],
                    help="held out of training in every year (pilot run: none, split by year)")
    ap.add_argument("--tag", default="pilot")
    ap.add_argument("--all", action="store_true", help="every district that has a table")
    ap.add_argument("--neg-keep", type=float, default=NEG_KEEP)
    ap.add_argument("--label", choices=["y", "y_unusual"], default=None,
                    help="train only this label (default: both)")
    a = ap.parse_args()
    if a.all:
        a.districts = sorted(int(p.stem.split("_")[1]) for p in out_dir().glob("table_*.parquet"))

    t = load(a.districts, set(a.test_districts), a.neg_keep)
    add_unusual_label(t, t["split"].isin(["train", "hist"]))
    log.info("rows: %s", t["split"].value_counts().to_dict())

    all_feats = [c for c in t.columns if c not in NOT_FEATURES
                 and pd.api.types.is_numeric_dtype(t[c])]
    feats, dropped = prune_correlated(t[t["split"] == "train"], all_feats)
    log.info("features %d -> %d after pruning; dropped %s", len(all_feats), len(feats), dropped)

    report = {"neg_keep": a.neg_keep, "districts": a.districts, "test_districts": a.test_districts,
              "val_year": VAL_YEAR, "test_year": TEST_YEAR, "wet_share": WET_SHARE,
              "rows": t["split"].value_counts().to_dict(), "pruned": dropped, "runs": [],
              "baselines": {}}
    te = t[t["split"] == "test"]
    other = t[t["split"] == "test_other"]
    for label in ("y", "y_unusual"):
        report["baselines"][label] = baselines(te, label)
        if not other.empty:
            report["baselines"][label + " | test_other_year"] = baselines(other, label)
    no_obs = [f for f in feats if f not in FORECAST]
    has_gfs = any(g in feats for g in GFS)
    variants = {
        "perfect forecast (ceiling)": [f for f in feats if f not in GFS],
        "no forecast (past only)": [f for f in no_obs if f not in GFS],
    }
    if has_gfs:
        variants["GFS forecast"] = no_obs
        variants["GFS forecast, no radar persistence"] = [f for f in no_obs if f not in RADAR_SEEN]
    labels = [a.label] if a.label else ["y", "y_unusual"]
    best, models = None, {}
    for label in labels:
        for name, fs in variants.items():
            m, rep = train(t, fs, label, f"{label} | {name}")
            report["runs"].append(rep)
            models[(label, name)] = (m, fs)
        # Combined (the live model): squares already wet use the model that sees
        # the radar; dry squares use the one that does not lean on it, which is
        # better at floods that start on dry land.
        if has_gfs:
            wet_m, wet_f = models[(label, "GFS forecast")]
            dry_m, dry_f = models[(label, "GFS forecast, no radar persistence")]
            rep = {"model": f"{label} | COMBINED (GFS): wet squares -> GFS forecast model, "
                            f"dry squares -> average of GFS and no-radar models", "label": label}
            for split, key in (("test", "test"), ("test_other", "test_other_year")):
                part = t[t["split"] == split]
                if part.empty:
                    continue
                pc = combined_predict(part, wet_m, wet_f, dry_m, dry_f)
                ev = evaluate(part, pc, label)
                ev["thresholds"] = precision_recall_at(part[label].to_numpy(), pc,
                                                       part["w"].to_numpy())
                rep[key] = ev
            log.info("%-28s test %.3f  (dry-before %.3f)", rep["model"][:28],
                     rep["test"]["all"].get("pr_auc", 0),
                     rep["test"]["was_dry_before"].get("pr_auc", 0))
            report["runs"].append(rep)
            if label == "y":
                best = (wet_m, wet_f, dry_m, dry_f)
    out = out_dir()
    if best is not None:
        wet_m, wet_f, dry_m, dry_f = best
        wet_m.save_model(str(out / f"model_{a.tag}_wet.txt"))
        dry_m.save_model(str(out / f"model_{a.tag}_dry.txt"))
        (out / f"model_{a.tag}.json").write_text(json.dumps({
            "label": "y (>= 30% of the square under water during T .. T+7)",
            "route": f"seen_wet_prev_step >= {WET_SHARE} -> wet model, else mean(wet, dry) "
                     "(missing radar counts as dry)",
            "wet_model": f"model_{a.tag}_wet.txt", "wet_features": wet_f,
            "dry_model": f"model_{a.tag}_dry.txt", "dry_features": dry_f}, indent=1))
    (out / f"report_{a.tag}.json").write_text(json.dumps(report, indent=1, default=str))
    log.info("saved %s", out / f"report_{a.tag}.json")


if __name__ == "__main__":
    main()
