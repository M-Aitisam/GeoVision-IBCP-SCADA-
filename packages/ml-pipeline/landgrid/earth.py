"""Earth Engine session and shared server-side helpers."""
from __future__ import annotations

import sys
from functools import lru_cache
from pathlib import Path

from . import config

_BACKEND = Path(__file__).resolve().parents[2] / "backend"


@lru_cache(maxsize=1)
def ee():
    """Initialise Earth Engine with the backend's service account.

    Reuses the backend client so the key is read the same way everywhere and
    never printed.
    """
    if str(_BACKEND) not in sys.path:
        sys.path.insert(0, str(_BACKEND))
    from dotenv import load_dotenv

    load_dotenv(_BACKEND / ".env")
    from app.ingestion.gee_client import EarthEngineClient  # noqa: E402

    client = EarthEngineClient()
    client.initialise()
    return client.ee


def district_geometry(code: int):
    e = ee()
    fc = e.FeatureCollection(config.BOUNDARIES).filter(e.Filter.eq("ADM2_CODE", code))
    return fc.first().geometry()


def grid_cells(code: int):
    """All 1 km squares whose centre lies inside the district (used once, to
    build the grid). `coveringGrid` names each square "<x>,<y>": its position
    in kilometres in GRID_CRS."""
    e = ee()
    geom = district_geometry(code)
    proj = e.Projection(config.GRID_CRS).atScale(config.CELL_M)
    return geom.coveringGrid(proj).filter(e.Filter.bounds(geom)).map(
        lambda f: f.set("inside", geom.contains(f.geometry().centroid(1), 1))
    ).filter(e.Filter.eq("inside", True))


def grid_ids(code: int) -> list[str]:
    """Ids of all squares whose centre lies inside the district.

    coveringGrid runs out of Earth Engine memory on districts with very
    detailed boundaries (Lasbela's coastline, 2026-12-09). Then: list every
    square of the district's bounding box client-side and keep those whose
    centre point falls inside the exact (unsimplified) boundary, in batches.
    Both ways give the same ids ("<x>,<y>" km in GRID_CRS).
    """
    import math
    e = ee()
    try:
        return grid_cells(code).aggregate_array("system:index").getInfo()
    except e.EEException as exc:
        if "memory" not in str(exc).lower():
            raise
    geom = district_geometry(code)
    m = config.CELL_M
    ring = geom.bounds(1, e.Projection(config.GRID_CRS)).coordinates().get(0).getInfo()
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    cand = [(x, y) for x in range(math.floor(min(xs) / m), math.ceil(max(xs) / m))
            for y in range(math.floor(min(ys) / m), math.ceil(max(ys) / m))]
    keep: list[str] = []
    for b in range(0, len(cand), 5000):
        pts = e.FeatureCollection([
            e.Feature(e.Geometry.Point([(x + 0.5) * m, (y + 0.5) * m], config.GRID_CRS),
                      {"cell_id": f"{x},{y}"})
            for x, y in cand[b:b + 5000]])
        keep += pts.filterBounds(geom).aggregate_array("cell_id").getInfo()
    return keep


def cells_from_ids(ids: list[str]):
    """Rebuild squares exactly from their ids, client-side.

    Not a filter on coveringGrid: paging that collection is unreliable
    (toList(1000, offset) returned 927, 782 and 449 features on 2026-12-09).
    """
    e = ee()
    feats = []
    for cid in ids:
        x, y = (int(v) for v in cid.split(","))
        m = config.CELL_M
        rect = e.Geometry.Rectangle([x * m, y * m, (x + 1) * m, (y + 1) * m],
                                    config.GRID_CRS, False)
        feats.append(e.Feature(rect, {"cell_id": cid}))
    return e.FeatureCollection(feats)


def to_frame(fc, expected: int):
    """Fetch a small (<= ~1,000) FeatureCollection's properties as a
    DataFrame, failing loudly if any row is missing.

    Not ee.data.computeFeatures: on 2026-12-09 it returned 928 of 2,449
    features with no page token, i.e. it truncated silently.
    """
    import pandas as pd

    e = ee()
    flat = fc.map(lambda f: e.Feature(None, f.toDictionary()))
    rows = [f["properties"] for f in flat.getInfo()["features"]]
    if len(rows) != expected:
        raise RuntimeError(f"fetched {len(rows)} of {expected} features")
    return pd.DataFrame(rows)


def cropland_mask():
    e = ee()
    return e.ImageCollection("ESA/WorldCover/v200").first().eq(40)
