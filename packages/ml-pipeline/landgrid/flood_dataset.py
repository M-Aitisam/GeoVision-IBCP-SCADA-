"""Build the flood training table: one row per 1 km square per 8-day step.

Label: Sentinel-1 radar water during the step (s1_water). Features use only
information a live job would have at the step's start (the issue time T):

* Past rain from IMERG daily rasters, ending LAG days before T (IMERG reaches
  Earth Engine ~2 days late).
* "Gap + next 8 days" rain (T-LAG+1 .. T+7). Live this comes from the GFS
  forecast. Two versions: *_obs = observed IMERG rain (a perfect forecast,
  the ceiling) and *_gfs = the GFS forecast as issued (gfs_hindcast; what a
  live job really has). Honest models use only *_gfs.
* Rain anomaly against the square's 2001-2016 normal (before the radar
  years, so the test years never shape their own features).
* Upstream Indus mountain basins (ERA5-Land, ~9 days late): lagged two steps.
* Radar water already seen in earlier steps (known within hours of a pass).
* Static land: terrain, rivers, flood history, soil, canals, irrigation.

No district code, square id or year goes into the feature list.

    python -m landgrid.flood_dataset [--districts 23671 40295 40400]
Output: <DATA>/flood/table_<code>.parquet
"""
from __future__ import annotations

import argparse
import glob
import logging
from pathlib import Path

import numpy as np
import pandas as pd

from . import config, gfs_hindcast, rain_daily

LAG = 2                 # days IMERG lags behind real time
AHEAD = 8               # the step the label covers: T .. T+7
PAST = (1, 3, 7, 15, 30)
NORMAL_YEARS = range(2001, 2017)
WET_SHARE = 0.3         # square counted as flooded when >= 30% under water
PILOTS = (23671, 40295, 40400)

log = logging.getLogger("flood_dataset")
D = Path(config.DATA_DIR)


def out_dir() -> Path:
    p = D / "flood"
    p.mkdir(parents=True, exist_ok=True)
    return p


# ---------------------------------------------------------------- static
def static_table(code: int) -> pd.DataFrame:
    g = D / "grid"
    cells = pd.read_parquet(g / f"cells_{code}.parquet")
    cells = cells[cells["farmland"]] if "farmland" in cells else cells
    keep = ["cell_id", "lon", "lat", "elevation_m", "slope_deg", "height_above_drainage_m",
            "water_occurrence_pct", "share_crop", "share_built", "share_water"]
    t = cells[keep]
    for name in ("land", "canals", "irrigation"):
        x = pd.read_parquet(g / f"{name}_{code}.parquet").drop(columns="district_code")
        t = t.merge(x, on="cell_id", how="left")
    return t


# ---------------------------------------------------------------- rain
class Rain:
    """Daily IMERG rain for a set of pixels, with cumulative sums for fast
    window totals. Only the pixels a district needs are kept (low RAM)."""

    def __init__(self, years, rows, cols):
        ds, rs = [], []
        for y in years:
            p = rain_daily.out_dir() / f"imerg_{y}.npz"
            if p.exists():
                z = np.load(p)
                ds.append(z["dates"].astype("datetime64[D]"))
                a = z["rain_mm"][:, rows, cols]
                a[(a < 0) | (a > 2000)] = np.nan  # Earth Engine no-data filler
                rs.append(a)
        self.dates = np.concatenate(ds)
        self.day0 = self.dates[0]
        raw = np.concatenate(rs)
        ok = np.where(np.isfinite(raw).mean(axis=1) > 0.9)[0]
        self.n_valid = int(ok[-1]) + 1 if len(ok) else 0  # days up to the last real day
        r = np.nan_to_num(raw, nan=0.0).astype(np.float64)
        self.cum = np.concatenate([np.zeros((1, r.shape[1])), np.cumsum(r, axis=0)])
        self.rain = r

    def idx(self, d) -> int:
        return int((np.datetime64(pd.Timestamp(d).date(), "D") - self.day0).astype(int))

    def total(self, start_day: int, end_day: int):
        """Sum over days [start_day, end_day) for every pixel (clipped)."""
        n = len(self.dates)
        a, b = max(0, min(n, start_day)), max(0, min(n, end_day))
        return self.cum[b] - self.cum[a]

    def window_max(self, start_day: int, end_day: int):
        n = len(self.dates)
        a, b = max(0, start_day), min(n, end_day)
        return self.rain[a:b].max(axis=0) if b > a else np.zeros(self.rain.shape[1])

    def api(self, end_day: int, k: float = 0.9, days: int = 60):
        """Antecedent precipitation index: decaying sum of past rain (wet ground)."""
        end_day = min(end_day, len(self.rain))
        a = max(0, end_day - days)
        w = k ** np.arange(1, end_day - a + 1)[::-1]
        return w @ self.rain[a:end_day]


def rain_normals(rows, cols, steps: list[pd.Timestamp]) -> dict:
    """Per pixel mean 30-day rain before each calendar step, 2001-2016."""
    rn = Rain(range(NORMAL_YEARS.start - 1, NORMAL_YEARS.stop), rows, cols)
    out = {}
    for s in sorted({(t.month, t.day) for t in steps}):
        vals = []
        for y in NORMAL_YEARS:
            i = rn.idx(f"{y}-{s[0]:02d}-{s[1]:02d}") - LAG + 1
            if i - 30 >= 0:
                vals.append(rn.total(i - 30, i))
        out[s] = np.mean(vals, axis=0)
    return out


def rain_features(rain: Rain, normals: dict, steps: list[pd.Timestamp],
                  rows=None, cols=None) -> dict:
    """For every issue time T: dict name -> value per pixel."""
    gfs = gfs_hindcast.load() if rows is not None else {}
    nan = np.full(len(rows), np.nan, np.float32) if rows is not None else None
    feats = {}
    for t in steps:
        T = rain.idx(t)
        e = T - LAG + 1  # past windows end here (exclusive) = data available live
        f = {f"rain_past_{n}d": rain.total(e - n, e) for n in PAST}
        f["rain_past_max1d_7d"] = rain.window_max(e - 7, e)
        f["api_60d"] = rain.api(e)
        f["rain_past_30d_vs_normal"] = f["rain_past_30d"] / (normals[(t.month, t.day)] + 5.0)
        # Gap + label window: what the forecast must supply live.
        f["rain_next_obs"] = rain.total(e, T + AHEAD)
        f["rain_next_max1d_obs"] = rain.window_max(e, T + AHEAD)
        if rows is not None:  # same window from the GFS run issued before T
            g = gfs.get(t.strftime("%Y-%m-%d"))
            f["rain_next_gfs"] = nan if g is None else g[0][rows, cols]
            f["rain_next_max1d_gfs"] = nan if g is None else g[1][rows, cols]
        feats[t] = f
    return feats


# ---------------------------------------------------------------- upstream
def upstream_steps() -> pd.DataFrame:
    """Area-weighted Indus mountain basin totals per step, lagged two steps."""
    files = sorted(glob.glob(str(D / "upstream" / "upstream_*.parquet")))
    u = pd.concat(pd.read_parquet(f) for f in files)
    u["w"] = u["area_km2"]
    agg = u.groupby("step_start").apply(lambda g: pd.Series({
        c: np.average(g[c], weights=g["w"]) for c in ("rain_mm", "snowmelt_mm", "runoff_mm")}))
    agg = agg.sort_index()
    out = pd.DataFrame(index=agg.index)
    for c in agg.columns:
        lag2 = agg[c].shift(2)
        out[f"up_{c}_lag2"] = lag2
        out[f"up_{c}_lag2_3step"] = lag2.rolling(3, min_periods=1).sum()
    out.index = pd.to_datetime(out.index)
    return out


# ---------------------------------------------------------------- build
def labels(code: int) -> pd.DataFrame:
    files = glob.glob(str(D / "raw" / "s1_water" / str(code) / "*.parquet"))
    s = pd.concat(pd.read_parquet(f) for f in files)
    s["step_start"] = pd.to_datetime(s["step_start"])
    s = s.drop_duplicates(["cell_id", "step_start"], keep="last")
    s = s.sort_values(["cell_id", "step_start"])
    has = s["s1_water_n"] > 0
    share = s["s1_flood_share_any"].where(has)
    g = share.groupby(s["cell_id"])
    # Radar already seen before T (previous steps only).
    s["seen_wet_prev_step"] = g.shift(1)
    s["seen_wet_max_prev_4steps"] = g.transform(lambda x: x.shift(1).rolling(4, min_periods=1).max())
    s["y"] = (share >= WET_SHARE).astype("float32").where(has)
    return s[["cell_id", "step_start", "s1_water_n", "s1_flood_share_any", "y",
              "seen_wet_prev_step", "seen_wet_max_prev_4steps"]]


def build(code: int, years, up: pd.DataFrame) -> Path:
    st = static_table(code)
    lab = labels(code)
    lab = lab[lab["cell_id"].isin(st["cell_id"])]
    r, c = rain_daily.pixel_of(st["lon"].to_numpy(), st["lat"].to_numpy())
    flat = r * rain_daily.W + c
    upix, inv = np.unique(flat, return_inverse=True)
    rows, cols = upix // rain_daily.W, upix % rain_daily.W
    rain = Rain(range(min(years) - 1, max(years) + 2), rows, cols)
    steps = sorted(pd.Timestamp(t) for t in lab["step_start"].unique())
    steps = [t for t in steps if t.year in years
             and rain.idx(t) - LAG - 60 >= 0 and rain.idx(t) + AHEAD <= rain.n_valid]
    lab = lab[lab["step_start"].isin(steps)]
    normals = rain_normals(rows, cols, steps)
    rf = rain_features(rain, normals, steps, rows, cols)
    pix = pd.DataFrame({"cell_id": st["cell_id"].to_numpy(), "_p": inv})
    parts = []
    for t, grp in lab.groupby("step_start"):
        m = grp.merge(pix, on="cell_id", how="left")
        p = m["_p"].to_numpy()
        for name, vals in rf[t].items():
            m[name] = vals[p].astype("float32")
        parts.append(m.drop(columns=["_p"]))
    t = pd.concat(parts, ignore_index=True)
    doy = t["step_start"].dt.dayofyear
    t["season_sin"] = np.sin(2 * np.pi * doy / 365.25).astype("float32")
    t["season_cos"] = np.cos(2 * np.pi * doy / 365.25).astype("float32")
    t = t.merge(up, left_on="step_start", right_index=True, how="left")
    t = t.merge(st, on="cell_id", how="left")
    t.insert(0, "district_code", code)
    for col in t.select_dtypes("float64").columns:
        t[col] = t[col].astype("float32")
    path = out_dir() / f"table_{code}.parquet"
    t.to_parquet(path, index=False)
    log.info("%d: %d rows, %d steps, flooded rows %.2f%%", code, len(t), len(steps),
             100 * t["y"].mean())
    return path


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--districts", nargs="*", type=int, default=list(PILOTS))
    p.add_argument("--years", nargs="*", type=int, default=list(range(2017, 2027)))
    a = p.parse_args()
    up = upstream_steps()
    for code in a.districts:
        build(code, set(a.years), up)


if __name__ == "__main__":
    main()
