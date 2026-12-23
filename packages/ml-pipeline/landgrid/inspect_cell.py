"""Show everything stored for the 1 km square nearest to a point.

    python -m landgrid.inspect_cell --lat 28.30 --lon 68.20 --year 2022

Prints the square's land facts (crop share, elevation, ...) and, for the chosen
year, one row per 8-day step with the main rain / soil / vegetation / radar
values. Read-only: it only reads the parquet files written by landgrid.fetch.
"""
from __future__ import annotations

import argparse
import glob

import numpy as np
import pandas as pd

from .config import DATA_DIR, DISTRICTS

SHOW = {
    "chirps": ["rain_chirps_mm"],
    "era5": ["air_tmax_c", "soil_water_0_7cm"],
    "smap": ["soil_moisture_rootzone"],
    "modis_et": ["et_mm"],
    "modis_lst": ["lst_day_c"],
    "sentinel2": ["s2_ndvi", "s2_ndmi"],
    "sentinel1": ["s1_vv_db", "s1_vh_db"],
}


def nearest_cell(lat: float, lon: float) -> pd.Series:
    grids = pd.concat(pd.read_parquet(f) for f in glob.glob(str(DATA_DIR / "grid" / "cells_*.parquet")))
    # equirectangular distance in km is fine at this scale
    dx = (grids.lon - lon) * 111.32 * np.cos(np.radians(lat))
    dy = (grids.lat - lat) * 110.57
    dist = np.hypot(dx, dy)
    i = int(np.argmin(dist.values))
    cell = grids.iloc[i].copy()
    cell["distance_km"] = float(dist.iloc[i])
    return cell


def series(code: int, cell_id: str, year: int) -> pd.DataFrame:
    out = None
    for ds, cols in SHOW.items():
        files = glob.glob(str(DATA_DIR / "raw" / ds / str(code) / f"{year}-*.parquet"))
        if not files:
            continue
        d = pd.concat(pd.read_parquet(f, filters=[("cell_id", "==", cell_id)]) for f in files)
        d = d[["step_start", *[c for c in cols if c in d.columns]]].set_index("step_start")
        out = d if out is None else out.join(d, how="outer")
    return out.sort_index() if out is not None else pd.DataFrame()


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--lat", type=float, required=True)
    p.add_argument("--lon", type=float, required=True)
    p.add_argument("--year", type=int, default=2022)
    a = p.parse_args()

    cell = nearest_cell(a.lat, a.lon)
    code = int(cell.district_code)
    if cell.distance_km > 1.5:
        print(f"No square within 1.5 km (nearest is {cell.distance_km:.1f} km away). "
              f"Covered districts: {', '.join(DISTRICTS.values())}")
        return
    print(f"\nSquare {cell.cell_id} in {DISTRICTS.get(code, code)}  "
          f"(centre {cell.lat:.4f}, {cell.lon:.4f}; {cell.distance_km:.2f} km from your point)")
    print(f"  farmland: {bool(cell.farmland)}   crop share: {cell.share_crop:.0%}   "
          f"built: {cell.share_built:.0%}   water: {cell.share_water:.0%}")
    print(f"  elevation: {cell.elevation_m:.0f} m   slope: {cell.slope_deg:.1f} deg   "
          f"height above drainage: {cell.height_above_drainage_m:.1f} m   "
          f"historic water: {cell.water_occurrence_pct:.0f}%")

    s = series(code, cell.cell_id, a.year)
    if s.empty:
        print(f"\nNo time-series data for {a.year} (square may not be farmland).")
        return
    pd.set_option("display.width", 200, "display.max_rows", 60)
    print(f"\n8-day steps in {a.year}:")
    print(s.round(2).to_string())


if __name__ == "__main__":
    main()
