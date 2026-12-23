"""Layer B table: one row per district x crop x year, with Layer A signals
summarised over the crop's season up to the warning date, and the crop-yield
label (labels.py).

Warning dates (early warning, before harvest):
  wheat (Rabi, harvest year Y)   signals Nov 1 (Y-1) .. Feb 28 (Y); late = Jan-Feb
  rice / cotton / sugarcane (Kharif, year Y)  signals Jun 1 .. Aug 31 (Y); late = Aug

Features (no district id, no year, no yield of any year):
  <signal>_irr / <signal>_rf  season mean over irrigated (>= 50% irrigated) and
                              rain-fed squares
  <signal>_late               mean over all squares in the late window
  ndvi_stress_share           share of squares with ndvi_pct < 20 in the late window
  up_<rain|snowmelt|runoff>_pct  Indus mountain basins over the supply window
                              (wheat: Oct-Feb; Kharif: Mar-Aug), percentile
                              among the other years (leave-one-year-out)
  irrigated_share             district farmland that is irrigated

    python -m landgrid.drought_table
Output: <DATA>/drought/district_season.parquet
"""
from __future__ import annotations

import glob
import logging
from pathlib import Path

import numpy as np
import pandas as pd

from . import config
from .drought_signals import out_dir

D = Path(config.DATA_DIR)
SIGNALS = ["rain_1m_pct", "rain_3m_pct", "rain_6m_pct", "soil_pct", "ndvi_pct",
           "et_ratio_pct", "lst_pct", "tmax_pct"]
KHARIF = ("rice", "cotton", "sugarcane")
log = logging.getLogger("drought_table")


def windows(season: str, year: int):
    """(full window, late window, upstream supply window) as (start, end) dates."""
    if season == "rabi":
        return ((f"{year - 1}-11-01", f"{year}-02-28"), (f"{year}-01-01", f"{year}-02-28"),
                (f"{year - 1}-10-01", f"{year}-02-28"))
    return ((f"{year}-06-01", f"{year}-08-31"), (f"{year}-08-01", f"{year}-08-31"),
            (f"{year}-03-01", f"{year}-08-31"))


def loo_pct(s: pd.Series) -> pd.Series:
    v = s.to_numpy()
    out = []
    for i, x in enumerate(v):
        o = np.delete(v, i)
        o = o[np.isfinite(o)]
        out.append(100 * ((o < x).sum() + 0.5 * (o == x).sum()) / len(o) if len(o) >= 8 and np.isfinite(x)
                   else np.nan)
    return pd.Series(out, index=s.index)


def upstream(years) -> pd.DataFrame:
    u = pd.concat(pd.read_parquet(f) for f in glob.glob(str(D / "upstream" / "upstream_*.parquet")))
    u["step_start"] = pd.to_datetime(u["step_start"])
    rows = []
    for season in ("rabi", "kharif"):
        for y in years:
            a, b = windows(season, y)[2]
            w = u[(u["step_start"] >= a) & (u["step_start"] <= b)]
            if w.empty:
                continue
            per = w.groupby("hybas_id").agg(area=("area_km2", "first"), rain=("rain_mm", "sum"),
                                            snowmelt=("snowmelt_mm", "sum"), runoff=("runoff_mm", "sum"))
            tot = {k: np.average(per[k], weights=per["area"]) for k in ("rain", "snowmelt", "runoff")}
            rows.append({"season": season, "year": y, **tot})
    t = pd.DataFrame(rows)
    for k in ("rain", "snowmelt", "runoff"):
        t[f"up_{k}_pct"] = t.groupby("season")[k].transform(loo_pct)
    return t[["season", "year", "up_rain_pct", "up_snowmelt_pct", "up_runoff_pct"]]


def district_rows(code: int, years) -> list[dict]:
    p = out_dir() / f"signals_{code}.parquet"
    if not p.exists():
        return []
    s = pd.read_parquet(p)
    for c in SIGNALS:
        s[c] = s[c].astype("float32")
    irr = pd.read_parquet(D / "grid" / f"irrigation_{code}.parquet", columns=["cell_id", "irrigated_share"])
    s = s.merge(irr, on="cell_id", how="left")
    s["irr"] = s["irrigated_share"].fillna(0) >= 0.5
    irr_share = float(irr["irrigated_share"].fillna(0).mean())
    rows = []
    for season in ("rabi", "kharif"):
        for y in years:
            (a, b), (la, lb), _ = windows(season, y)
            w = s[(s["step_start"] >= a) & (s["step_start"] <= b)]
            if w.empty or w[SIGNALS].notna().sum().min() == 0:
                continue
            late = w[w["step_start"] >= la]
            r = {"district_code": code, "season": season, "year": y, "irrigated_share": irr_share}
            for part, m in (("irr", w["irr"]), ("rf", ~w["irr"])):
                means = w.loc[m, SIGNALS].mean()
                for c in SIGNALS:
                    r[f"{c.replace('_pct', '')}_{part}"] = means[c]
            lm = late[SIGNALS].mean()
            for c in SIGNALS:
                r[f"{c.replace('_pct', '')}_late"] = lm[c]
            r["ndvi_stress_share"] = float((late["ndvi_pct"] < 20).mean()) if len(late) else np.nan
            rows.append(r)
    return rows


def build(years=range(2001, config.YEARS.stop)) -> pd.DataFrame:
    rows = []
    for code in config.DISTRICTS:
        rows += district_rows(code, years)
    feats = pd.DataFrame(rows).merge(upstream(years), on=["season", "year"], how="left")
    lab = pd.read_parquet(D / "labels" / "yields_by_district.parquet")
    lab["season"] = np.where(lab["crop"] == "wheat", "rabi", "kharif")
    t = lab.merge(feats, on=["district_code", "season", "year"], how="inner")
    path = out_dir() / "district_season.parquet"
    t.to_parquet(path, index=False)
    log.info("%d rows (%d with a drought label, %d positive), %d districts, years %d-%d",
             len(t), t["drought_impact"].notna().sum(), int(t["drought_impact"].sum()),
             t["district_code"].nunique(), t["year"].min(), t["year"].max())
    return t


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    build()
