"""Fixed facts about each 1 km square: soil, rivers and flood history.

    python -m landgrid.land            # all pilot districts (skips finished)
    python -m landgrid.land --force

Writes DATA_DIR/grid/land_<code>.parquet, one row per square (all squares,
joined to cells_<code>.parquet on cell_id). These do not change over time,
so they are fetched once.

Soil (OpenLandMap, 250 m) - how much water the land holds, i.e. how fast it
dries out in a drought and how fast it saturates in a flood:
  sand_top_pct, clay_top_pct          0-30 cm average, % by weight
  field_capacity_top_pct / _sub_pct   water held at field capacity, % by
                                      volume, 0-30 cm / 60-100 cm
Rivers (HydroSHEDS free-flowing rivers; MERIT Hydro 90 m):
  dist_river_km        to the nearest river with mean flow >= 10 m3/s
  dist_major_river_km  to the nearest river with mean flow >= 500 m3/s
                       (both capped at 60 km; canals are not in the data)
  upstream_area_km2    largest area draining through the square
Flood history and hazard:
  flood_db_events      Global Flood Database 2000-2018: average number of
                       mapped flood events per pixel of the square
  flood_db_ever_share  share of the square flooded in at least one event
  glofas_rp10_depth_m / glofas_rp100_depth_m
                       GloFAS modelled river-flood depth for a 1-in-10 and
                       1-in-100 year flood, averaged over the square (0 = dry)
  glofas_rp100_share_0_5m  share of the square under >= 0.5 m of water in a
                       1-in-100 flood (GloFAS marks most of these flat
                       plains with some water, so 0.5 m separates them)
  water_seasonality_months  JRC: months per year water is usually present
  water_recurrence_pct      JRC: how often water returns year to year
"""
from __future__ import annotations

import argparse
import logging

import pandas as pd

from . import config, store
from .earth import cells_from_ids, district_geometry, ee, to_frame

log = logging.getLogger("landgrid.land")

RIVER_CAP_M = 60_000


def land_image(code: int):
    e = ee()
    region = district_geometry(code).buffer(RIVER_CAP_M)

    def mean_of(asset, bands, name):
        return e.Image(asset).select(bands).reduce(e.Reducer.mean()).rename(name)

    soil = e.Image.cat([
        mean_of("OpenLandMap/SOL/SOL_SAND-WFRACTION_USDA-3A1A1A_M/v02", ["b0", "b10", "b30"], "sand_top_pct"),
        mean_of("OpenLandMap/SOL/SOL_CLAY-WFRACTION_USDA-3A1A1A_M/v02", ["b0", "b10", "b30"], "clay_top_pct"),
        mean_of("OpenLandMap/SOL/SOL_WATERCONTENT-33KPA_USDA-4B1C_M/v01", ["b0", "b10", "b30"],
                "field_capacity_top_pct"),
        mean_of("OpenLandMap/SOL/SOL_WATERCONTENT-33KPA_USDA-4B1C_M/v01", ["b60", "b100"],
                "field_capacity_sub_pct"),
    ])

    rivers = e.FeatureCollection("WWF/HydroSHEDS/v1/FreeFlowingRivers").filterBounds(region)

    def dist_km(min_flow, name):
        r = rivers.filter(e.Filter.gte("DIS_AV_CMS", min_flow))
        return r.distance(RIVER_CAP_M, 50).unmask(RIVER_CAP_M).divide(1000).rename(name)

    floods = e.ImageCollection("GLOBAL_FLOOD_DB/MODIS_EVENTS/V1").filterBounds(region).select("flooded")
    events = floods.sum().unmask(0)
    glofas = e.ImageCollection("JRC/CEMS_GLOFAS/FloodHazard/v2_1").filterBounds(region).mosaic()
    rp10 = glofas.select("RP10_depth").unmask(0)
    rp100 = glofas.select("RP100_depth").unmask(0)
    gsw = e.Image("JRC/GSW1_4/GlobalSurfaceWater")

    hydro = e.Image.cat([
        dist_km(10, "dist_river_km"),
        dist_km(500, "dist_major_river_km"),
        events.rename("flood_db_events"),
        events.gt(0).rename("flood_db_ever_share"),
        rp10.rename("glofas_rp10_depth_m"),
        rp100.rename("glofas_rp100_depth_m"),
        rp100.gte(0.5).rename("glofas_rp100_share_0_5m"),
        gsw.select("seasonality").unmask(0).rename("water_seasonality_months"),
        gsw.select("recurrence").unmask(0).rename("water_recurrence_pct"),
    ])
    upa = e.Image("MERIT/Hydro/v1_0_1").select("upa").rename("upstream_area_km2")
    return soil.addBands(hydro), upa


def build(code: int) -> pd.DataFrame:
    e = ee()
    ids = pd.read_parquet(store.grid_path(code))["cell_id"].astype(str).tolist()
    if not ids:
        return pd.DataFrame(columns=["district_code", "cell_id"])
    mean_img, upa = land_image(code)
    parts = []
    for b in range(0, len(ids), 1000):
        chunk = ids[b:b + 1000]
        cells = cells_from_ids(chunk)
        st = mean_img.reduceRegions(collection=cells, reducer=e.Reducer.mean(), scale=90, tileScale=4)
        st = upa.reduceRegions(collection=st, reducer=e.Reducer.max().setOutputs(["upstream_area_km2"]),
                               scale=90, tileScale=4)
        parts.append(to_frame(st, expected=len(chunk)))
    df = pd.concat(parts, ignore_index=True)
    df.insert(0, "district_code", code)
    df["cell_id"] = df["cell_id"].astype(str)
    return df


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--force", action="store_true")
    args = p.parse_args(argv)
    for code, name in config.DISTRICTS.items():
        if not store.grid_path(code).exists():
            continue
        path = config.DATA_DIR / "grid" / f"land_{code}.parquet"
        if path.exists() and not args.force:
            log.info("%s: land facts exist, skipping", name)
            continue
        log.info("%s: fetching land facts...", name)
        df = build(code)
        store.write_atomic(df, path)
        log.info("%s: %d squares", name, len(df))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    main()
