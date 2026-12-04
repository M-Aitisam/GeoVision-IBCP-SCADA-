# packages/ml-pipeline/training/audit_drought.py
"""Root-cause audit of the drought forecast data, labels and features.

    python -m training.audit_drought --cache <frame.parquet> --out results/investigation_2026_12/audit.json

Reads the same labelled frame as training/retrain.py. Everything that could
inform a modelling decision is computed on the development period (before the
holdout start) only. The holdout year appears in two places, both label-free
or already published: its row count per class (quoted in the model card) and
its feature availability. Neither is used to choose anything.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess import target as T
from preprocess.config import TARGET_COLUMN
from training.experiments import RAW_DAY_LST, SENTINEL, load_frame
from training.retrain import rolling_split, window

BACKEND_DROUGHT = Path(__file__).resolve().parents[2] / "backend" / "app" / "services" / "features" / "drought_service.py"
NAMES = T.CLASS_NAMES


def hydro_year(d: pd.Series, start=(9, 24)) -> pd.Series:
    """Year of the 24 Sep - 23 Sep window a date falls in (the split's own yearly boundary)."""
    after = (d.dt.month > start[0]) | ((d.dt.month == start[0]) & (d.dt.day >= start[1]))
    return pd.Series(np.where(after, d.dt.year, d.dt.year - 1), index=d.index)


def backend_constants() -> dict:
    if not BACKEND_DROUGHT.exists():
        return {"checked": False}
    text = BACKEND_DROUGHT.read_text(encoding="utf-8")
    w = {k: float(re.search(rf"^WEIGHT_{k}\s*=\s*([0-9.]+)", text, re.M).group(1)) for k in ("NDVI", "SPI", "LST")}
    floors = [int(x) for x in re.findall(r"\((\d+),\s*SEVERITY_\w+\)", text.split("_SEVERITY_FLOORS", 1)[1][:400])]
    return {"checked": True, "weights": w, "floors": floors,
            "match_pipeline": w == {"NDVI": T.WEIGHT_NDVI, "SPI": T.WEIGHT_SPI, "LST": T.WEIGHT_LST}
            and floors[:4] == list(T._CLASS_FLOORS)}


def integrity(f: pd.DataFrame) -> dict:
    s = T.drought_score(f["ndvi"], f["spi_3month"], f["lst_clim_anomaly"])
    has = f["drought_score"].notna()
    cls = T.classify(f["drought_score"]).astype("float64")
    k = f[["region_id", "observation_date", "drought_class"]].copy()
    k["observation_date"] -= pd.Timedelta(days=7)
    mm = f[["region_id", "observation_date", TARGET_COLUMN]].merge(k, on=["region_id", "observation_date"], how="left")
    both = mm["drought_class"].notna()
    return {
        "rows": int(len(f)), "districts": int(f["region_id"].nunique()),
        "duplicate_region_dates": int(f.duplicated(["region_id", "observation_date"]).sum()),
        "region_ids_per_district_max": int(f.groupby("district")["region_id"].nunique().max()),
        "districts_per_region_id_max": int(f.groupby("region_id")["district"].nunique().max()),
        "score_recompute_mismatch": int(((s - f["drought_score"]).abs() > 0.5)[has].sum()),
        "class_recompute_mismatch": int((cls[has] != f.loc[has, "drought_class"].astype("float64")).sum()),
        "target_equals_class_7_days_later": {"compared": int(both.sum()),
                                             "mismatch": int((mm.loc[both, TARGET_COLUMN] != mm.loc[both, "drought_class"]).sum())},
        "score_range": [float(f["drought_score"].min()), float(f["drought_score"].max())],
        "extreme_reachable": bool((f["drought_score"] < 20).any()),
        "min_ndvi_component": float(T.scale_ndvi(f["ndvi"]).min()),
        "backend_constants": backend_constants(),
    }


def class_mix(g: pd.DataFrame) -> dict:
    c = g[TARGET_COLUMN].astype(int).value_counts().reindex(range(5), fill_value=0)
    n = len(g)
    return {"n": int(n), **{NAMES[i]: int(c[i]) for i in range(5)},
            **{f"{NAMES[i]}_pct": round(100 * c[i] / n, 2) for i in range(4)},
            "mean_score": round(float(g["drought_score"].mean()), 2),
            "mean_spi3": round(float(g["spi_3month"].mean()), 3),
            "mean_lst_clim_anomaly": round(float(g["lst_clim_anomaly"].mean()), 3),
            "within_2_of_boundary_pct": round(100 * float((np.abs(((g["drought_score"] - 60 + 10) % 20) - 10) <= 2).mean()), 1),
            "within_5_of_boundary_pct": round(100 * float((np.abs(((g["drought_score"] - 60 + 10) % 20) - 10) <= 5).mean()), 1)}


def spells(g: pd.DataFrame) -> dict:
    """Mean run length (days) of each class in today's class, per district."""
    out = {}
    for cls in range(4):
        lengths = []
        for _, s in g.sort_values("observation_date").groupby("region_id")["drought_class"]:
            v = (s.astype("float64") == cls).to_numpy()
            if not v.any():
                continue
            edges = np.diff(np.concatenate([[0], v.astype(int), [0]]))
            lengths.extend((np.flatnonzero(edges == -1) - np.flatnonzero(edges == 1)).tolist())
        out[NAMES[cls]] = {"spells": len(lengths), "mean_days": round(float(np.mean(lengths)), 1) if lengths else None,
                           "share_14plus": round(float(np.mean(np.array(lengths) >= 14)), 3) if lengths else None}
    return out


def transitions(g: pd.DataFrame) -> dict:
    t = pd.crosstab(g["drought_class"].astype("float64"), g[TARGET_COLUMN].astype(int))
    stay = {NAMES[int(c)]: round(float(t.loc[c, int(c)] / t.loc[c].sum()), 3) for c in t.index if int(c) in t.columns}
    return {"today_to_7d": {NAMES[int(r)]: {NAMES[int(c)]: int(t.loc[r, c]) for c in t.columns} for r in t.index},
            "stay_rate": stay}


def drift_by_year(f: pd.DataFrame, fit_end: pd.Timestamp, columns: list[str]) -> dict:
    base = f[f["observation_date"] <= fit_end]
    keyed = pd.MultiIndex.from_arrays([f["region_id"], f["observation_date"].dt.month])
    out = {}
    for c in columns:
        clim = base.groupby([base["region_id"], base["observation_date"].dt.month])[c].mean()
        dep = pd.Series(f[c].to_numpy() - clim.reindex(keyed).to_numpy(), index=f.index)
        out[c] = {int(y): round(float(v), 3) for y, v in dep.groupby(f["hy"]).mean().items()}
    return out


def adversarial(train: pd.DataFrame, recent: pd.DataFrame, features: list[str]) -> dict:
    """Single-feature ROC AUC for telling `recent` rows from `train` rows (0.5 = no shift)."""
    from sklearn.metrics import roc_auc_score

    out = {}
    y = np.r_[np.zeros(len(train)), np.ones(len(recent))]
    for c in features:
        x = np.r_[train[c].to_numpy("float64"), recent[c].to_numpy("float64")]
        ok = ~np.isnan(x)
        if ok.sum() < 1000 or len(np.unique(y[ok])) < 2:
            out[c] = None
            continue
        auc = roc_auc_score(y[ok], x[ok])
        out[c] = round(float(max(auc, 1 - auc)), 3)
    return dict(sorted(out.items(), key=lambda kv: -(kv[1] or 0)))


def redundancy(f: pd.DataFrame, features: list[str], threshold: float = 0.95) -> list:
    corr = f[features].astype("float64").corr().abs()
    pairs = []
    for i, a in enumerate(features):
        for b in features[i + 1:]:
            v = corr.loc[a, b]
            if pd.notna(v) and v >= threshold:
                pairs.append([a, b, round(float(v), 3)])
    return sorted(pairs, key=lambda p: -p[2])


def district_concentration(g: pd.DataFrame) -> dict:
    out = {}
    for cls in (0, 3):
        per = g[g[TARGET_COLUMN].astype(int) == cls].groupby("district").size().sort_values(ascending=False)
        total = int(per.sum())
        out[NAMES[cls]] = {"rows": total, "districts_with_any": int((per > 0).sum()),
                           "top5_share": round(float(per.head(5).sum() / total), 3) if total else None,
                           "top5": {k: int(v) for k, v in per.head(5).items()}}
    return out


def observation_frequency(obs: pd.DataFrame, clip_bounds: dict) -> dict:
    """Raw observations per input column per year, and the share the clip stage changes."""
    obs = obs.copy()
    obs["observation_date"] = pd.to_datetime(obs["observation_date"])
    obs["hy"] = hydro_year(obs["observation_date"])
    col = obs["column"].astype(str)
    counts = obs.groupby([col, obs["hy"]]).size().unstack(fill_value=0)
    out = {"per_year": {c: {int(y): int(v) for y, v in row.items()} for c, row in counts.iterrows()},
           "per_district_day": {}, "clipped_share": {}}
    days = obs.groupby("hy")["observation_date"].agg(lambda d: (d.max() - d.min()).days + 1)
    for c, row in counts.iterrows():
        out["per_district_day"][c] = {int(y): round(float(v / (119 * days[y])), 3) for y, v in row.items()}
    for c, (lo, hi) in clip_bounds.items():
        m = col == c
        if not m.any():
            continue
        v = obs.loc[m, "value"].astype("float64")
        outside = (v < lo) | (v > hi)
        out["clipped_share"][c] = {int(y): round(float(s), 4) for y, s in outside.groupby(obs.loc[m, "hy"]).mean().items()}
    return out


def main(argv=None) -> int:
    from serving.export_model import ARTIFACT

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache", type=Path)
    ap.add_argument("--as-of", type=date.fromisoformat, default=date(2026, 12, 3))
    ap.add_argument("--observations", type=Path, help="parquet of the long observation table (else from the DB)")
    ap.add_argument("--out", type=Path, default=Path("results") / "investigation_2026_12" / "audit.json")
    args = ap.parse_args(argv)

    artifact = json.loads(ARTIFACT.read_text())
    frame, info = load_frame(args.cache, args.as_of, 10, artifact)
    features = artifact["features"]
    parts = rolling_split(frame, holdout_days=365, val_days=365, horizon_days=7)
    hold_start = pd.Timestamp(window(parts["holdout"])["start"])
    fit_end = pd.Timestamp(artifact["fit_state"]["config"]["train_end"])
    frame["hy"] = hydro_year(frame["observation_date"])
    dev = frame[frame["observation_date"] < hold_start].copy()
    tr, va = parts["training"], parts["validation"]

    report = {
        "data": info, "windows": {k: window(v) for k, v in parts.items()},
        "integrity_dev": integrity(dev),
        "class_mix": {"training": class_mix(tr), "validation": class_mix(va),
                      "holdout_counts_only": {NAMES[i]: int((parts["holdout"][TARGET_COLUMN].astype(int) == i).sum())
                                              for i in range(5)}},
        "class_mix_by_year_dev": {int(y): class_mix(g) for y, g in dev.groupby("hy")},
        "spells": {"training": spells(tr), "validation": spells(va)},
        "transitions": {"training": transitions(tr), "validation": transitions(va)},
        "availability_by_year": {c: {int(y): round(float(v), 3) for y, v in frame[c].notna().groupby(frame["hy"]).mean().items()}
                                 for c in list(SENTINEL) + ["ndvi", "evi", "lst_day_c", "lst_night_c", "rainfall_mm",
                                                            "spi_3month", "drought_score"]},
        "drift_vs_2016_2022_normal_by_year": drift_by_year(frame, fit_end, ["lst_day_c", "lst_night_c", "ndvi", "evi",
                                                                           "rainfall_mm"]),
        "lst_clim_anomaly_by_year": {int(y): round(float(v), 3) for y, v in frame.groupby("hy")["lst_clim_anomaly"].mean().items()},
        "adversarial_auc_training_vs_validation": adversarial(tr, va, features),
        "redundant_pairs_r095": redundancy(tr, features),
        "district_concentration": {"training": district_concentration(tr), "validation": district_concentration(va)},
    }
    if args.observations and args.observations.exists():
        obs = pd.read_parquet(args.observations)
    else:
        from training.retrain import load_all_observations

        obs, _ = load_all_observations("db", Path("unused"), "archive")
    report["observation_frequency"] = observation_frequency(obs, artifact["fit_state"]["clip_bounds"])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=1, default=str))
    print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
