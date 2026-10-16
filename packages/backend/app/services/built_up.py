# packages/backend/app/services/built_up.py
"""Built-up surface per district, for Module 5.

Damage is meaningless without a denominator. A 6 dB backscatter change over a
district tells you nothing about buildings unless you know how much of that
district is built on — so the damage engine refuses to score a region whose
built-up fraction is unknown, and this is what supplies it.

**Why this is not an ingested dataset.** GHSL publishes built-up surface at
five-year epochs. Writing it into `gee_satellite_observations` on the pipeline's
daily cadence would repeat a constant across a million rows and make the
freshness checks lie about it being stale. It is a static property of a
district, so it lives beside `area_km2` in `gv_region_geometry_stats` and is
refreshed only when someone asks.

**The measurement.** `GHS_BUILT_S` gives built-up surface in square metres per
100 m cell. Dividing by the 10 000 m² cell area turns it into a fraction, and
the MEAN of that fraction over a district is the district's built-up fraction.
The whole per-pixel computation collapses to one number inside Earth Engine, so
no raster crosses the wire — the same principle the observation pipeline runs on.
"""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.events import RegionGeometryStats
from app.ingestion.config import IngestionSettings, ingestion_settings
from app.ingestion.gee_client import EarthEngineClient

logger = logging.getLogger(__name__)

#: Global Human Settlement Layer, built-up surface. Multi-temporal, 100 m.
GHSL_ASSET = "JRC/GHSL/P2023A/GHS_BUILT_S"
GHSL_BAND = "built_surface"
#: Square metres in one 100 m cell — the denominator that makes a fraction.
CELL_AREA_M2 = 10_000.0
#: Epoch to read. The most recent GHSL observation rather than a projection:
#: the collection also carries modelled 2025/2030 layers, and a modelled future
#: is not a measurement.
DEFAULT_EPOCH = 2020
#: Reduction scale. The source is 100 m; reducing at native resolution over 119
#: districts is affordable and avoids resampling a surface-area quantity.
REDUCE_SCALE_M = 100.0

SOURCE = f"{GHSL_ASSET} ({GHSL_BAND})"


class BuiltUpUnavailable(RuntimeError):
    """Earth Engine could not supply built-up surface."""


@dataclass
class BuiltUpResult:
    epoch: int
    regions_updated: int
    regions_missing: list[str]
    source: str = SOURCE

    def to_json(self) -> dict[str, Any]:
        return {
            "epoch": self.epoch,
            "source": self.source,
            "regions_updated": self.regions_updated,
            "regions_missing": self.regions_missing,
            "note": (
                "Built-up surface is static between GHSL epochs; this does not "
                "need to run on the ingestion cadence."
            ),
        }


def _export_built_up(settings: IngestionSettings, epoch: int) -> dict[str, float]:
    """Blocking Earth Engine reduction. Called via a worker thread.

    Returns region_id -> built-up fraction in [0, 1].
    """
    client = EarthEngineClient(settings)
    client.initialise()
    ee = client.ee
    s = settings

    image = (
        ee.ImageCollection(GHSL_ASSET)
        .filter(ee.Filter.eq("start_year", epoch))
        .first()
        .select(GHSL_BAND)
        # m² of built surface per cell -> fraction of the cell that is built on.
        .divide(CELL_AREA_M2)
    )

    collection = ee.FeatureCollection(s.GEE_ROI_ASSET_ID)
    if s.GEE_ROI_COUNTRY and s.GEE_ROI_COUNTRY_PROPERTY:
        collection = collection.filter(
            ee.Filter.eq(s.GEE_ROI_COUNTRY_PROPERTY, s.GEE_ROI_COUNTRY)
        )
    provinces = s.roi_provinces
    if provinces and s.GEE_ROI_PROVINCE_PROPERTY:
        collection = collection.filter(
            ee.Filter.inList(s.GEE_ROI_PROVINCE_PROPERTY, provinces)
        )
    excluded = s.roi_excluded_provinces
    if excluded and s.GEE_ROI_PROVINCE_PROPERTY:
        collection = collection.filter(
            ee.Filter.inList(s.GEE_ROI_PROVINCE_PROPERTY, excluded).Not()
        )
    if s.GEE_ROI_LIMIT:
        collection = collection.limit(s.GEE_ROI_LIMIT)

    id_prop = s.GEE_ROI_ID_PROPERTY
    reduced = image.reduceRegions(
        collection=collection,
        reducer=ee.Reducer.mean(),
        scale=REDUCE_SCALE_M,
        tileScale=4,
    ).select([id_prop, "mean"], ["region_id", "built_up_fraction"], False)

    payload = client.with_retry(
        lambda: reduced.getInfo(),
        description=f"reduce GHSL built-up surface for epoch {epoch}",
    )

    fractions: dict[str, float] = {}
    for feature in (payload or {}).get("features", []):
        props = feature.get("properties") or {}
        region_id = props.get("region_id")
        value = props.get("built_up_fraction")
        if region_id is None or value is None:
            # A district with no GHSL coverage is left absent rather than
            # recorded as 0.0: "not measured" and "nothing built here" are
            # different, and only one of them should stop a damage assessment.
            continue
        fractions[str(region_id)] = float(value)
    return fractions


async def sync_built_up(
    db: AsyncSession,
    *,
    epoch: int = DEFAULT_EPOCH,
    settings: Optional[IngestionSettings] = None,
) -> BuiltUpResult:
    """Compute built-up fraction per district and store it on the region stats.

    Idempotent: re-running overwrites the same columns on the same 119 rows.
    Districts Earth Engine did not return are left untouched and reported, so a
    partial GHSL response degrades coverage rather than zeroing what was there.
    """
    settings = settings or ingestion_settings

    try:
        fractions = await asyncio.to_thread(_export_built_up, settings, epoch)
    except Exception as exc:  # noqa: BLE001 - surfaced to the caller as a 503
        logger.exception("GHSL built-up reduction failed")
        raise BuiltUpUnavailable(str(exc)) from exc

    if not fractions:
        raise BuiltUpUnavailable(
            f"GHSL returned no built-up values for epoch {epoch}"
        )

    rows = (await db.execute(select(RegionGeometryStats))).scalars().all()
    updated = 0
    missing: list[str] = []
    now = datetime.now(timezone.utc)

    for row in rows:
        fraction = fractions.get(row.region_id)
        if fraction is None:
            missing.append(row.region_id)
            continue
        row.built_up_fraction = round(fraction, 6)
        row.built_up_area_km2 = (
            round(fraction * row.area_km2, 4) if row.area_km2 else None
        )
        row.built_up_source = SOURCE
        row.built_up_epoch = epoch
        row.computed_at = now
        updated += 1

    await db.commit()
    return BuiltUpResult(epoch=epoch, regions_updated=updated, regions_missing=missing)
