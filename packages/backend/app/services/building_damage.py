# packages/backend/app/services/building_damage.py
"""Module 9.5 — run building-level damage assessments (Earth Engine + storage).

    FLOOD EVENT (Module 9.3 extent for a district)
      → analysis area   = the extent's NEW-inundation polygons, buffered
      → pre-flood SAR   = the extent's own pre-flood reference window
      → post-flood SAR  = the days after the event window (water receding)
      → footprints      = BUILDING_FOOTPRINTS_ASSET ∩ analysis area
      → per building    = mean linear σ⁰ pre & post, pixel count, post water share
      → classify        = app.intelligence.building_damage (pure, documented)
      → persist         = gv_damage_assessments + gv_building_damage
      → consumers       = API / map / risk (hazard score) / alerts / reports

Everything heavy runs inside Earth Engine; only per-building numbers and the
footprint polygons cross the wire. Sentinel-1 is read through the same
registry asset and client as ingestion and Module 9.3 — no second pipeline.

Why the pre/post composites are MEDIANS without a spatial speckle filter:
footprints are a few pixels across, and a focal filter would blend the
surrounding ground into them. Speckle is reduced across time instead (several
passes per window), and each footprint is averaged over its own pixels in
LINEAR units before converting back to dB.

Failure is always explicit. Every assessment row has a status; nothing that
went wrong is ever written as SAFE.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import math
import uuid
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings as app_settings
from app.databases.timestampdb.events import (
    BuildingDamage,
    DamageAssessment,
    FloodExtent,
    RegionGeometryStats,
)
from app.databases.timestampdb.intelligence import AuditLog
from app.ingestion.config import IngestionSettings, ingestion_settings
from app.ingestion.gee_client import EarthEngineClient
from app.ingestion.registry import DATASETS
from app.intelligence import building_damage as engine
from app.services.flood_extent import STATUS_OK as EXTENT_OK
from app.services.flood_extent import clean_polygons

logger = logging.getLogger(__name__)

STATUS_OK = "ok"
STATUS_PARTIAL = "partial"  # classified, but the footprint cap was reached
STATUS_NO_EXTENT = "no_flood_extent"
STATUS_INSUFFICIENT_SAR = "insufficient_sar"
STATUS_NO_FOOTPRINTS = "footprints_unavailable"
STATUS_NO_BUILDINGS = "no_buildings"
STATUS_FAILED = "failed"

POPULATION_UNAVAILABLE = "Population estimate unavailable"
_POPULATION_STATUS = "unavailable: no population source ingested"

INSERT_CHUNK = 500


class AssessmentError(RuntimeError):
    """A run that cannot proceed; carries the status to record."""

    def __init__(self, status: str, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class DamageWindows:
    pre_start: date
    pre_end: date
    post_start: date
    post_end: date


def plan_windows(
    extent: Any, params: engine.BuildingDamageParameters, today: date
) -> DamageWindows:
    """Pre = the 9.3 extent's reference window; post = after the event window.

    Raises AssessmentError when the post-flood window has not begun.
    """
    event_end = extent.observation_date
    pre_start = extent.pre_window_start or (event_end - timedelta(days=params.pre_window_days + 12))
    pre_end = extent.pre_window_end or (pre_start + timedelta(days=params.pre_window_days - 1))
    post_start = event_end + timedelta(days=1)
    post_end = min(event_end + timedelta(days=params.post_window_days), today)
    if post_start > today:
        raise AssessmentError(
            STATUS_INSUFFICIENT_SAR,
            f"the post-flood window starts {post_start.isoformat()}, which has not happened yet",
        )
    return DamageWindows(pre_start, pre_end, post_start, post_end)


def _centroid(geometry: dict) -> tuple[float, float]:
    ring = geometry["coordinates"][0] if geometry["type"] == "Polygon" else geometry["coordinates"][0][0]
    pts = ring[:-1] or ring
    return (
        round(sum(p[1] for p in pts) / len(pts), 7),
        round(sum(p[0] for p in pts) / len(pts), 7),
    )


def building_id(source: str, lat: float, lon: float) -> str:
    """Stable id from source and centroid (MS footprints carry no id)."""
    return "b-" + hashlib.sha1(f"{source}|{lat:.6f}|{lon:.6f}".encode()).hexdigest()[:20]


def _db(mean_linear: Any) -> Optional[float]:
    if not isinstance(mean_linear, (int, float)) or not math.isfinite(mean_linear) or mean_linear <= 0:
        return None
    return round(10.0 * math.log10(mean_linear), 3)


@dataclass
class Extraction:
    pre_scenes: int
    post_scenes: int
    buildings_in_area: int
    features: list[dict] = field(default_factory=list)
    #: Unflooded buildings just outside the flood area, measured the same way.
    controls: list[dict] = field(default_factory=list)


def _extract(
    settings: IngestionSettings,
    footprints_asset: str,
    area_geojson: dict,
    windows: DamageWindows,
    params: engine.BuildingDamageParameters,
) -> Extraction:
    """Blocking Earth Engine work. Called via a worker thread."""
    client = EarthEngineClient(settings)
    client.initialise()
    ee = client.ee

    try:
        client.with_retry(lambda: ee.data.getAsset(footprints_asset), description="check footprint asset")
    except Exception as exc:  # noqa: BLE001 - reported as a status
        raise AssessmentError(
            STATUS_NO_FOOTPRINTS,
            f"building footprint asset '{footprints_asset}' is not readable in Earth Engine "
            f"({type(exc).__name__}). Set BUILDING_FOOTPRINTS_ASSET to an existing asset; "
            "`python -m app.ingestion.cli building-sources` lists candidates.",
        ) from None

    area = ee.FeatureCollection(area_geojson).geometry().buffer(params.analysis_buffer_m)
    one_day = timedelta(days=1)

    def scenes(start: date, end_inclusive: date):
        return (
            ee.ImageCollection(DATASETS["sentinel1"].asset_id)
            .filterDate(start.isoformat(), (end_inclusive + one_day).isoformat())
            .filterBounds(area)
            .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
            .filter(ee.Filter.eq("instrumentMode", "IW"))
            .select("VV")
        )

    pre_col = scenes(windows.pre_start, windows.pre_end)
    post_col = scenes(windows.post_start, windows.post_end)
    buildings = ee.FeatureCollection(footprints_asset).filterBounds(area)

    counts = client.with_retry(
        lambda: ee.Dictionary({
            "pre": pre_col.size(), "post": post_col.size(), "buildings": buildings.size(),
        }).getInfo(),
        description="count scenes and footprints in the analysis area",
    )
    result = Extraction(int(counts.get("pre") or 0), int(counts.get("post") or 0), int(counts.get("buildings") or 0))
    if not result.pre_scenes or not result.post_scenes:
        return result
    if not result.buildings_in_area:
        return result

    pre_db = pre_col.median()
    post_db = post_col.median()
    stack = ee.Image.cat([
        ee.Image(10).pow(pre_db.divide(10)).rename("pre"),
        ee.Image(10).pow(post_db.divide(10)).rename("post"),
        post_db.lt(params.water_threshold_db).rename("water"),
    ])
    sample = buildings.limit(params.max_buildings).map(
        lambda f: ee.Feature(f.geometry(), {"area_m2": f.geometry().area(1)})
    )
    measured = stack.reduceRegions(
        collection=sample,
        reducer=ee.Reducer.mean().combine(ee.Reducer.count(), sharedInputs=True),
        scale=10,
    )
    payload = client.with_retry(
        lambda: measured.getInfo(),
        description=f"measure {min(result.buildings_in_area, params.max_buildings)} footprints",
    )
    result.features = (payload or {}).get("features", [])

    # Control buildings: a ring CONTROL_RING_INNER_M..CONTROL_RING_OUTER_M
    # outside the (buffered) flood area, same scenes. Their change is what
    # speckle and season alone produce; see engine.noise_floor_pct.
    ring = area.buffer(CONTROL_RING_OUTER_M).difference(area.buffer(CONTROL_RING_INNER_M), 10)
    controls = ee.FeatureCollection(footprints_asset).filterBounds(ring).limit(MAX_CONTROL_BUILDINGS).map(
        lambda f: ee.Feature(f.geometry(), {})
    )
    measured_controls = stack.reduceRegions(
        collection=controls,
        reducer=ee.Reducer.mean().combine(ee.Reducer.count(), sharedInputs=True),
        scale=10,
    )
    try:
        control_payload = client.with_retry(
            lambda: measured_controls.select(["pre_mean", "post_mean", "pre_count", "post_count", "water_mean"],
                                             None, False).getInfo(),
            description="measure control footprints outside the flood",
        )
        result.controls = [f.get("properties") or {} for f in (control_payload or {}).get("features", [])]
    except Exception as exc:  # noqa: BLE001 - no floor is recorded, never invented
        logger.warning("control footprints could not be measured: %s", type(exc).__name__)
    return result


#: Control ring around the flood area, metres beyond its buffered edge.
CONTROL_RING_INNER_M = 500.0
CONTROL_RING_OUTER_M = 3000.0
MAX_CONTROL_BUILDINGS = 500


def control_noise_floor(controls: list[dict], params: engine.BuildingDamageParameters) -> tuple[Optional[float], int]:
    """Noise floor from measured control buildings (dry, enough pixels), and how many counted."""
    changes = []
    for props in controls:
        pixels = min(int(props.get("pre_count") or 0), int(props.get("post_count") or 0))
        water = props.get("water_mean")
        if pixels < params.min_pixels or (isinstance(water, (int, float)) and water > 0):
            continue
        changes.append(engine.signed_change_pct(_db(props.get("pre_mean")), _db(props.get("post_mean"))))
    usable = [c for c in changes if c is not None]
    return engine.noise_floor_pct(usable), len(usable)


async def _flood_extent(
    db: AsyncSession, region_id: str, event_id: Optional[str], extent_date: Optional[date]
) -> Optional[FloodExtent]:
    query = select(FloodExtent).where(FloodExtent.region_id == region_id)
    if extent_date:
        query = query.where(FloodExtent.observation_date == extent_date)
    elif event_id:
        query = query.where(FloodExtent.event_id == event_id)
    return (
        await db.execute(query.order_by(FloodExtent.observation_date.desc()).limit(1))
    ).scalars().first()


async def run_assessment(
    db: AsyncSession,
    *,
    region_id: str,
    event_id: Optional[str] = None,
    extent_date: Optional[date] = None,
    requested_by: Optional[str] = None,
    params: Optional[engine.BuildingDamageParameters] = None,
    settings: Optional[IngestionSettings] = None,
    today: Optional[date] = None,
) -> DamageAssessment:
    """Assess one district's flood area building by building and persist it.

    Always returns (and stores) an assessment row; its `status` says what
    happened. Building rows are written only for footprints actually measured.
    """
    params = params or engine.parameters_from_settings()
    settings = settings or ingestion_settings
    today = today or datetime.now(timezone.utc).date()
    footprints = app_settings.BUILDING_FOOTPRINTS_ASSET

    region = await db.get(RegionGeometryStats, region_id)
    row = DamageAssessment(
        id=str(uuid.uuid4()),
        region_id=region_id,
        province=getattr(region, "province", None),
        district=getattr(region, "district", None),
        event_id=event_id,
        status=STATUS_FAILED,
        footprint_source=f"{app_settings.BUILDING_FOOTPRINTS_SOURCE} ({footprints})",
        population_status=_POPULATION_STATUS,
        parameters=engine.parameters_json(params),
        calculation_version=engine.BUILDING_DAMAGE_VERSION,
        requested_by=requested_by,
        started_at=datetime.now(timezone.utc),
    )
    buildings: list[dict[str, Any]] = []

    try:
        extent = await _flood_extent(db, region_id, event_id, extent_date)
        if extent is None or extent.status != EXTENT_OK or not (extent.geometry or {}).get("features"):
            raise AssessmentError(
                STATUS_NO_EXTENT,
                "no assessable Module 9.3 flood extent with new inundation for this "
                "district/event; run flood change detection first",
            )
        row.event_id = row.event_id or extent.event_id
        row.flood_extent_date = extent.observation_date

        windows = plan_windows(extent, params, today)
        row.pre_window_start, row.pre_window_end = windows.pre_start, windows.pre_end
        row.post_window_start, row.post_window_end = windows.post_start, windows.post_end

        try:
            extraction = await asyncio.to_thread(
                _extract, settings, footprints, extent.geometry, windows, params
            )
        except AssessmentError:
            raise
        except Exception as exc:  # noqa: BLE001 - recorded, never swallowed as SAFE
            logger.exception("building damage extraction failed")
            raise AssessmentError(STATUS_FAILED, f"Earth Engine extraction failed: {type(exc).__name__}: {exc}") from None

        row.pre_scene_count, row.post_scene_count = extraction.pre_scenes, extraction.post_scenes
        row.buildings_in_area = extraction.buildings_in_area
        if not extraction.pre_scenes or not extraction.post_scenes:
            raise AssessmentError(
                STATUS_INSUFFICIENT_SAR,
                f"suitable pre/post Sentinel-1 observations are not available "
                f"(pre {extraction.pre_scenes} scene(s), post {extraction.post_scenes} scene(s))",
            )
        if not extraction.buildings_in_area:
            raise AssessmentError(STATUS_NO_BUILDINGS, "no building footprints inside the flood area")

        source = app_settings.BUILDING_FOOTPRINTS_SOURCE
        noise_floor, n_controls = control_noise_floor(extraction.controls, params)
        row.parameters = {**(row.parameters or {}), "control_buildings": n_controls,
                          "noise_floor_change_pct": noise_floor,
                          "noise_quantile": engine.NOISE_QUANTILE}
        clean, invalid = clean_polygons(extraction.features)
        row.invalid_geometries = invalid
        counts = engine.DamageCounts()
        seen: set[str] = set()
        for feature in clean:
            props = feature.get("properties") or {}
            lat, lon = _centroid(feature["geometry"])
            bid = building_id(source, lat, lon)
            if bid in seen:
                continue  # identical centroid twice: keep one record
            seen.add(bid)
            pre_db, post_db = _db(props.get("pre_mean")), _db(props.get("post_mean"))
            pixels = min(int(props.get("pre_count") or 0), int(props.get("post_count") or 0))
            water = props.get("water_mean")
            verdict = engine.assess_building(
                pre_db=pre_db, post_db=post_db, pixel_count=pixels,
                post_water_fraction=water if isinstance(water, (int, float)) else None,
                params=params, noise_floor=noise_floor,
            )
            counts.add(verdict.classification, verdict.reason)
            buildings.append({
                "assessment_id": row.id, "building_id": bid, "region_id": region_id, "tehsil": None,
                "latitude": lat, "longitude": lon,
                "area_m2": round(float(props["area_m2"]), 1) if isinstance(props.get("area_m2"), (int, float)) else None,
                "geometry": feature["geometry"], "pixel_count": pixels,
                "pre_vv_db": pre_db, "post_vv_db": post_db,
                "post_water_fraction": round(water, 3) if isinstance(water, (int, float)) else None,
                "change_pct": verdict.change_pct, "classification": verdict.classification,
                "reason": verdict.reason,
            })

        row.buildings_stored = len(buildings)
        _apply_counts(row, counts)
        truncated = extraction.buildings_in_area > params.max_buildings
        row.status = STATUS_PARTIAL if truncated else STATUS_OK
        notes = []
        if truncated:
            notes.append(f"assessed {len(buildings)} of {extraction.buildings_in_area} footprints in the "
                         f"flood area (cap {params.max_buildings})")
        if noise_floor is None:
            notes.append(f"only {n_controls} usable unflooded control buildings (need "
                         f"{engine.MIN_CONTROL_BUILDINGS}); no speckle noise floor was applied, so "
                         "PARTIAL/DESTROYED verdicts are less certain")
        row.status_detail = "; ".join(notes) or None
    except AssessmentError as exc:
        row.status, row.status_detail = exc.status, exc.detail

    row.finished_at = datetime.now(timezone.utc)
    db.add(row)
    await db.flush()
    for start in range(0, len(buildings), INSERT_CHUNK):
        db.add_all(BuildingDamage(**b) for b in buildings[start : start + INSERT_CHUNK])
    db.add(AuditLog(
        actor=requested_by or "system", actor_role=None, action="damage.building_assessment",
        entity_type="damage_assessment", entity_id=row.id,
        outcome="success" if row.status in (STATUS_OK, STATUS_PARTIAL) else "failure",
        detail={"region_id": region_id, "status": row.status, "detail": row.status_detail,
                "buildings": row.buildings_stored, "event_id": row.event_id},
    ))
    await db.commit()
    return row


def _apply_counts(row: DamageAssessment, counts: engine.DamageCounts) -> None:
    row.destroyed, row.partial, row.safe = counts.destroyed, counts.partial, counts.safe
    row.insufficient = counts.insufficient
    row.damage_density_pct = counts.damage_density
    row.damage_index = counts.damage_index
    row.destroyed_share_pct = counts.destroyed_share
    row.partial_share_pct = counts.partial_share


def counts_of(row: DamageAssessment) -> engine.DamageCounts:
    return engine.DamageCounts(row.destroyed or 0, row.partial or 0, row.safe or 0, row.insufficient or 0)


async def latest_assessments(
    db: AsyncSession, *, region_ids: Optional[list[str]] = None, event_id: Optional[str] = None,
    statuses: Optional[tuple[str, ...]] = (STATUS_OK, STATUS_PARTIAL),
) -> list[DamageAssessment]:
    """Each district's most recent assessment (optionally for one event)."""
    query = select(DamageAssessment)
    if region_ids is not None:
        query = query.where(DamageAssessment.region_id.in_(region_ids))
    if event_id:
        query = query.where(DamageAssessment.event_id == event_id)
    if statuses:
        query = query.where(DamageAssessment.status.in_(statuses))
    query = query.distinct(DamageAssessment.region_id).order_by(
        DamageAssessment.region_id, DamageAssessment.started_at.desc()
    )
    return list((await db.execute(query)).scalars().all())


def sources_report(settings: Optional[IngestionSettings] = None) -> dict[str, Any]:
    """List footprint assets for Pakistan that actually exist in Earth Engine."""
    client = EarthEngineClient(settings or ingestion_settings)
    client.initialise()
    ee = client.ee
    found: dict[str, Any] = {"configured": app_settings.BUILDING_FOOTPRINTS_ASSET, "candidates": []}
    for folder in ("projects/sat-io/open-datasets/MSBuildings", "projects/sat-io/open-datasets/VIDA_COMBINED"):
        try:
            assets = ee.data.listAssets({"parent": folder}).get("assets", [])
        except Exception as exc:  # noqa: BLE001
            found["candidates"].append({"folder": folder, "error": type(exc).__name__})
            continue
        for a in assets:
            name = a.get("name") or a.get("id") or ""
            if "pakistan" in name.lower() or name.rstrip("/").endswith("/PAK"):
                found["candidates"].append({"asset": name.replace("projects/earthengine-legacy/assets/", ""), "type": a.get("type")})
    try:
        ee.data.getAsset(found["configured"])
        found["configured_readable"] = True
    except Exception:  # noqa: BLE001
        found["configured_readable"] = False
    return found
