# packages/backend/app/services/flood_extent.py
"""Module 3 — vectorising detected flood water into storable polygons.

The observation pipeline deliberately never moves imagery: it thresholds SAR
backscatter inside Earth Engine and reduces the per-pixel mask to one number
per district. That is the right default, and it is why the flood *severity*
path is cheap enough to run nightly over 119 districts.

But a severity score cannot show a river spilling across one corner of a
district. This module answers the other question — *where* is the water — by
vectorising the same mask, and it keeps the pipeline's principle intact: the
raster never leaves Earth Engine. `reduceToVectors` runs server-side,
`simplify` runs server-side, and what crosses the wire is already a small,
tolerance-bounded FeatureCollection.

**The mask is the same one the severity path uses**, built from the same
registry spec: VV below the configured cut (-15 dB) and, where a slope limit is
set, flat ground from the SRTM DEM. One definition of "water", used twice, so
an extent polygon can never disagree with the score drawn over it.

**Cost is the reason this is opt-in.** Vectorising is materially more expensive
per scene than reducing to a mean, so it runs for districts that the flood
engine has already flagged, not for all 119 every night.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.events import FloodExtent
from app.ingestion.config import IngestionSettings, ingestion_settings
from app.ingestion.gee_client import EarthEngineClient
from app.ingestion.registry import DATASETS, DerivedSpec
from app.intelligence import flood as flood_engine

logger = logging.getLogger(__name__)

EXTENT_VERSION = "fx1"

#: Vectorisation scale in metres. Coarser than the 10 m source on purpose: at
#: 10 m a flooded district vectorises into tens of thousands of specks, which
#: is a slow request and an unusable payload. 100 m keeps the shape of the
#: inundation while collapsing speckle.
VECTOR_SCALE_M = 100.0

#: Vertex tolerance applied after vectorising. Stored on each row so a consumer
#: knows the geometry's precision rather than assuming it is exact.
SIMPLIFY_METRES = 200.0

#: Hard ceiling on polygons returned per district. A response that would exceed
#: this is truncated to the largest polygons and says so, rather than returning
#: a payload the map cannot draw.
MAX_POLYGONS = 400

#: Severities worth vectorising. NONE and UNKNOWN produce no useful polygon and
#: would spend GEE quota to draw nothing.
DEFAULT_SEVERITIES = (
    flood_engine.MINOR,
    flood_engine.MODERATE,
    flood_engine.MAJOR,
    flood_engine.SEVERE,
)


class ExtentUnavailable(RuntimeError):
    """Earth Engine could not supply a flood extent."""


@dataclass
class RegionExtent:
    region_id: str
    observation_date: date
    geometry: Optional[dict]
    water_area_km2: Optional[float]
    polygon_count: int
    truncated: bool = False

    def to_json(self) -> dict[str, Any]:
        return {
            "region_id": self.region_id,
            "observation_date": self.observation_date.isoformat(),
            "geometry": self.geometry,
            "water_area_km2": self.water_area_km2,
            "polygon_count": self.polygon_count,
            "truncated": self.truncated,
        }


@dataclass
class ExtentResult:
    regions_requested: int
    regions_vectorised: int
    regions_empty: list[str] = field(default_factory=list)
    failures: dict[str, str] = field(default_factory=dict)

    def to_json(self) -> dict[str, Any]:
        return {
            "regions_requested": self.regions_requested,
            "regions_vectorised": self.regions_vectorised,
            "regions_empty": self.regions_empty,
            "failures": self.failures,
            "vector_scale_m": VECTOR_SCALE_M,
            "simplify_metres": SIMPLIFY_METRES,
            "calculation_version": EXTENT_VERSION,
        }


def water_spec() -> DerivedSpec:
    """The registry's water-mask definition — the single source of the cut."""
    for spec in DATASETS["sentinel1"].derived:
        if spec.expression == "water_mask":
            return spec
    raise ExtentUnavailable(
        "sentinel1 has no water_mask derived spec; flood extent needs the same "
        "mask definition the severity path uses"
    )


def _vectorise(
    settings: IngestionSettings,
    region_ids: list[str],
    window_start: date,
    window_end: date,
) -> dict[str, RegionExtent]:
    """Blocking Earth Engine vectorisation. Called via a worker thread."""
    client = EarthEngineClient(settings)
    client.initialise()
    ee = client.ee
    s = settings
    spec = water_spec()

    regions = ee.FeatureCollection(s.GEE_ROI_ASSET_ID).filter(
        ee.Filter.inList(
            s.GEE_ROI_ID_PROPERTY,
            # GAUL ids are integers in the asset; the database stores strings.
            [int(r) if str(r).isdigit() else r for r in region_ids],
        )
    )

    scenes = (
        ee.ImageCollection(DATASETS["sentinel1"].asset_id)
        .filterDate(window_start.isoformat(), window_end.isoformat())
        .filterBounds(regions)
        .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
        .filter(ee.Filter.eq("instrumentMode", "IW"))
        .select("VV")
    )

    # Minimum, not mean, across the window: water is the DARK extreme, and a
    # mean over a window containing one flooded pass and three dry ones would
    # average the flood away. The minimum keeps any pass that saw water.
    composite = scenes.min()

    water = composite.lt(spec.threshold)
    if spec.max_slope_degrees is not None:
        water = water.And(
            ee.Terrain.slope(ee.Image("USGS/SRTMGL1_003")).lt(spec.max_slope_degrees)
        )
    water = water.selfMask()

    def _per_region(feature):
        geom = feature.geometry()
        vectors = water.reduceToVectors(
            geometry=geom,
            scale=VECTOR_SCALE_M,
            geometryType="polygon",
            eightConnected=True,
            maxPixels=1e9,
            bestEffort=True,
        ).map(
            lambda f: ee.Feature(
                f.geometry().simplify(maxError=SIMPLIFY_METRES)
            ).set({"area_km2": f.geometry().area(maxError=SIMPLIFY_METRES).divide(1e6)})
        )
        return feature.set(
            {
                "region_id": ee.Algorithms.String(feature.get(s.GEE_ROI_ID_PROPERTY)),
                "water": vectors.limit(MAX_POLYGONS, "area_km2", False),
                "polygon_count": vectors.size(),
                "water_area_km2": vectors.aggregate_sum("area_km2"),
            }
        )

    payload = client.with_retry(
        lambda: regions.map(_per_region).getInfo(),
        description=(
            f"vectorise flood extent for {len(region_ids)} region(s) "
            f"{window_start}..{window_end}"
        ),
    )

    extents: dict[str, RegionExtent] = {}
    for feature in (payload or {}).get("features", []):
        props = feature.get("properties") or {}
        region_id = props.get("region_id")
        if region_id is None:
            continue
        water_fc = props.get("water") or {}
        polygons = water_fc.get("features", []) if isinstance(water_fc, dict) else []
        count = int(props.get("polygon_count") or len(polygons))
        extents[str(region_id)] = RegionExtent(
            region_id=str(region_id),
            observation_date=window_end,
            geometry=(
                {"type": "FeatureCollection", "features": polygons}
                if polygons
                else None
            ),
            water_area_km2=(
                round(float(props["water_area_km2"]), 3)
                if props.get("water_area_km2") is not None
                else None
            ),
            polygon_count=count,
            truncated=count > MAX_POLYGONS,
        )
    return extents


async def vectorise_and_store(
    db: AsyncSession,
    *,
    regions: Iterable[tuple[str, Optional[str], Optional[float]]],
    window_start: date,
    window_end: date,
    settings: Optional[IngestionSettings] = None,
) -> ExtentResult:
    """Vectorise flood water for the given districts and upsert the polygons.

    `regions` is (region_id, severity, new_water_area_km2) — the flood engine's
    own output, so the stored extent carries the severity that motivated it and
    the baseline-differenced area the score was built from. The polygons show
    *all* standing water; `new_water_area_km2` is how much of it is above
    normal, and the two are kept apart rather than conflated.
    """
    settings = settings or ingestion_settings
    targets = list(regions)
    result = ExtentResult(regions_requested=len(targets), regions_vectorised=0)
    if not targets:
        return result

    region_ids = [r[0] for r in targets]
    try:
        extents = await asyncio.to_thread(
            _vectorise, settings, region_ids, window_start, window_end
        )
    except Exception as exc:  # noqa: BLE001 - reported, never silently dropped
        logger.exception("flood extent vectorisation failed")
        raise ExtentUnavailable(str(exc)) from exc

    spec = water_spec()
    now = datetime.now(timezone.utc)
    rows: list[dict[str, Any]] = []

    for region_id, severity, new_area in targets:
        extent = extents.get(region_id)
        if extent is None or extent.geometry is None:
            # No polygon is a real finding for a district whose water is below
            # the vectorisation scale; recorded as empty rather than omitted,
            # so "checked and found nothing" is distinguishable from "not run".
            result.regions_empty.append(region_id)
        rows.append(
            {
                "region_id": region_id,
                "observation_date": window_end,
                "geometry": extent.geometry if extent else None,
                "water_area_km2": extent.water_area_km2 if extent else None,
                "new_water_area_km2": new_area,
                "polygon_count": extent.polygon_count if extent else 0,
                "severity": severity,
                "simplify_metres": SIMPLIFY_METRES,
                "threshold_db": spec.threshold,
                "max_slope_degrees": spec.max_slope_degrees,
                "source": DATASETS["sentinel1"].asset_id,
                "calculation_version": EXTENT_VERSION,
                "computed_at": now,
            }
        )
        if extent is not None and extent.geometry is not None:
            result.regions_vectorised += 1

    statement = pg_insert(FloodExtent).values(rows)
    await db.execute(
        statement.on_conflict_do_update(
            constraint="uq_flood_extent_region_date",
            set_={
                "geometry": statement.excluded.geometry,
                "water_area_km2": statement.excluded.water_area_km2,
                "new_water_area_km2": statement.excluded.new_water_area_km2,
                "polygon_count": statement.excluded.polygon_count,
                "severity": statement.excluded.severity,
                "computed_at": statement.excluded.computed_at,
            },
        )
    )
    await db.commit()
    return result


async def latest_extents(
    db: AsyncSession, *, limit: int = 200, region_id: Optional[str] = None
) -> list[FloodExtent]:
    """Most recent stored extents, newest first. Bounded by `limit` always."""
    query = select(FloodExtent).order_by(
        FloodExtent.observation_date.desc(), FloodExtent.region_id
    )
    if region_id:
        query = query.where(FloodExtent.region_id == region_id)
    return list((await db.execute(query.limit(limit))).scalars().all())
