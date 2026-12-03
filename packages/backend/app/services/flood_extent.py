# packages/backend/app/services/flood_extent.py
"""Module 9.3 — Sentinel-1 flood extent by pre-flood vs during-flood change.

The observation pipeline deliberately never moves imagery: it thresholds SAR
backscatter inside Earth Engine and reduces the per-pixel mask to one number
per district. That is why the flood *severity* path is cheap enough to run
nightly over 119 districts. This module answers the other question — *where*
is the new water — and keeps that principle: the raster never leaves Earth
Engine. Compositing, change detection, `reduceToVectors` and `simplify` all
run server-side; what crosses the wire is a small FeatureCollection.

Workflow (fx2)
--------------
    Sentinel-1 IW GRD, VV
      → speckle-filtered composites for two windows:
          pre-flood reference  = MEDIAN of the window before the event
          during-flood         = MINIMUM of the event window
      → water = VV < threshold (−15 dB) on flat ground (SRTM slope)
      → new inundation = water during AND NOT water in the reference
      → polygons + areas per district
      → SRTM low-lying ground as supporting context

**One definition of water.** The cut and the slope limit come from the
registry's sentinel1 water_mask spec — the same spec the ingestion severity
path uses — so "-15" lives in exactly one place.

**Why median for the reference and minimum for the event.** The reference
must describe the normal state, so one unusually wet pass should not move it:
the median. The event window must catch any pass that saw water: the minimum
(a mean over one flooded pass and three dry ones would average the flood
away). Both are speckle-filtered first, which matters most for the minimum.

**Permanent water is not flood.** The stored geometry is the NEW inundation
only. Rivers, reservoirs and standing wetland appear in the reference too and
are reported separately as `permanent_water_area_km2`.

**A missing reference is not "everything is new".** If either window has no
scenes over a district, that district is stored with a status and no geometry,
never with the event-window water presented as flooding.

**SRTM low-lying ground is context, never evidence.** Ground within
LOW_LYING_RELATIVE_M of the lowest point within LOW_LYING_RADIUS_M is a
floodplain proxy. Its area, and how much of the new inundation lies on it,
help judge a detection; elevation alone never produces one.

**Spatial unit.** The ROI is FAO GAUL level 2, which for Pakistan is the
district. The project has no tehsil boundaries, so extents are keyed by
district and reach Pakistan → Province → District through the region
hierarchy. Labelling them tehsils would misstate the unit.
"""
from __future__ import annotations

import asyncio
import logging
import math
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.events import FloodExtent
from app.ingestion.config import IngestionSettings, ingestion_settings
from app.ingestion.extractor import Extractor
from app.ingestion.gee_client import EarthEngineClient
from app.ingestion.registry import DATASETS, FUTURE_DATASETS, DerivedSpec
from app.intelligence import flood as flood_engine

logger = logging.getLogger(__name__)

# fx3 (over fx2): permanent water also includes JRC Global Surface Water, new
# inundation must show a real backscatter DROP, and specks below the minimum
# mapping unit are removed.
# fx4 (over fx3): same-season recurrence. New water that Sentinel-1 also saw
# in the same calendar window in most earlier years is reported as SEASONAL
# (on cropland: most likely paddy or irrigation), apart from water that is
# unusual for the season. Detection and the hazard score are unchanged: a
# district whose river floods every monsoon is still flooded, so seasonal
# water is labelled, never subtracted. Older rows stay readable; the version
# says which rule produced each one.
EXTENT_VERSION = "fx4"

# ---------------------------------------------------------------------------
# Parameters — documented here, not scattered through the code.
# ---------------------------------------------------------------------------

#: Vectorisation scale in metres. Coarser than the 10 m source on purpose: at
#: 10 m a flooded district vectorises into tens of thousands of specks.
VECTOR_SCALE_M = 100.0

#: Vertex tolerance applied after vectorising, stored on each row.
SIMPLIFY_METRES = 200.0

#: Hard ceiling on polygons returned per district (largest kept).
MAX_POLYGONS = 400

#: Length of the pre-flood reference window, in days. 30 days of Sentinel-1
#: is several passes, enough for a stable median.
PRE_FLOOD_WINDOW_DAYS = 30

#: Speckle filter radius applied to each composite before thresholding
#: (focal median). SAR speckle otherwise turns the event minimum into salt.
SPECKLE_RADIUS_M = 50.0

#: SRTM low-lying ground: within this many metres of the lowest ground inside
#: LOW_LYING_RADIUS_M. A floodplain proxy for context, not a flood test.
LOW_LYING_RELATIVE_M = 5.0
LOW_LYING_RADIUS_M = 2000.0

#: Below this, new inundation is treated as speckle-level noise at
#: VECTOR_SCALE_M (1 km² is 100 cells) for progression phases.
MIN_INUNDATION_KM2 = 1.0

#: JRC Global Surface Water (1984-2021) occurrence, in percent of valid
#: observations, at or above which a pixel is PERMANENT water. A 30-day
#: Sentinel-1 reference alone misses rivers that happened to be low that month
#: and so redraws the riverbed as "new" flood; JRC fixes that from 38 years of
#: Landsat. 80 % is the conventional "permanent" cut for this layer.
JRC_PERMANENT_OCCURRENCE_PCT = 80

#: New inundation must be darker than the pre-flood reference by at least
#: this much (dB), as well as below the water cut. A pixel hovering at -14.8 dB
#: before and -15.2 dB after crosses the threshold on speckle alone; a real
#: land-to-water transition drops several dB. 3 dB is the usual SAR
#: change-detection margin (a halving of backscattered power).
MIN_BACKSCATTER_DROP_DB = 3.0

#: Minimum mapping unit: connected clusters smaller than this many pixels at
#: VECTOR_SCALE_M (4 px = 4 ha at 100 m) are dropped as residual speckle.
MIN_CLUSTER_PIXELS = 4

#: Rainfall screening, used when the flood engine has flagged nothing (it
#: needs a multi-year Sentinel-1 baseline that does not exist yet). Rain does
#: not detect anything: it only chooses which districts get the SAR change
#: test, and the SAR result alone decides whether there is flood.
#: ESA WorldCover 10 m land cover; class 40 is cropland. Used for context
#: only: in Punjab's rice belt, paddy transplanting (June-July) floods fields
#: and Sentinel-1 cannot tell that from a flood. How much new water lies on
#: cropland is reported beside every extent; it is never subtracted.
WORLDCOVER_ASSET = "ESA/WorldCover/v200"
WORLDCOVER_CROPLAND = 40

#: fx4 same-season recurrence: the during window shifted back 1..N years.
#: Sentinel-1 IW coverage of Pakistan is continuous from 2015 (S1A); 2014
#: had too few passes to judge a season.
RECURRENCE_YEARS = 5
RECURRENCE_EARLIEST = date(2015, 1, 1)
#: Share of those same-season passes in which the pixel was water, at or
#: above which this event's new water is "seasonal" rather than unusual.
RECURRENCE_MIN_SHARE = 0.6
#: Passes needed before recurrence is judged at all; with fewer the pixel's
#: recurrence is "unknown" and is reported as such.
RECURRENCE_MIN_PASSES = 4

RAIN_SCREEN_WINDOW_DAYS = 10
#: How far back the wettest spell is searched. CHIRPS arrives weeks late, and
#: flood water can stand for weeks after the rain that caused it.
RAIN_SCREEN_LOOKBACK_DAYS = 30
RAIN_SCREEN_MIN_MM = 75.0
RAIN_SCREEN_MAX_DISTRICTS = 15

STATUS_OK = "ok"
STATUS_NO_PRE = "no_pre_reference"
STATUS_NO_DURING = "no_during_scenes"

#: Severities worth vectorising when the run is driven by the flood engine.
DEFAULT_SEVERITIES = (
    flood_engine.MINOR,
    flood_engine.MODERATE,
    flood_engine.MAJOR,
    flood_engine.SEVERE,
)


def recurrence_windows(
    windows: "ChangeWindows",
    years: int = RECURRENCE_YEARS,
    earliest: date = RECURRENCE_EARLIEST,
) -> list[tuple[date, date]]:
    """The during window in each of the previous `years` years (inclusive ends).

    29 February maps to 28 February. Years starting before `earliest` (no
    usable Sentinel-1 record) are left out rather than treated as dry.
    """
    def back(d: date, k: int) -> date:
        try:
            return d.replace(year=d.year - k)
        except ValueError:  # 29 Feb in a non-leap year
            return d.replace(year=d.year - k, day=28)

    out = []
    for k in range(1, max(0, years) + 1):
        start, end = back(windows.during_start, k), back(windows.during_end, k)
        if start >= earliest:
            out.append((start, end))
    return out


class ExtentUnavailable(RuntimeError):
    """Earth Engine could not supply a flood extent."""


# ---------------------------------------------------------------------------
# Pure helpers (unit-tested without Earth Engine)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ChangeWindows:
    """The two composites' date ranges. All ends are INCLUSIVE."""

    during_start: date
    during_end: date
    pre_start: date
    pre_end: date

    def to_json(self) -> dict[str, str]:
        return {
            "pre_flood": f"{self.pre_start.isoformat()}..{self.pre_end.isoformat()}",
            "during_flood": f"{self.during_start.isoformat()}..{self.during_end.isoformat()}",
        }


def plan_windows(
    during_end: date,
    during_days: int,
    pre_days: int = PRE_FLOOD_WINDOW_DAYS,
    onset: Optional[date] = None,
) -> ChangeWindows:
    """Pre-flood reference immediately before the event window.

    `onset` is the flood event's first detection, when one exists: the
    reference then ends before the onset, so water that arrived before the
    event window opened is not mistaken for the normal state.
    """
    if during_days < 1 or pre_days < 1:
        raise ValueError("window lengths must be at least one day")
    during_start = during_end - timedelta(days=during_days)
    anchor = during_start if onset is None else min(during_start, onset)
    pre_end = anchor - timedelta(days=1)
    return ChangeWindows(
        during_start=during_start,
        during_end=during_end,
        pre_start=pre_end - timedelta(days=pre_days - 1),
        pre_end=pre_end,
    )


_POLYGONAL = {"Polygon", "MultiPolygon"}


def _valid_ring(ring: Any) -> bool:
    if not isinstance(ring, list) or len(ring) < 4:
        return False
    for point in ring:
        if (
            not isinstance(point, (list, tuple))
            or len(point) < 2
            or not all(isinstance(c, (int, float)) and math.isfinite(c) for c in point[:2])
        ):
            return False
    return list(ring[0][:2]) == list(ring[-1][:2])


def clean_polygons(features: Iterable[Any]) -> tuple[list[dict], int]:
    """Keep only well-formed Polygon/MultiPolygon features.

    `simplify` can collapse a sliver into a degenerate ring, and a single bad
    feature makes Leaflet drop the whole layer. Returns (clean, dropped).
    """
    clean: list[dict] = []
    dropped = 0
    for feature in features or []:
        geometry = (feature or {}).get("geometry") if isinstance(feature, dict) else None
        kind = (geometry or {}).get("type")
        coords = (geometry or {}).get("coordinates")
        ok = False
        if kind == "Polygon" and isinstance(coords, list) and coords:
            ok = all(_valid_ring(r) for r in coords)
        elif kind == "MultiPolygon" and isinstance(coords, list) and coords:
            ok = all(isinstance(p, list) and p and all(_valid_ring(r) for r in p) for p in coords)
        if ok and kind in _POLYGONAL:
            clean.append(feature)
        else:
            dropped += 1
    return clean, dropped


def progression_phases(points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Label a district's extents over time: initial → expanding → peak → receding.

    `points` are dicts with observation_date, status, inundation_area_km2,
    oldest first. Observations that could not be assessed are 'unavailable';
    below MIN_INUNDATION_KM2 is 'no_inundation' before the flood and 'receded'
    after it. Nothing is interpolated between observations.
    """
    def area(p: dict) -> Optional[float]:
        return p.get("inundation_area_km2") if p.get("status") == STATUS_OK else None

    flooded = [p for p in points if (area(p) or 0) >= MIN_INUNDATION_KM2]
    peak = max(flooded, key=lambda p: area(p) or 0) if flooded else None
    first = flooded[0] if flooded else None
    peak_date = peak["observation_date"] if peak else None

    labelled = []
    for p in points:
        a = area(p)
        if a is None:
            phase = "unavailable"
        elif a < MIN_INUNDATION_KM2:
            phase = "receded" if peak_date and p["observation_date"] > peak_date else "no_inundation"
        elif p is peak:
            phase = "peak"
        elif p is first:
            phase = "initial"
        elif peak_date and p["observation_date"] < peak_date:
            phase = "expanding"
        else:
            phase = "receding"
        labelled.append({**p, "phase": phase})
    return labelled


def water_spec() -> DerivedSpec:
    """The registry's water-mask definition — the single source of the cut."""
    for spec in DATASETS["sentinel1"].derived:
        if spec.expression == "water_mask":
            return spec
    raise ExtentUnavailable(
        "sentinel1 has no water_mask derived spec; flood extent needs the same "
        "mask definition the severity path uses"
    )


# ---------------------------------------------------------------------------
# Earth Engine
# ---------------------------------------------------------------------------


@dataclass
class RegionExtent:
    region_id: str
    observation_date: date
    status: str
    geometry: Optional[dict] = None
    water_area_km2: Optional[float] = None
    permanent_water_area_km2: Optional[float] = None
    inundation_area_km2: Optional[float] = None
    low_lying_area_km2: Optional[float] = None
    inundation_low_lying_km2: Optional[float] = None
    inundation_cropland_km2: Optional[float] = None
    #: fx4: new water that recurs in the same season (and the part of it on
    #: cropland), and new water whose recurrence could not be judged.
    inundation_seasonal_km2: Optional[float] = None
    inundation_seasonal_cropland_km2: Optional[float] = None
    inundation_recurrence_unknown_km2: Optional[float] = None
    recurrence_years: int = 0
    polygon_count: int = 0
    pre_scene_count: int = 0
    during_scene_count: int = 0
    truncated: bool = False
    dropped_invalid: int = 0

    def to_json(self) -> dict[str, Any]:
        return {
            "region_id": self.region_id,
            "observation_date": self.observation_date.isoformat(),
            "status": self.status,
            "geometry": self.geometry,
            "water_area_km2": self.water_area_km2,
            "permanent_water_area_km2": self.permanent_water_area_km2,
            "inundation_area_km2": self.inundation_area_km2,
            "low_lying_area_km2": self.low_lying_area_km2,
            "inundation_low_lying_km2": self.inundation_low_lying_km2,
            "inundation_cropland_km2": self.inundation_cropland_km2,
            "inundation_seasonal_km2": self.inundation_seasonal_km2,
            "inundation_seasonal_cropland_km2": self.inundation_seasonal_cropland_km2,
            "inundation_recurrence_unknown_km2": self.inundation_recurrence_unknown_km2,
            "recurrence_years": self.recurrence_years,
            "polygon_count": self.polygon_count,
            "pre_scene_count": self.pre_scene_count,
            "during_scene_count": self.during_scene_count,
            "truncated": self.truncated,
        }


@dataclass
class ExtentResult:
    regions_requested: int
    regions_vectorised: int
    windows: Optional[ChangeWindows] = None
    regions_empty: list[str] = field(default_factory=list)
    regions_unassessable: dict[str, str] = field(default_factory=dict)
    failures: dict[str, str] = field(default_factory=dict)
    invalid_polygons_dropped: int = 0

    def to_json(self) -> dict[str, Any]:
        return {
            "regions_requested": self.regions_requested,
            "regions_vectorised": self.regions_vectorised,
            "regions_empty": self.regions_empty,
            "regions_unassessable": self.regions_unassessable,
            "failures": self.failures,
            "invalid_polygons_dropped": self.invalid_polygons_dropped,
            "windows": self.windows.to_json() if self.windows else None,
            "vector_scale_m": VECTOR_SCALE_M,
            "simplify_metres": SIMPLIFY_METRES,
            "calculation_version": EXTENT_VERSION,
        }


def _round(value: Any) -> Optional[float]:
    return round(float(value), 3) if value is not None else None


def _gee_ids(region_ids: list[str]) -> list[Any]:
    # GAUL ids are integers in the asset; the database stores strings.
    return [int(r) if str(r).isdigit() else r for r in region_ids]


def _vectorise(
    settings: IngestionSettings,
    region_ids: list[str],
    windows: ChangeWindows,
) -> dict[str, RegionExtent]:
    """Blocking Earth Engine change detection. Called via a worker thread."""
    client = EarthEngineClient(settings)
    client.initialise()
    ee = client.ee
    s = settings
    spec = water_spec()
    one_day = timedelta(days=1)

    regions = ee.FeatureCollection(s.GEE_ROI_ASSET_ID).filter(
        ee.Filter.inList(s.GEE_ROI_ID_PROPERTY, _gee_ids(region_ids))
    )

    def scenes(start: date, end_inclusive: date):
        return (
            ee.ImageCollection(DATASETS["sentinel1"].asset_id)
            .filterDate(start.isoformat(), (end_inclusive + one_day).isoformat())
            .filterBounds(regions)
            .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
            .filter(ee.Filter.eq("instrumentMode", "IW"))
            .select("VV")
        )

    pre_scenes = scenes(windows.pre_start, windows.pre_end)
    during_scenes = scenes(windows.during_start, windows.during_end)

    # Phase 1: scene counts per district. Cheap, and it decides who can be
    # assessed at all, before any composite of an empty collection is built.
    counts = client.with_retry(
        lambda: regions.map(
            lambda f: ee.Feature(None, {
                "region_id": ee.Algorithms.String(f.get(s.GEE_ROI_ID_PROPERTY)),
                "pre": pre_scenes.filterBounds(f.geometry()).size(),
                "during": during_scenes.filterBounds(f.geometry()).size(),
            })
        ).getInfo(),
        description=f"count Sentinel-1 scenes for {len(region_ids)} region(s)",
    )
    extents: dict[str, RegionExtent] = {}
    assessable: list[str] = []
    for feature in (counts or {}).get("features", []):
        props = feature.get("properties") or {}
        region_id = str(props.get("region_id"))
        pre_n, during_n = int(props.get("pre") or 0), int(props.get("during") or 0)
        status = STATUS_OK if pre_n and during_n else (STATUS_NO_DURING if not during_n else STATUS_NO_PRE)
        extents[region_id] = RegionExtent(
            region_id=region_id,
            observation_date=windows.during_end,
            status=status,
            pre_scene_count=pre_n,
            during_scene_count=during_n,
        )
        if status == STATUS_OK:
            assessable.append(region_id)

    if not assessable:
        return extents

    # Phase 2: change detection for districts with both windows covered.
    def despeckle(image):
        return image.focal_median(SPECKLE_RADIUS_M, "circle", "meters")

    reference = despeckle(pre_scenes.median())
    event = despeckle(during_scenes.min())

    srtm = ee.Image(Extractor.SRTM_ASSET)
    flat = (
        ee.Terrain.slope(srtm).lt(spec.max_slope_degrees)
        if spec.max_slope_degrees is not None
        else ee.Image(1)
    )
    pre_water = reference.lt(spec.threshold).And(flat)
    during_water = event.lt(spec.threshold).And(flat)
    # Permanent water: wet in this reference OR wet in most of JRC's 38-year
    # record. `occurrence` is masked where water was never seen, so unmask(0).
    jrc_permanent = (
        ee.Image(FUTURE_DATASETS["global_surface_water"].asset_id)
        .select("occurrence")
        .unmask(0)
        .gte(JRC_PERMANENT_OCCURRENCE_PCT)
    )
    permanent = pre_water.Or(jrc_permanent)
    # S1_GRD in Earth Engine is already in dB, so a difference is a dB change.
    darkened = event.subtract(reference).lte(-MIN_BACKSCATTER_DROP_DB)
    candidate = during_water.And(permanent.Not()).And(darkened)
    # Minimum mapping unit: drop isolated specks the speckle filter left.
    inundation = candidate.And(
        candidate.selfMask().connectedPixelCount(MIN_CLUSTER_PIXELS * 4, True)
        .gte(MIN_CLUSTER_PIXELS)
        .unmask(0)
    )
    low_lying = srtm.subtract(
        srtm.focal_min(LOW_LYING_RADIUS_M, "circle", "meters")
    ).lte(LOW_LYING_RELATIVE_M)

    cropland = (
        ee.ImageCollection(WORLDCOVER_ASSET).first().select("Map").eq(WORLDCOVER_CROPLAND)
    )

    # fx4: same-season recurrence. Every Sentinel-1 pass in this calendar
    # window in earlier years, each speckle-filtered and thresholded like the
    # event; `share` is the fraction of those passes that saw water.
    past_windows = recurrence_windows(windows)
    if past_windows:
        past = scenes(*past_windows[0])
        for start, end in past_windows[1:]:
            past = past.merge(scenes(start, end))
        wet = past.map(lambda im: despeckle(im).lt(spec.threshold).rename("wet"))
        has_past = past.size().gt(0)
        passes = ee.Image(ee.Algorithms.If(has_past, wet.count(), ee.Image(0))).unmask(0)
        share = ee.Image(ee.Algorithms.If(has_past, wet.mean(), ee.Image(0))).unmask(0)
        judged = passes.gte(RECURRENCE_MIN_PASSES)
        seasonal = share.gte(RECURRENCE_MIN_SHARE).And(judged)
    else:
        share = ee.Image(0)
        judged = ee.Image(0)
        seasonal = ee.Image(0)
    km2 = ee.Image.pixelArea().divide(1e6)
    areas = ee.Image.cat([
        km2.updateMask(during_water).rename("water"),
        km2.updateMask(permanent).rename("permanent"),
        km2.updateMask(inundation).rename("inundation"),
        km2.updateMask(low_lying).rename("low_lying"),
        km2.updateMask(inundation.And(low_lying)).rename("inundation_low"),
        km2.updateMask(inundation.And(cropland)).rename("inundation_crop"),
        km2.updateMask(inundation.And(seasonal)).rename("inundation_seasonal"),
        km2.updateMask(inundation.And(seasonal).And(cropland)).rename("inundation_seasonal_crop"),
        km2.updateMask(inundation.And(judged.Not())).rename("inundation_recurrence_unknown"),
    ])
    share_band = share.rename("share")
    inundation_mask = inundation.selfMask()
    targets = regions.filter(ee.Filter.inList(s.GEE_ROI_ID_PROPERTY, _gee_ids(assessable)))

    def per_region(feature):
        geom = feature.geometry()
        sums = areas.reduceRegion(
            reducer=ee.Reducer.sum(), geometry=geom, scale=VECTOR_SCALE_M,
            maxPixels=1e10, bestEffort=True,
        )
        vectors = inundation_mask.reduceToVectors(
            geometry=geom, scale=VECTOR_SCALE_M, geometryType="polygon",
            eightConnected=True, maxPixels=1e9, bestEffort=True,
        ).map(
            lambda f: ee.Feature(f.geometry().simplify(maxError=SIMPLIFY_METRES)).set(
                {"area_km2": f.geometry().area(maxError=SIMPLIFY_METRES).divide(1e6)}
            )
        )
        # fx4: each polygon carries the mean same-season water share of its
        # pixels, so the map can tell recurring (paddy-like) water from new.
        vectors = vectors.limit(MAX_POLYGONS, "area_km2", False).map(
            lambda f: f.set("seasonal_share", share_band.reduceRegion(
                reducer=ee.Reducer.mean(), geometry=f.geometry(), scale=VECTOR_SCALE_M,
                maxPixels=1e8, bestEffort=True,
            ).get("share"))
        )
        return ee.Feature(None, {
            "region_id": ee.Algorithms.String(feature.get(s.GEE_ROI_ID_PROPERTY)),
            "areas": sums,
            # An ee.List, not the FeatureCollection itself: a collection held as
            # a feature PROPERTY serialises through getInfo() as an empty
            # {type, columns} stub, which silently dropped every polygon.
            "water": vectors.toList(MAX_POLYGONS),
            "polygon_count": inundation_mask.reduceToVectors(
                geometry=geom, scale=VECTOR_SCALE_M, geometryType="polygon",
                eightConnected=True, maxPixels=1e9, bestEffort=True,
            ).size(),
        })

    payload = client.with_retry(
        lambda: targets.map(per_region).getInfo(),
        description=(
            f"flood change detection for {len(assessable)} region(s) "
            f"{windows.to_json()}"
        ),
    )

    for feature in (payload or {}).get("features", []):
        props = feature.get("properties") or {}
        region_id = str(props.get("region_id"))
        extent = extents.get(region_id)
        if extent is None:
            continue
        sums = props.get("areas") or {}
        water_fc = props.get("water") or {}
        if isinstance(water_fc, list):
            raw = water_fc
        elif isinstance(water_fc, dict):
            raw = water_fc.get("features", [])
        else:
            raw = []
        if count_polygons := int(props.get("polygon_count") or 0):
            if not raw:
                # Polygons were counted but none came back: report it instead of
                # storing an "assessed, nothing found" row that hides a fault.
                logger.warning("flood extent %s: %d polygon(s) counted, none returned",
                               region_id, count_polygons)
        polygons, dropped = clean_polygons(raw)
        count = int(props.get("polygon_count") or len(raw))
        extent.geometry = {"type": "FeatureCollection", "features": polygons} if polygons else None
        extent.polygon_count = count
        extent.truncated = count > MAX_POLYGONS
        extent.dropped_invalid = dropped
        extent.water_area_km2 = _round(sums.get("water"))
        extent.permanent_water_area_km2 = _round(sums.get("permanent"))
        extent.inundation_area_km2 = _round(sums.get("inundation"))
        extent.low_lying_area_km2 = _round(sums.get("low_lying"))
        extent.inundation_low_lying_km2 = _round(sums.get("inundation_low"))
        extent.inundation_cropland_km2 = _round(sums.get("inundation_crop"))
        extent.recurrence_years = len(past_windows)
        if past_windows:
            extent.inundation_seasonal_km2 = _round(sums.get("inundation_seasonal"))
            extent.inundation_seasonal_cropland_km2 = _round(sums.get("inundation_seasonal_crop"))
            extent.inundation_recurrence_unknown_km2 = _round(sums.get("inundation_recurrence_unknown"))
        if extent.geometry is not None:
            # GeoJSON foreign member: carried with the polygons it describes,
            # ignored by map libraries, and needs no new column.
            extent.geometry["summary"] = {
                "inundation_cropland_km2": extent.inundation_cropland_km2,
                "inundation_seasonal_km2": extent.inundation_seasonal_km2,
                "inundation_seasonal_cropland_km2": extent.inundation_seasonal_cropland_km2,
                "inundation_recurrence_unknown_km2": extent.inundation_recurrence_unknown_km2,
                "cropland_source": f"{WORLDCOVER_ASSET} class {WORLDCOVER_CROPLAND}",
                "method": {
                    "jrc_permanent_occurrence_pct": JRC_PERMANENT_OCCURRENCE_PCT,
                    "min_backscatter_drop_db": MIN_BACKSCATTER_DROP_DB,
                    "min_cluster_pixels": MIN_CLUSTER_PIXELS,
                    "recurrence_windows": [[a.isoformat(), b.isoformat()] for a, b in past_windows],
                    "recurrence_min_share": RECURRENCE_MIN_SHARE,
                    "recurrence_min_passes": RECURRENCE_MIN_PASSES,
                },
            }
    return extents


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------


async def vectorise_and_store(
    db: AsyncSession,
    *,
    regions: Iterable[tuple[str, Optional[str], Optional[float]]],
    window_start: date,
    window_end: date,
    settings: Optional[IngestionSettings] = None,
    pre_window_days: int = PRE_FLOOD_WINDOW_DAYS,
    onset: Optional[date] = None,
    event_ids: Optional[dict[str, str]] = None,
) -> ExtentResult:
    """Detect new inundation for the given districts and upsert the result.

    `regions` is (region_id, severity, new_water_area_km2). Severity and the
    baseline-differenced area come from the flood engine when the run was
    driven by it, and are None for an operator-chosen district the engine
    could not assess; the pixel-level change stands on its own either way.
    """
    settings = settings or ingestion_settings
    targets = list(regions)
    windows = plan_windows(
        window_end, (window_end - window_start).days or 1, pre_window_days, onset
    )
    result = ExtentResult(regions_requested=len(targets), regions_vectorised=0, windows=windows)
    if not targets:
        return result

    region_ids = [r[0] for r in targets]
    try:
        extents = await asyncio.to_thread(_vectorise, settings, region_ids, windows)
    except Exception as exc:  # noqa: BLE001 - reported, never silently dropped
        logger.exception("flood extent change detection failed")
        raise ExtentUnavailable(str(exc)) from exc

    spec = water_spec()
    now = datetime.now(timezone.utc)
    rows: list[dict[str, Any]] = []
    for region_id, severity, new_area in targets:
        extent = extents.get(region_id) or RegionExtent(
            region_id=region_id, observation_date=window_end, status=STATUS_NO_DURING
        )
        result.invalid_polygons_dropped += extent.dropped_invalid
        if extent.status != STATUS_OK:
            result.regions_unassessable[region_id] = extent.status
        elif extent.geometry is None:
            # Checked and found no new water: recorded, so "checked, nothing"
            # stays distinguishable from "not run".
            result.regions_empty.append(region_id)
        else:
            result.regions_vectorised += 1
        rows.append(
            {
                "region_id": region_id,
                "observation_date": window_end,
                "geometry": extent.geometry,
                "water_area_km2": extent.water_area_km2,
                "new_water_area_km2": new_area,
                "polygon_count": extent.polygon_count,
                "severity": severity,
                "simplify_metres": SIMPLIFY_METRES,
                "threshold_db": spec.threshold,
                "max_slope_degrees": spec.max_slope_degrees,
                "source": DATASETS["sentinel1"].asset_id,
                "calculation_version": EXTENT_VERSION,
                "computed_at": now,
                "status": extent.status,
                "window_start": windows.during_start,
                "pre_window_start": windows.pre_start,
                "pre_window_end": windows.pre_end,
                "pre_scene_count": extent.pre_scene_count,
                "during_scene_count": extent.during_scene_count,
                "permanent_water_area_km2": extent.permanent_water_area_km2,
                "inundation_area_km2": extent.inundation_area_km2,
                "low_lying_area_km2": extent.low_lying_area_km2,
                "inundation_low_lying_km2": extent.inundation_low_lying_km2,
                "event_id": (event_ids or {}).get(region_id),
            }
        )

    statement = pg_insert(FloodExtent).values(rows)
    await db.execute(
        statement.on_conflict_do_update(
            constraint="uq_flood_extent_region_date",
            set_={
                name: statement.excluded[name]
                for name in rows[0]
                if name not in ("region_id", "observation_date")
            },
        )
    )
    await db.commit()
    return result


def select_rain_candidates(
    totals: dict[str, Optional[float]],
    *,
    min_mm: float = RAIN_SCREEN_MIN_MM,
    limit: int = RAIN_SCREEN_MAX_DISTRICTS,
) -> list[str]:
    """Districts whose recent rainfall warrants a SAR look, wettest first.

    Bounded by `limit` so one wet week cannot launch 119 Earth Engine jobs.
    Ties break on region id so the choice is reproducible.
    """
    wet = [(rid, mm) for rid, mm in totals.items() if mm is not None and mm >= min_mm]
    wet.sort(key=lambda t: (-t[1], t[0]))
    return [rid for rid, _ in wet[: max(0, limit)]]


def wettest_spells(
    daily: dict[str, dict[date, float]], *, window_days: int = RAIN_SCREEN_WINDOW_DAYS
) -> dict[str, tuple[float, date]]:
    """Per district, the largest `window_days` rainfall sum and the day it began.

    Missing days count as no observation, not as zero rain: a window is summed
    over the days that exist. Every window start present in the data is tried.
    """
    out: dict[str, tuple[float, date]] = {}
    span = timedelta(days=window_days - 1)
    for region_id, by_day in daily.items():
        days = sorted(by_day)
        best: Optional[tuple[float, date]] = None
        for start in days:
            total = sum(v for d, v in by_day.items() if start <= d <= start + span)
            if best is None or total > best[0]:
                best = (total, start)
        if best is not None:
            out[region_id] = best
    return out


async def rainfall_totals(
    db: AsyncSession,
    end: date,
    days: int = RAIN_SCREEN_WINDOW_DAYS,
    lookback_days: int = RAIN_SCREEN_LOOKBACK_DAYS,
) -> tuple[dict[str, float], Optional[date], dict[str, date]]:
    """Wettest `days`-day CHIRPS spell per district within `lookback_days` of `end`.

    CHIRPS reaches the database weeks late, so a window ending today is
    usually empty; the lookback lets the screen see the most recent rain that
    has actually arrived. Returns (spell totals, newest CHIRPS day seen, spell
    start per district). Newest is None when there is no rainfall data at all:
    "no data" is reported as such, never as "no rain".
    """
    from app.databases.timestampdb.models import SatelliteObservation as Obs

    start = end - timedelta(days=lookback_days - 1)
    rows = (
        await db.execute(
            select(Obs.region_id, Obs.observation_date, Obs.value).where(
                Obs.dataset == "chirps",
                Obs.metric == "rainfall_mm",
                Obs.value.isnot(None),
                Obs.observation_date >= start,
                Obs.observation_date <= end,
            )
        )
    ).all()
    daily: dict[str, dict[date, float]] = {}
    for region_id, day, value in rows:
        bucket = daily.setdefault(str(region_id), {})
        bucket[day] = bucket.get(day, 0.0) + float(value)
    spells = wettest_spells(daily, window_days=days)
    newest = max((r[1] for r in rows), default=None)
    return (
        {rid: total for rid, (total, _) in spells.items()},
        newest,
        {rid: onset for rid, (_, onset) in spells.items()},
    )


class NoTargets(LookupError):
    """Nothing to assess: no flood cycle yet and no districts named."""


class UnknownRegions(LookupError):
    def __init__(self, region_ids: list[str]):
        super().__init__(f"unknown region_id: {', '.join(region_ids)}")
        self.region_ids = region_ids


async def detect_for_date(
    db: AsyncSession,
    *,
    reference_date: Optional[date],
    window_days: int = 12,
    pre_window_days: int = PRE_FLOOD_WINDOW_DAYS,
    region_ids: Optional[list[str]] = None,
    settings: Optional[IngestionSettings] = None,
) -> dict[str, Any]:
    """Choose districts, link open flood events, run change detection, store.

    Shared by POST /intelligence/flood/extent and the `flood-extent` CLI, so
    the two cannot drift. Without `region_ids` it assesses the districts the
    flood engine flagged at `reference_date`; with them, the named districts,
    which is how a flood the seasonal baseline cannot yet judge is examined.
    Open flood events anchor the pre-flood reference before their onset.
    """
    from sqlalchemy import func

    from app.databases.timestampdb.events import HazardEvent, RegionGeometryStats
    from app.databases.timestampdb.intelligence import HazardScore
    from app.intelligence.events import RESOLVED

    explicit = [r.strip() for r in (region_ids or []) if r and r.strip()]
    rain_onset: Optional[date] = None
    target = reference_date
    if target is None:
        if explicit:
            target = datetime.now(timezone.utc).date()
        else:
            target = await db.scalar(
                select(func.max(HazardScore.reference_date)).where(
                    HazardScore.hazard == "flood", HazardScore.score.isnot(None)
                )
            ) or await db.scalar(
                select(func.max(HazardScore.reference_date)).where(HazardScore.hazard == "flood")
            )
    if target is None:
        # No flood score has ever been computed (the engine needs a Sentinel-1
        # baseline that does not exist yet). Rainfall screening can still pick
        # districts to examine, so run for today rather than refusing.
        target = datetime.now(timezone.utc).date()

    scores = {
        r.region_id: r
        for r in (
            await db.execute(
                select(HazardScore).where(
                    HazardScore.hazard == "flood", HazardScore.reference_date == target
                )
            )
        ).scalars().all()
    }

    if explicit:
        known = set(
            (await db.execute(
                select(RegionGeometryStats.region_id).where(
                    RegionGeometryStats.region_id.in_(explicit)
                )
            )).scalars().all()
        )
        unknown = [r for r in explicit if r not in known]
        if unknown:
            raise UnknownRegions(unknown)
        chosen = explicit
        selection: dict[str, Any] = {"method": "explicit"}
    else:
        chosen = [rid for rid, s in scores.items() if s.level in DEFAULT_SEVERITIES]
        selection = {"method": "flood_engine"}
        if not chosen:
            totals, newest_rain, spell_start = await rainfall_totals(db, target)
            chosen = select_rain_candidates(totals)
            # One shared onset (the earliest spell start among the chosen
            # districts) keeps this to a single Earth Engine job, and ends the
            # pre-flood reference before any of the rain began.
            if chosen:
                rain_onset = min(spell_start[r] for r in chosen)
            selection = {
                "method": "rainfall_screen",
                "window_days": RAIN_SCREEN_WINDOW_DAYS,
                "lookback_days": RAIN_SCREEN_LOOKBACK_DAYS,
                "min_rain_mm": RAIN_SCREEN_MIN_MM,
                "max_districts": RAIN_SCREEN_MAX_DISTRICTS,
                "districts_with_rainfall_data": len(totals),
                "newest_rainfall_date": newest_rain.isoformat() if newest_rain else None,
                "rain_mm": {rid: round(totals[rid], 1) for rid in chosen},
                "rain_onset": rain_onset.isoformat() if chosen else None,
            }

    if not chosen:
        if selection["method"] == "rainfall_screen" and not selection["districts_with_rainfall_data"]:
            detail = (
                f"no flood severity flagged and no CHIRPS rainfall in the {RAIN_SCREEN_LOOKBACK_DAYS} "
                f"days to {target.isoformat()}, so no district could be screened (rainfall data "
                "unavailable, not 'no rain'); pass region_id to choose districts"
            )
        else:
            detail = (
                "no district reached a flood severity, and none had "
                f">= {RAIN_SCREEN_MIN_MM:.0f} mm of rain in any {RAIN_SCREEN_WINDOW_DAYS}-day spell "
                f"of the last {RAIN_SCREEN_LOOKBACK_DAYS} days; pass region_id to choose districts"
            )
        return {
            "reference_date": target.isoformat(),
            "regions_requested": 0,
            "selection": selection,
            "detail": detail,
        }

    def target_row(rid: str) -> tuple[str, Optional[str], Optional[float]]:
        score = scores.get(rid)
        if score is None or score.level not in DEFAULT_SEVERITIES:
            return rid, None, None
        assessment = (score.contributors or {}).get("assessment") or {}
        return rid, score.level, assessment.get("new_flooded_area_km2")

    events = (
        await db.execute(
            select(HazardEvent).where(
                HazardEvent.hazard_type == "flood",
                HazardEvent.region_id.in_(chosen),
                HazardEvent.status != RESOLVED,
            )
        )
    ).scalars().all()
    event_for = {e.region_id: e for e in events}

    default_onset = rain_onset if selection["method"] == "rainfall_screen" else None
    groups: dict[Optional[date], list[str]] = {}
    for rid in chosen:
        event = event_for.get(rid)
        groups.setdefault(event.first_detected_at if event else default_onset, []).append(rid)

    merged: dict[str, Any] = {}
    for onset, rids in groups.items():
        payload = (
            await vectorise_and_store(
                db,
                regions=[target_row(r) for r in rids],
                window_start=target - timedelta(days=window_days),
                window_end=target,
                settings=settings,
                pre_window_days=pre_window_days,
                onset=onset,
                event_ids={r: event_for[r].event_id for r in rids if r in event_for},
            )
        ).to_json()
        if not merged:
            merged = payload
            continue
        for key in ("regions_requested", "regions_vectorised", "invalid_polygons_dropped"):
            merged[key] += payload[key]
        merged["regions_empty"] += payload["regions_empty"]
        merged["regions_unassessable"].update(payload["regions_unassessable"])
        merged["failures"].update(payload["failures"])
    return {
        "reference_date": target.isoformat(),
        "explicit_regions": bool(explicit),
        "selection": selection,
        **merged,
    }


async def latest_extents(
    db: AsyncSession,
    *,
    limit: int = 200,
    region_id: Optional[str] = None,
    region_ids: Optional[Iterable[str]] = None,
    start: Optional[date] = None,
    end: Optional[date] = None,
    latest_per_region: bool = False,
) -> list[FloodExtent]:
    """Stored extents, newest first, always bounded by `limit`.

    `latest_per_region` returns each district's most recent extent (the
    current flood picture); otherwise every extent in [start, end].
    """
    query = select(FloodExtent)
    if region_id:
        query = query.where(FloodExtent.region_id == region_id)
    if region_ids is not None:
        query = query.where(FloodExtent.region_id.in_(list(region_ids)))
    if start:
        query = query.where(FloodExtent.observation_date >= start)
    if end:
        query = query.where(FloodExtent.observation_date <= end)
    if latest_per_region:
        query = query.distinct(FloodExtent.region_id).order_by(
            FloodExtent.region_id, FloodExtent.observation_date.desc()
        )
        rows = list((await db.execute(query.limit(limit))).scalars().all())
        return sorted(rows, key=lambda r: (r.observation_date, r.region_id), reverse=True)
    query = query.order_by(FloodExtent.observation_date.desc(), FloodExtent.region_id)
    return list((await db.execute(query.limit(limit))).scalars().all())


async def region_progression(db: AsyncSession, region_id: str, limit: int = 60) -> list[dict]:
    """One district's extents oldest first, labelled with progression phases."""
    rows = list(
        (
            await db.execute(
                select(FloodExtent)
                .where(FloodExtent.region_id == region_id)
                .order_by(FloodExtent.observation_date.desc())
                .limit(limit)
            )
        ).scalars().all()
    )
    rows.reverse()
    points = [
        {
            "observation_date": r.observation_date,
            "window_start": r.window_start,
            "pre_window_start": r.pre_window_start,
            "pre_window_end": r.pre_window_end,
            "status": r.status or (STATUS_OK if r.geometry is not None else None),
            "inundation_area_km2": r.inundation_area_km2,
            "permanent_water_area_km2": r.permanent_water_area_km2,
            "water_area_km2": r.water_area_km2,
            "low_lying_area_km2": r.low_lying_area_km2,
            "inundation_low_lying_km2": r.inundation_low_lying_km2,
            "severity": r.severity,
            "event_id": r.event_id,
            "calculation_version": r.calculation_version,
        }
        for r in rows
    ]
    return progression_phases(points)
