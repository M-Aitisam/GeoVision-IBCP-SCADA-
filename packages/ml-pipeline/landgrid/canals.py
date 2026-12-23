"""Canal and drain access for every 1 km square, from OpenStreetMap.

    python -m landgrid.canals [path/to/pakistan-latest.osm.pbf]

Input: the Geofabrik Pakistan extract (downloaded 2026-12-18 to
D:/IBCP-SCADA-data/downloads/osm, md5 checked). Ways tagged
waterway=canal / drain / ditch are read, densified to a point every 100 m and
projected to the grid CRS, then for each square centre:

  dist_canal_km        distance to the nearest canal
  dist_drain_km        distance to the nearest drain or ditch
  canal_km_within_5km  canal length within 5 km (how dense the network is)

-> grid/canals_<code>.parquet. Uses no Earth Engine quota.
"""
from __future__ import annotations

import logging
import sys
from pathlib import Path

import numpy as np
import osmium
import pandas as pd
from pyproj import Transformer
from scipy.spatial import cKDTree

from . import config, store

log = logging.getLogger(__name__)
PBF = Path("D:/IBCP-SCADA-data/downloads/osm/pakistan-latest.osm.pbf")
STEP_M = 100.0


def read_ways(pbf: Path) -> dict[str, list[np.ndarray]]:
    out: dict[str, list[np.ndarray]] = {"canal": [], "drain": []}
    fp = osmium.FileProcessor(str(pbf)).with_locations().with_filter(osmium.filter.KeyFilter("waterway"))
    for obj in fp:
        if not obj.is_way():
            continue
        kind = obj.tags.get("waterway")
        key = "canal" if kind == "canal" else "drain" if kind in ("drain", "ditch") else None
        if key is None:
            continue
        try:
            pts = np.array([(n.lon, n.lat) for n in obj.nodes if n.location.valid()])
        except osmium.InvalidLocationError:
            continue
        if len(pts) >= 2:
            out[key].append(pts)
    return out


def densify(lines: list[np.ndarray], tf: Transformer) -> np.ndarray:
    pts = []
    for ll in lines:
        x, y = tf.transform(ll[:, 0], ll[:, 1])
        xy = np.column_stack([x, y])
        for a, b in zip(xy[:-1], xy[1:]):
            n = max(1, int(np.ceil(np.hypot(*(b - a)) / STEP_M)))
            t = np.arange(n)[:, None] / n
            pts.append(a + t * (b - a))
        pts.append(xy[-1:])
    return np.vstack(pts) if pts else np.empty((0, 2))


def main(argv=None):
    pbf = Path(argv[0]) if argv else PBF
    tf = Transformer.from_crs("EPSG:4326", config.GRID_CRS, always_xy=True)
    ways = read_ways(pbf)
    log.info("OSM: %d canal ways, %d drain/ditch ways", len(ways["canal"]), len(ways["drain"]))
    canal = densify(ways["canal"], tf)
    drain = densify(ways["drain"], tf)
    t_canal, t_drain = cKDTree(canal), cKDTree(drain)
    m = config.CELL_M
    for code, name in config.DISTRICTS.items():
        if not store.grid_path(code).exists():
            continue
        ids = pd.read_parquet(store.grid_path(code))["cell_id"].astype(str)
        if ids.empty:
            continue
        xy = np.array([[(int(a) + 0.5) * m, (int(b) + 0.5) * m] for a, b in (s.split(",") for s in ids)])
        dc, _ = t_canal.query(xy)
        dd, _ = t_drain.query(xy)
        near = t_canal.query_ball_point(xy, r=5000, return_length=True)
        df = pd.DataFrame({"district_code": code, "cell_id": ids.values,
                           "dist_canal_km": dc / 1000, "dist_drain_km": dd / 1000,
                           "canal_km_within_5km": near * STEP_M / 1000})
        store.write_atomic(df, config.DATA_DIR / "grid" / f"canals_{code}.parquet")
    log.info("canal features written for %d districts", len(config.DISTRICTS))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    main(sys.argv[1:])
