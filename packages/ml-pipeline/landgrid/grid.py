"""Build the 1 km farmland grid for each pilot district.

    python -m landgrid.grid            # all pilot districts (skips finished ones)
    python -m landgrid.grid --force    # rebuild

Writes DATA_DIR/grid/cells_<code>.parquet: one row per 1 km square with its
land-cover shares and fixed terrain/water features, and `farmland` = True
when cropland covers at least MIN_CROP_SHARE of it.
"""
from __future__ import annotations

import argparse
import json
import logging

import pandas as pd

from . import config, store
from .earth import cells_from_ids, ee, grid_ids, to_frame

log = logging.getLogger("landgrid.grid")

WORLDCOVER = {10: "tree", 20: "shrub", 30: "grass", 40: "crop", 50: "built", 60: "bare", 80: "water"}


def static_image():
    e = ee()
    wc = e.ImageCollection("ESA/WorldCover/v200").first()
    shares = e.Image.cat([wc.eq(k).rename(f"share_{v}") for k, v in WORLDCOVER.items()])
    dem = (e.ImageCollection("COPERNICUS/DEM/GLO30").select("DEM").mosaic()
           .setDefaultProjection("EPSG:4326", None, 30))
    terrain = e.Image.cat([
        dem.rename("elevation_m"),
        e.Terrain.slope(dem).rename("slope_deg"),
        e.Image("MERIT/Hydro/v1_0_1").select("hnd").rename("height_above_drainage_m"),
        e.Image("JRC/GSW1_4/GlobalSurfaceWater").select("occurrence").unmask(0)
         .rename("water_occurrence_pct"),
    ])
    return shares.addBands(terrain)


def build(code: int):
    e = ee()
    img = static_image()
    # Fetch in batches of squares rebuilt from their ids (see cells_from_ids).
    ids = grid_ids(code)
    if not ids:  # district too small to hold a whole square
        return pd.DataFrame(columns=["district_code", "cell_id", "lon", "lat", "share_crop", "farmland"])
    parts = []
    for b in range(0, len(ids), 1000):
        chunk = ids[b:b + 1000]
        st = img.reduceRegions(collection=cells_from_ids(chunk), reducer=e.Reducer.mean(), scale=30, tileScale=8)
        st = st.map(lambda f: f.set({
            "lon": f.geometry().centroid(1).transform("EPSG:4326", 1).coordinates().get(0),
            "lat": f.geometry().centroid(1).transform("EPSG:4326", 1).coordinates().get(1),
        }))
        parts.append(to_frame(st, expected=len(chunk)))
    df = pd.concat(parts, ignore_index=True)
    keep = ["cell_id", "lon", "lat", *[f"share_{v}" for v in WORLDCOVER.values()],
            "elevation_m", "slope_deg", "height_above_drainage_m", "water_occurrence_pct"]
    df = df[[c for c in keep if c in df.columns]].copy()
    df.insert(0, "district_code", code)
    df["farmland"] = df["share_crop"].fillna(0) >= config.MIN_CROP_SHARE
    return df


def list_districts() -> dict[int, str]:
    """Every Pakistan district in the boundary dataset, saved once."""
    if config.DISTRICTS_FILE.exists():
        return config._load_districts()
    e = ee()
    fc = e.FeatureCollection(config.BOUNDARIES).filter(e.Filter.eq("ADM0_NAME", "Pakistan"))
    codes = fc.aggregate_array("ADM2_CODE").getInfo()
    names = fc.aggregate_array("ADM2_NAME").getInfo()
    out = {int(c): n for c, n in zip(codes, names)}
    config.DISTRICTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = config.DISTRICTS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(config.DISTRICTS_FILE)
    log.info("listed %d districts", len(out))
    return out


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--force", action="store_true")
    args = p.parse_args(argv)
    # Test districts first, so they are ready before the rest.
    districts = list_districts()
    order = [c for c in config.TEST_DISTRICTS if c in districts]
    order += [c for c in districts if c not in config.TEST_DISTRICTS]
    failed = []
    for code in order:
        name = districts[code]
        path = store.grid_path(code)
        if path.exists() and not args.force:
            log.info("%s: grid exists, skipping", name)
            continue
        log.info("%s: building grid...", name)
        try:
            df = build(code)
        except Exception as exc:  # noqa: BLE001 - one district must not stop the rest
            log.error("%s: FAILED, run again to retry: %s", name, str(exc)[:200])
            failed.append(name)
            continue
        store.write_atomic(df, path)
        log.info("%s: %d squares, %d farmland", name, len(df), int(df["farmland"].sum()))
    if failed:
        log.error("grid failed for %d districts: %s", len(failed), failed)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    main()
