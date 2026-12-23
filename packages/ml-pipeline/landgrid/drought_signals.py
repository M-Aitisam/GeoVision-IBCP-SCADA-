"""Layer A of the drought model: drought signals for every 1 km farmland
square and 8-day step, each compared with THE SAME SQUARE at the same time of
year in the other years.

Every signal is a percentile 0-100 where LOW = drier / more stressed than
usual for that place and season:

  rain_1m_pct, rain_3m_pct, rain_6m_pct  CHIRPS rain summed over the last 4,
                                         11 and 23 steps (~1, 3, 6 months;
                                         SPI-style, but empirical ranks)
  soil_pct        ERA5-Land root-zone (0-100 cm) soil water
  ndvi_pct        MODIS NDVI (crop greenness; a VCI-style percentile)
  et_ratio_pct    MODIS actual / potential evaporation (water stress)
  lst_pct         MODIS daytime land temperature, inverted (hot = low)
  tmax_pct        ERA5-Land max air temperature, inverted (hot = low)

Trends: everything except rain is first detrended per square and time of
year (land greening as irrigation spreads, warming), leave-one-year-out, so
early years do not all look like drought and recent years all look healthy.

Leave-one-year-out ranks: a year is ranked only against the OTHER years, so
the year being tested never shapes its own "normal" (and live, a new year is
ranked against all past years: the same thing). Percentiles are stored as
nullable uint8.

There is no combined index here on purpose: how much each signal matters is
learned from real crop losses in Layer B and applied in step 4.

    python -m landgrid.drought_signals [--districts ...]
Output: <DATA>/drought/signals_<code>.parquet
"""
from __future__ import annotations

import argparse
import glob
import logging
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import rankdata

from . import config

D = Path(config.DATA_DIR)
STEPS = 46
YEARS = list(config.YEARS)
log = logging.getLogger("drought_signals")


def out_dir() -> Path:
    p = D / "drought"
    p.mkdir(parents=True, exist_ok=True)
    return p


def farmland_cells(code: int) -> pd.Index:
    c = pd.read_parquet(D / "grid" / f"cells_{code}.parquet", columns=["cell_id", "farmland"])
    return pd.Index(c.loc[c["farmland"], "cell_id"])


def cube(code: int, ds: str, cols: list[str], cells: pd.Index) -> dict[str, np.ndarray]:
    """dataset columns -> float32 array (cells, years, steps), NaN where missing."""
    out = {c: np.full((len(cells), len(YEARS), STEPS), np.nan, np.float32) for c in cols}
    for f in glob.glob(str(D / "raw" / ds / str(code) / "*.parquet")):
        d = pd.read_parquet(f, columns=["cell_id", "step_start", *cols, f"{ds}_n"])
        d = d[d[f"{ds}_n"] > 0]
        t = pd.to_datetime(d["step_start"])
        yi = (t.dt.year - YEARS[0]).to_numpy()
        si = ((t - pd.to_datetime(t.dt.year.astype(str) + "-01-01")).dt.days // 8).to_numpy()
        ci = cells.get_indexer(d["cell_id"])
        ok = (ci >= 0) & (yi >= 0) & (yi < len(YEARS)) & (si < STEPS)
        for c in cols:
            out[c][ci[ok], yi[ok], si[ok]] = d[c].to_numpy()[ok]
    return out


def accumulate(a: np.ndarray, n: int) -> np.ndarray:
    """Sum over the last n steps (crossing year ends); NaN if any is missing."""
    cells = a.shape[0]
    s = a.reshape(cells, -1)
    filled = np.nan_to_num(s, nan=0.0).astype(np.float64)
    miss = np.isnan(s).astype(np.int32)
    cs = np.concatenate([np.zeros((cells, 1)), np.cumsum(filled, axis=1)], axis=1)
    cm = np.concatenate([np.zeros((cells, 1), np.int32), np.cumsum(miss, axis=1)], axis=1)
    i = np.arange(s.shape[1])
    lo = np.maximum(i + 1 - n, 0)
    tot = cs[:, i + 1] - cs[:, lo]
    bad = (cm[:, i + 1] - cm[:, lo] > 0) | (i + 1 < n)[None, :]
    tot[bad] = np.nan
    return tot.reshape(a.shape).astype(np.float32)


def loo_detrend(a: np.ndarray) -> np.ndarray:
    """Remove each square's long-term linear trend per time of year (e.g. land
    getting greener as irrigation spreads, or warming), leaving the year
    itself out of its own trend: leave-one-out residual = r / (1 - leverage)."""
    x = np.arange(a.shape[1], dtype=np.float64)[None, :, None]
    v = np.isfinite(a)
    y = np.where(v, a, 0.0).astype(np.float64)
    n = v.sum(axis=1, keepdims=True)
    with np.errstate(invalid="ignore", divide="ignore"):
        xm = (x * v).sum(axis=1, keepdims=True) / n
        ym = y.sum(axis=1, keepdims=True) / n
        dx = np.where(v, x - xm, 0.0)
        sxx = (dx ** 2).sum(axis=1, keepdims=True)
        b = (dx * (y - ym)).sum(axis=1, keepdims=True) / sxx
        r = y - (ym + b * (x - xm))
        h = 1.0 / n + (x - xm) ** 2 / sxx
        out = r / (1.0 - h)
    out[~v | (n < 8)] = np.nan
    return out.astype(np.float32)


def loo_percentile(a: np.ndarray) -> np.ndarray:
    """Percentile of each year among the OTHER years, per (cell, step)."""
    lo = rankdata(a, method="min", axis=1, nan_policy="omit")
    hi = rankdata(a, method="max", axis=1, nan_policy="omit")
    n = np.isfinite(a).sum(axis=1, keepdims=True)
    less = lo - 1
    ties_other = hi - lo  # equal values, not counting itself
    with np.errstate(invalid="ignore", divide="ignore"):
        p = 100.0 * (less + 0.5 * ties_other) / (n - 1)
    p[~np.isfinite(a) | (n < 8)] = np.nan  # too short a history to judge
    return p


def to_u8(p: np.ndarray) -> np.ndarray:
    return pd.array(np.where(np.isfinite(p), np.rint(p), np.nan).ravel(), dtype="UInt8")


def build(code: int) -> Path:
    t0 = time.time()
    cells = farmland_cells(code)
    sig: dict[str, np.ndarray] = {}

    rain = cube(code, "chirps", ["rain_chirps_mm"], cells)["rain_chirps_mm"]
    for name, n in (("rain_1m_pct", 4), ("rain_3m_pct", 11), ("rain_6m_pct", 23)):
        sig[name] = loo_percentile(accumulate(rain, n))
    del rain

    e = cube(code, "era5", ["soil_water_0_7cm", "soil_water_7_28cm", "soil_water_28_100cm",
                            "air_tmax_c"], cells)
    root = (7 * e["soil_water_0_7cm"] + 21 * e["soil_water_7_28cm"]
            + 72 * e["soil_water_28_100cm"]) / 100.0
    sig["soil_pct"] = loo_percentile(loo_detrend(root))
    sig["tmax_pct"] = 100.0 - loo_percentile(loo_detrend(e["air_tmax_c"]))
    del e, root

    # MODIS NDVI is a 16-day product: every other 8-day step is empty, so
    # carry a value forward one step (never more).
    ndvi = cube(code, "modis_veg", ["modis_ndvi"], cells)["modis_ndvi"]
    flat = ndvi.reshape(len(cells), -1)
    prev = np.concatenate([np.full((len(cells), 1), np.nan, np.float32), flat[:, :-1]], axis=1)
    flat = np.where(np.isnan(flat), prev, flat)
    sig["ndvi_pct"] = loo_percentile(loo_detrend(flat.reshape(ndvi.shape)))
    del ndvi, flat, prev
    et = cube(code, "modis_et", ["et_mm", "pet_mm"], cells)
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = np.where(et["pet_mm"] > 0, et["et_mm"] / et["pet_mm"], np.nan)
    sig["et_ratio_pct"] = loo_percentile(loo_detrend(ratio.astype(np.float32)))
    del et, ratio
    sig["lst_pct"] = 100.0 - loo_percentile(
        loo_detrend(cube(code, "modis_lst", ["lst_day_c"], cells)["lst_day_c"]))

    yy, ss = np.meshgrid(YEARS, np.arange(STEPS), indexing="ij")
    starts = (pd.to_datetime(pd.Series(yy.ravel()).astype(str) + "-01-01")
              + pd.to_timedelta(ss.ravel() * 8, unit="D")).to_numpy()
    df = pd.DataFrame({
        "cell_id": np.repeat(cells.to_numpy(), len(YEARS) * STEPS),
        "step_start": np.tile(starts, len(cells)),
    })
    for k, v in sig.items():
        df[k] = to_u8(v)
    df = df[df[list(sig)].notna().any(axis=1)]
    df.insert(0, "district_code", np.int32(code))
    path = out_dir() / f"signals_{code}.parquet"
    df.to_parquet(path, index=False)
    log.info("%d: %d squares, %d rows, %.0fs", code, len(cells), len(df), time.time() - t0)
    return path


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--districts", nargs="*", type=int, default=list(config.DISTRICTS))
    p.add_argument("--force", action="store_true")
    a = p.parse_args()
    for code in a.districts:
        if (out_dir() / f"signals_{code}.parquet").exists() and not a.force:
            continue
        try:
            build(code)
        except Exception:
            log.exception("%d failed", code)


if __name__ == "__main__":
    main()
