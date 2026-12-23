"""Extra inputs found missing after the main download (2026-12-18).

    python -m landgrid.extras            # both parts, skips finished work
    python -m landgrid.extras irrigation
    python -m landgrid.extras upstream

irrigation  Share of each 1 km square that is irrigated cropland, from the
            USGS GFSAD1000 cropland map (2010, 1 km). Drought needs it: an
            irrigated field stays green in a dry year.
            -> grid/irrigation_<code>.parquet

upstream    Rain, snowmelt and runoff in every 8-day step, 2000 to today,
            summed over each mountain sub-basin of the Indus system (HydroBASINS
            level 5, Indus basin, north of 32.5 N: upper Indus, Kabul, Jhelum,
            Chenab, Ravi, Sutlej headwaters). River floods in the plains start
            there, often far from the flooded square. Daily river discharge
            (GloFAS) is not on Earth Engine; this is the stand-in.
            -> upstream/upstream_<year>.parquet  (one row per basin x step)
"""
from __future__ import annotations

import argparse
import logging
from datetime import date

import pandas as pd

from . import config, store
from .datasets import steps
from .earth import cells_from_ids, ee, to_frame

log = logging.getLogger(__name__)

UP_DIR = config.DATA_DIR / "upstream"
TARBELA = (72.70, 34.09)  # a point on the Indus, to find its level-3 basin
MIN_LAT = 32.5
# GFSAD1000 classes: 1 irrigated major, 2 irrigated minor, 3 rainfed,
# 4 rainfed minor fragments, 5 rainfed very minor fragments, 0 not cropland.


def irrigation(code: int) -> pd.DataFrame:
    e = ee()
    ids = pd.read_parquet(store.grid_path(code))["cell_id"].astype(str).tolist()
    lc = e.Image("USGS/GFSAD1000_V1").select("landcover")
    img = e.Image.cat([
        lc.eq(1).Or(lc.eq(2)).rename("irrigated_share"),
        lc.gte(3).rename("rainfed_share"),
    ])
    parts = []
    for b in range(0, len(ids), 1000):
        chunk = ids[b:b + 1000]
        st = img.reduceRegions(collection=cells_from_ids(chunk), reducer=e.Reducer.mean(), scale=250, tileScale=4)
        parts.append(to_frame(st, expected=len(chunk)))
    df = pd.concat(parts, ignore_index=True) if parts else pd.DataFrame(columns=["cell_id"])
    df.insert(0, "district_code", code)
    df["cell_id"] = df["cell_id"].astype(str)
    return df


def run_irrigation(force: bool = False):
    for code, name in config.DISTRICTS.items():
        if not store.grid_path(code).exists():
            continue
        path = config.DATA_DIR / "grid" / f"irrigation_{code}.parquet"
        if path.exists() and not force:
            continue
        df = irrigation(code)
        store.write_atomic(df, path)
        log.info("irrigation %s: %d squares", name, len(df))


def basins():
    e = ee()
    pt = e.Geometry.Point(list(TARBELA))
    indus = e.FeatureCollection("WWF/HydroSHEDS/v1/Basins/hybas_3").filterBounds(pt).first().geometry()
    lv5 = e.FeatureCollection("WWF/HydroSHEDS/v1/Basins/hybas_5").filterBounds(indus)
    lv5 = lv5.map(lambda f: f.set("clat", f.geometry().centroid(1000).coordinates().get(1)))
    lv5 = lv5.filter(e.Filter.gt("clat", MIN_LAT))
    # keep only sub-basins mostly inside the Indus basin
    lv5 = lv5.map(lambda f: f.set("inside", f.geometry().intersection(indus, 1000).area(1000)
                                  .divide(f.geometry().area(1000))))
    return lv5.filter(e.Filter.gt("inside", 0.5)).select(["HYBAS_ID", "SUB_AREA"])


def upstream_year(year: int, fc) -> pd.DataFrame:
    """All steps of one year as one many-band image: a single aggregation,
    which restricted-mode Earth Engine allows next to the main download."""
    e = ee()
    col = e.ImageCollection("ECMWF/ERA5_LAND/DAILY_AGGR").select(
        ["total_precipitation_sum", "snowmelt_sum", "runoff_sum"], ["rain", "snowmelt", "runoff"])
    today = date.today()
    todo = [(s, t) for s, t in steps(year) if s < today]
    bands = []
    for i, (s, t) in enumerate(todo):
        bands.append(col.filterDate(s.isoformat(), t.isoformat()).sum()
                     .rename([f"rain__{i}", f"snowmelt__{i}", f"runoff__{i}"]))
    img = e.Image.cat(bands)
    recs = img.reduceRegions(collection=fc, reducer=e.Reducer.mean(), scale=11132, tileScale=4) \
        .map(lambda f: f.setGeometry(None)).getInfo()["features"]
    rows = []
    for r in recs:
        p = r["properties"]
        for i, (s, t) in enumerate(todo):
            rows.append({"hybas_id": p["HYBAS_ID"], "area_km2": p.get("SUB_AREA"), "step_start": s,
                         "n_days": (t - s).days,
                         **{f"{m}_mm": (p.get(f"{m}__{i}") or 0) * 1000 for m in ("rain", "snowmelt", "runoff")}})
    return pd.DataFrame(rows).sort_values(["step_start", "hybas_id"]).reset_index(drop=True)


def run_upstream(force: bool = False):
    UP_DIR.mkdir(parents=True, exist_ok=True)
    e = ee()
    info = basins().map(lambda f: f.setGeometry(f.geometry().simplify(2000))).getInfo()
    fc = e.FeatureCollection(info)
    log.info("upstream: %d mountain sub-basins", len(info["features"]))
    this_year = date.today().year
    for year in config.YEARS:
        path = UP_DIR / f"upstream_{year}.parquet"
        if path.exists() and not force and year < this_year:
            continue
        df = upstream_year(year, fc)
        store.write_atomic(df, path)
        log.info("upstream %d: %d rows", year, len(df))


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("part", nargs="?", choices=["irrigation", "upstream", "all"], default="all")
    p.add_argument("--force", action="store_true")
    a = p.parse_args(argv)
    if a.part in ("upstream", "all"):
        run_upstream(a.force)
    if a.part in ("irrigation", "all"):
        run_irrigation(a.force)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    main()
