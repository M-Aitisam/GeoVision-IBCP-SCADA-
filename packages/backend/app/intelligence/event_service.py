# packages/backend/app/intelligence/event_service.py
"""Database-facing half of the event, flood, hotspot and recovery engines.

The pure engines (`events`, `flood`, `patterns`, `geo`) know nothing about
storage. This module reads stored features and scores, feeds those engines, and
persists what they produce.

Bulk throughout, for the same reason as the rest of the analytics layer: a
national cycle covers 119 districts, and doing anything per region would be
hundreds of round trips to a database in another region.

Every write is an upsert on a natural key, so re-running a cycle recomputes
rather than duplicating — which is what makes the whole cascade safe to retry.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import and_, desc, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.events import (
    EventObservation,
    FloodExtent,
    HazardEvent,
    HazardHotspot,
    RecoveryMetric,
    RegionGeometryStats,
)
from app.databases.timestampdb.intelligence import (
    DerivedFeature,
    HazardScore,
    MetricBaseline,
)
from app.databases.timestampdb.models import RegionGeometryCache
from app.databases.timestampdb.models import SatelliteObservation as Observation
from app.databases.timestampdb.models import utcnow
from app.intelligence import events as event_rules
from app.intelligence import damage as damage_engine
from app.intelligence import flood as flood_engine
from app.intelligence import geo
from app.intelligence import patterns
from app.intelligence.analytics_service import FEATURE_VERSION, StageResult
from app.intelligence.baselines import BASELINE_VERSION
from app.intelligence.hazards import HAZARD_VERSION

logger = logging.getLogger(__name__)

# Metrics whose recovery is tracked after an event ends.
RECOVERY_METRICS = ("ndvi", "evi", "lst_day_c")
# Days after resolution to keep monitoring recovery.
RECOVERY_WINDOW_DAYS = 180


# ---------------------------------------------------------------------------
# Stage: geometry facts
# ---------------------------------------------------------------------------


async def sync_geometry_stats(db: AsyncSession) -> StageResult:
    """Derive area, centroid, bbox and adjacency from the stored boundaries.

    Runs from the stored boundary cache, which the map already populates, so this
    needs no Earth Engine call. Skipped entirely when the facts are already
    current for the stored boundary source — boundaries change on the order of
    years and recomputing 119 polygons every night would be pure waste.
    """
    result = StageResult(stage="geometry_stats")

    # The ORM model, not a hand-written table name. The table is
    # `gee_region_geometry` (it predates the gv_ prefix), and a raw string got
    # that wrong once already — the mapped class cannot.
    # The export for the CURRENT region configuration — not merely the newest
    # row, which can be a stale export for an old ROI (e.g. an empty one).
    from app.ingestion.config import ingestion_settings as _roi_settings
    from app.services.region_geometry import DEFAULT_SIMPLIFY_METRES, build_cache_key

    row = await db.scalar(
        select(RegionGeometryCache).where(
            RegionGeometryCache.cache_key == build_cache_key(_roi_settings, DEFAULT_SIMPLIFY_METRES)
        )
    )
    if row is None:
        row = (
            await db.execute(
                select(RegionGeometryCache)
                .where(RegionGeometryCache.feature_count > 0)
                .order_by(desc(RegionGeometryCache.generated_at))
                .limit(1)
            )
        ).scalars().first()

    if row is None:
        result.status = "partial"
        result.details = {
            "note": (
                "no region boundaries stored yet; flood extent in km² and "
                "hotspot clustering both need them. Load the map once, or call "
                "/geovision/regions/geometry, to populate them."
            )
        }
        return result

    # Excluded provinces are dropped here too: a boundary set cached before
    # the exclusion still contains them, and adjacency must not point at them.
    from app.ingestion.config import ingestion_settings
    from app.services.region_geometry import drop_excluded_provinces

    boundaries = drop_excluded_provinces(row.geojson or {}, ingestion_settings.roi_excluded_provinces)

    existing = await db.scalar(select(func.count()).select_from(RegionGeometryStats))
    feature_count = len(boundaries.get("features", []))
    if existing and existing >= feature_count:
        result.records_out = existing
        result.details = {"note": "geometry facts already current", "regions": existing}
        return result

    facts = geo.facts_from_geojson(boundaries)
    if not facts:
        result.status = "partial"
        result.details = {"note": "stored boundaries produced no usable regions"}
        return result

    rows = [f.to_row() | {"source": row.source, "computed_at": utcnow()} for f in facts.values()]
    for start in range(0, len(rows), 200):
        chunk = rows[start : start + 200]
        stmt = pg_insert(RegionGeometryStats).values(chunk)
        stmt = stmt.on_conflict_do_update(
            index_elements=["region_id"],
            set_={k: stmt.excluded[k] for k in chunk[0] if k != "region_id"},
        )
        await db.execute(stmt)
    await db.commit()

    total_area = sum(f.area_km2 or 0 for f in facts.values())
    result.records_out = len(rows)
    result.details = {
        "regions": len(rows),
        "total_area_km2": round(total_area, 1),
        "mean_neighbours": round(
            sum(len(f.neighbours) for f in facts.values()) / len(facts), 1
        ),
        "source": row.source,
    }
    logger.info("geometry stats: %s", result.details)
    return result


async def load_geometry_stats(db: AsyncSession) -> dict[str, RegionGeometryStats]:
    rows = (await db.execute(select(RegionGeometryStats))).scalars().all()
    return {r.region_id: r for r in rows}


# ---------------------------------------------------------------------------
# Stage: flood detection
# ---------------------------------------------------------------------------


#: How old a pixel-level change-detection extent may be and still stand in for
#: a cycle's flood assessment (Module 9.3). Matches the default event window.
EXTENT_MAX_AGE_DAYS = 12
#: Confidence for a pixel-change assessment. One pre/during pair, no
#: multi-year climatology, so it is reported as lower than a baseline score.
PIXEL_CHANGE_CONFIDENCE = 0.5

#: Above this share of new water on cropland, the flood reason says that
#: irrigation (rice paddy) may account for part of the detection.
CROPLAND_CAVEAT_SHARE = 0.5


def cropland_caveat(extent: Any) -> Optional[str]:
    """The paddy-irrigation caveat for an fx3 extent, or None.

    Reads the summary stored with the polygons (flood_extent fx3). It never
    changes the score: SAR cannot separate a flooded paddy from a flood, so
    the reader is told rather than the number being quietly discounted.
    """
    geometry = getattr(extent, "geometry", None)
    summary = (geometry.get("summary") or {}) if isinstance(geometry, dict) else {}
    crop = summary.get("inundation_cropland_km2")
    total = getattr(extent, "inundation_area_km2", None)
    seasonal = summary.get("inundation_seasonal_km2")
    if total and seasonal is not None:
        # fx4: recurrence evidence, not just land cover.
        seasonal_crop = summary.get("inundation_seasonal_cropland_km2") or 0.0
        if seasonal / total < CROPLAND_CAVEAT_SHARE:
            return None
        return (
            f"{seasonal / total:.0%} of the new water also appeared in the same season in most "
            f"earlier years ({seasonal_crop / total:.0%} on cropland), as seasonal paddy or "
            "irrigation does; the rest is unusual for the season. Field confirmation is advised."
        )
    if not crop or not total:
        return None
    share = crop / total
    if share < CROPLAND_CAVEAT_SHARE:
        return None
    return (
        f"{share:.0%} of the new water lies on cropland; irrigated paddy can look "
        "like flooding to radar, so field confirmation is advised."
    )


def _flood_row(
    region_id: str,
    reference_date: date,
    assessment: Any,
    *,
    confidence: Optional[float],
    component: str,
    label: str,
    data_quality: Optional[float],
) -> dict[str, Any]:
    payload = assessment.to_json()
    return {
        "region_id": region_id,
        "hazard": "flood",
        "reference_date": reference_date,
        "score": assessment.score,
        # A flood that cannot be assessed is INSUFFICIENT_DATA, never
        # NORMAL: "not checked" and "checked and clear" are different.
        "level": (
            "INSUFFICIENT_DATA" if assessment.status != "ok" else assessment.severity
        ),
        "confidence": confidence if assessment.status == "ok" else None,
        "contributors": {
            "items": [
                {
                    "component": component,
                    "label": label,
                    "value": assessment.current_fraction,
                    "anomaly": assessment.new_water_fraction,
                    "weight": 1.0,
                    "contribution": assessment.score or 0.0,
                    "direction": "worsening" if (assessment.score or 0) > 0 else "stable",
                    "detail": assessment.reason,
                }
            ],
            "assessment": payload,
        },
        "primary_driver": "New surface water extent",
        "reason": assessment.reason,
        "previous_level": None,
        "level_since": reference_date,
        "consecutive_periods": 1,
        "data_quality": data_quality,
        "status": assessment.status,
        "calculation_version": HAZARD_VERSION,
    }


async def _recent_change_extents(
    db: AsyncSession, reference_date: date
) -> dict[str, FloodExtent]:
    """Each district's newest assessable pixel-change extent near the cycle."""
    rows = (
        await db.execute(
            select(FloodExtent)
            .where(
                FloodExtent.status == "ok",
                FloodExtent.inundation_area_km2.isnot(None),
                FloodExtent.observation_date <= reference_date,
                FloodExtent.observation_date
                >= reference_date - timedelta(days=EXTENT_MAX_AGE_DAYS),
            )
            .distinct(FloodExtent.region_id)
            .order_by(FloodExtent.region_id, FloodExtent.observation_date.desc())
        )
    ).scalars().all()
    return {r.region_id: r for r in rows}


async def detect_floods(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Assess every region for flooding and store it as a hazard score.

    Written into `gv_hazard_scores` under hazard='flood' rather than a
    flood-specific table, so the fused multi-hazard index, the ranking table
    and the alert engine all read flood the same way they read every other
    hazard — no special case anywhere downstream.

    Two sources, one engine and one set of severity bands:
      1. the district water fraction against its multi-year seasonal baseline
         (preferred, when the baseline has the years to support it);
      2. otherwise, a Module 9.3 pixel-level extent from Sentinel-1
         pre-flood vs during-flood change detection, where the pre-flood
         reference composite is the baseline. Lower confidence, and said so.
    """
    result = StageResult(stage="flood_detection")
    reference_date = reference_date or datetime.now(timezone.utc).date()

    features = (
        await db.execute(
            select(DerivedFeature).where(
                DerivedFeature.metric == "water_fraction",
                DerivedFeature.reference_date == reference_date,
                DerivedFeature.calculation_version == FEATURE_VERSION,
            )
        )
    ).scalars().all()
    extents = await _recent_change_extents(db, reference_date)
    result.records_in = len(features) + len(extents)

    if not features and not extents:
        result.status = "partial"
        result.details = {
            "note": (
                "no water_fraction features and no pixel-change flood extents for "
                "this cycle. Sentinel-1 must be ingested with the water_fraction "
                "derived metric, or a flood extent computed, before flood detection "
                "can run."
            )
        }
        return result

    stats = await load_geometry_stats(db)

    rows: dict[str, dict[str, Any]] = {}
    for feature in features:
        region_stats = stats.get(feature.region_id)
        assessment = flood_engine.assess(
            region_id=feature.region_id,
            current_fraction=feature.current_value,
            baseline_fraction=feature.baseline_value,
            baseline_stddev=feature.baseline_stddev,
            baseline_years=feature.baseline_years,
            region_area_km2=region_stats.area_km2 if region_stats else None,
            data_quality=feature.quality_score,
        )
        rows[feature.region_id] = _flood_row(
            feature.region_id,
            reference_date,
            assessment,
            confidence=round(min(1.0, (feature.baseline_years or 0) / 10.0), 2),
            component="water_fraction_anomaly",
            label="New surface water",
            data_quality=feature.quality_score,
        )

    pixel_change = 0
    for region_id, extent in extents.items():
        existing = rows.get(region_id)
        if existing is not None and existing["status"] == "ok":
            continue  # the multi-year baseline assessment is preferred
        region_stats = stats.get(region_id)
        area = region_stats.area_km2 if region_stats else None
        if not area:
            continue
        permanent = extent.permanent_water_area_km2 or 0.0
        # current - baseline = the pixel-level NEW inundation exactly.
        assessment = flood_engine.assess(
            region_id=region_id,
            current_fraction=(permanent + extent.inundation_area_km2) / area,
            baseline_fraction=permanent / area,
            region_area_km2=area,
        )
        assessment.reason = (
            "Sentinel-1 pre-flood vs during-flood change detection "
            f"({extent.pre_window_start}..{extent.pre_window_end} vs to "
            f"{extent.observation_date}; no multi-year baseline): {assessment.reason}"
        )
        caveat = cropland_caveat(extent)
        if caveat:
            assessment.reason = f"{assessment.reason} {caveat}"
        rows[region_id] = _flood_row(
            region_id,
            reference_date,
            assessment,
            confidence=PIXEL_CHANGE_CONFIDENCE,
            component="sar_change_detection",
            label="New inundation (pre vs during flood)",
            data_quality=None,
        )
        pixel_change += 1

    if rows:
        await _upsert(db, HazardScore, list(rows.values()), "uq_hazard_score_identity")

    detected = sum(
        1 for r in rows.values()
        if r["status"] == "ok" and r["level"] != flood_engine.NONE
    )
    result.records_out = len(rows)
    result.details = {
        "assessed": len(rows),
        "flood_detected": detected,
        "insufficient_data": sum(1 for r in rows.values() if r["status"] != "ok"),
        "from_pixel_change": pixel_change,
        "parameters": flood_engine.DEFAULT_PARAMETERS.__dict__,
    }
    logger.info("flood detection: %s", result.details)
    return result


# ---------------------------------------------------------------------------
# Stage: building damage (Module 5)
# ---------------------------------------------------------------------------

#: Days of Sentinel-1 before the event that form the pre-event composite.
DAMAGE_PRE_WINDOW_DAYS = 45
#: Days after the event that form the post-event composite.
DAMAGE_POST_WINDOW_DAYS = 21


async def _mean_vv(
    db: AsyncSession, *, start: date, end: date
) -> dict[str, tuple[float, int, date]]:
    """Mean VV backscatter per region over a window.

    Returns region_id -> (mean_db, scene_count, latest_date). Averaging several
    passes is what makes a single-look-noisy measurement usable: speckle is
    multiplicative and roughly independent between passes, so the mean over N
    acquisitions has about 1/sqrt(N) of the variance of one.
    """
    rows = (
        await db.execute(
            select(
                Observation.region_id,
                func.avg(Observation.value),
                func.count(Observation.value),
                func.max(Observation.observation_date),
            )
            .where(
                Observation.dataset == "sentinel1",
                Observation.metric == "backscatter_vv",
                Observation.value.isnot(None),
                Observation.observation_date >= start,
                Observation.observation_date <= end,
            )
            .group_by(Observation.region_id)
        )
    ).all()
    return {
        r[0]: (float(r[1]), int(r[2]), r[3]) for r in rows if r[1] is not None
    }


#: A Module 9.5 building-level assessment stands in for a cycle's area-level
#: damage score while its post-flood window ended this recently.
BUILDING_LEVEL_MAX_AGE_DAYS = 45
#: Confidence for a building-level score: per-footprint GRD amplitude change
#: is still a proxy (no InSAR coherence), so capped like the area path.
BUILDING_LEVEL_CONFIDENCE = 0.6


async def _recent_building_assessments(db: AsyncSession, reference_date: date) -> dict[str, Any]:
    """Each district's newest classified Module 9.5 assessment near the cycle."""
    from app.databases.timestampdb.events import DamageAssessment

    rows = (
        await db.execute(
            select(DamageAssessment)
            .where(
                DamageAssessment.status.in_(("ok", "partial")),
                DamageAssessment.damage_index.isnot(None),
                DamageAssessment.post_window_end <= reference_date,
                DamageAssessment.post_window_end
                >= reference_date - timedelta(days=BUILDING_LEVEL_MAX_AGE_DAYS),
            )
            .distinct(DamageAssessment.region_id)
            .order_by(DamageAssessment.region_id, DamageAssessment.started_at.desc())
        )
    ).scalars().all()
    return {r.region_id: r for r in rows}


def _building_level_row(a: Any, reference_date: date) -> dict[str, Any]:
    """Hazard-score row from a building-level assessment (Module 9.5 → 9.6/9.7).

    The score is the normalised damage index; the level uses the same index
    cuts as the area path, so the risk index and alerts read both alike.
    """
    level = damage_engine.classify(a.damage_index)
    counts = {
        "destroyed": a.destroyed, "partial": a.partial, "safe": a.safe,
        "insufficient_data": a.insufficient,
        "damage_density_pct": a.damage_density_pct,
        "destroyed_share_pct": a.destroyed_share_pct,
        "partial_share_pct": a.partial_share_pct,
    }
    reason = (
        f"Building-level Sentinel-1 assessment {a.id[:8]}: {a.destroyed} destroyed, "
        f"{a.partial} partial, {a.safe} safe of {(a.destroyed or 0) + (a.partial or 0) + (a.safe or 0)} "
        f"assessed buildings (damage density {a.damage_density_pct}%)."
    )
    return {
        "region_id": a.region_id,
        "hazard": "building_damage",
        "reference_date": reference_date,
        "score": a.damage_index,
        "level": level,
        "confidence": BUILDING_LEVEL_CONFIDENCE,
        "contributors": {
            "items": [{
                "component": "building_level_sar_change",
                "label": "Buildings damaged (pre/post-flood Sentinel-1)",
                "value": a.damage_density_pct,
                "anomaly": a.damage_index,
                "weight": 1.0,
                "contribution": a.damage_index or 0.0,
                "direction": "worsening" if (a.damage_index or 0) > 0 else "stable",
                "detail": reason,
            }],
            "assessment": {
                "unit_of_assessment": "building",
                "assessment_id": a.id,
                "event_id": a.event_id,
                "post_window_end": a.post_window_end.isoformat() if a.post_window_end else None,
                **counts,
            },
        },
        "primary_driver": "Buildings damaged (pre/post-flood Sentinel-1)",
        "reason": reason,
        "previous_level": None,
        "level_since": reference_date,
        "consecutive_periods": 1,
        "data_quality": None,
        "status": "ok",
        "calculation_version": HAZARD_VERSION,
    }



async def assess_building_damage(
    db: AsyncSession,
    *,
    event_date: Optional[date] = None,
    reference_date: Optional[date] = None,
) -> StageResult:
    """Module 5 — area-level damage from pre/post Sentinel-1 composites.

    Written into `gv_hazard_scores` under hazard='building_damage' rather than
    a damage-specific table, for the same reason flood is: the ranking table,
    the fused index and the alert engine then read damage exactly as they read
    every other hazard, with no special case anywhere downstream.

    The score stored is the 0-100 damage index; the full assessment, including
    its limitations and the explicit nulls for building counts and affected
    population, is carried in `contributors.assessment`.
    """
    result = StageResult(stage="building_damage")
    reference_date = reference_date or datetime.now(timezone.utc).date()
    event_date = event_date or reference_date

    pre_start = event_date - timedelta(days=DAMAGE_PRE_WINDOW_DAYS)
    pre_end = event_date - timedelta(days=1)
    post_end = event_date + timedelta(days=DAMAGE_POST_WINDOW_DAYS)

    pre = await _mean_vv(db, start=pre_start, end=pre_end)
    post = await _mean_vv(db, start=event_date, end=post_end)
    building_level = await _recent_building_assessments(db, reference_date)
    result.records_in = len(pre) + len(building_level)

    # Module 9.5 building-level results are preferred where they exist; they
    # do not need the stored backscatter history the area path below does.
    building_rows = [_building_level_row(a, reference_date) for a in building_level.values()]

    if (not pre or not post) and not building_rows:
        result.status = "partial"
        result.details = {
            "note": (
                "no Sentinel-1 backscatter_vv on one or both sides of the "
                f"event date {event_date.isoformat()} "
                f"(pre={len(pre)} region(s), post={len(post)} region(s)). "
                "Damage assessment needs a pre-event and a post-event pass "
                "over the same district."
            ),
            "pre_window": [pre_start.isoformat(), pre_end.isoformat()],
            "post_window": [event_date.isoformat(), post_end.isoformat()],
        }
        return result

    stats = await load_geometry_stats(db)
    rows: list[dict[str, Any]] = []
    assessments: list[damage_engine.DamageAssessment] = []
    no_built_up: list[str] = []

    for region_id, (pre_db, pre_n, _pre_date) in pre.items():
        if region_id in building_level or not post:
            continue  # building-level result preferred / no post-event pass
        post_entry = post.get(region_id)
        region_stats = stats.get(region_id)
        built_up = getattr(region_stats, "built_up_fraction", None)
        if built_up is None:
            no_built_up.append(region_id)

        assessment = damage_engine.assess(
            region_id=region_id,
            pre_event_vv_db=pre_db,
            post_event_vv_db=post_entry[0] if post_entry else None,
            built_up_fraction=built_up,
            region_area_km2=region_stats.area_km2 if region_stats else None,
            pre_event_date=pre_end.isoformat(),
            post_event_date=post_entry[2].isoformat() if post_entry else None,
            pre_scene_count=pre_n,
            post_scene_count=post_entry[1] if post_entry else None,
        )
        assessments.append(assessment)

        payload = assessment.to_json()
        rows.append(
            {
                "region_id": region_id,
                "hazard": "building_damage",
                "reference_date": reference_date,
                "score": assessment.damage_index,
                # A district that could not be assessed is INSUFFICIENT_DATA,
                # never SAFE: "not checked" and "checked and undamaged" are
                # different findings and must not share a label.
                "level": (
                    "INSUFFICIENT_DATA"
                    if assessment.status != "ok"
                    else assessment.level
                ),
                "confidence": (
                    # Confidence rises with the number of passes on the thinner
                    # side of the pair, because that is what limits the speckle
                    # averaging. Capped well below 1.0: GRD amplitude change is
                    # a weaker damage proxy than InSAR coherence whatever the
                    # scene count, and the number should never suggest otherwise.
                    round(
                        min(0.7, 0.2 + 0.1 * min(pre_n, post_entry[1] if post_entry else 0)),
                        2,
                    )
                    if assessment.status == "ok"
                    else None
                ),
                "contributors": {
                    "items": [
                        {
                            "component": "sar_amplitude_change",
                            "label": "SAR amplitude change over built-up area",
                            "value": assessment.change_db,
                            "anomaly": assessment.damage_index,
                            "weight": 1.0,
                            "contribution": assessment.damage_index or 0.0,
                            "direction": (
                                "worsening"
                                if (assessment.damage_index or 0) > 0
                                else "stable"
                            ),
                            "detail": assessment.reason,
                        }
                    ],
                    "assessment": payload,
                },
                "primary_driver": "SAR amplitude change over built-up area",
                "reason": assessment.reason,
                "previous_level": None,
                "level_since": reference_date,
                "consecutive_periods": 1,
                "data_quality": assessment.data_quality,
                "status": assessment.status,
                "calculation_version": HAZARD_VERSION,
            }
        )

    rows.extend(building_rows)
    if rows:
        await _upsert(db, HazardScore, rows, "uq_hazard_score_identity")

    summary = damage_engine.summarise(assessments)
    result.records_out = len(rows)
    result.details = {
        **summary,
        "event_date": event_date.isoformat(),
        "pre_window": [pre_start.isoformat(), pre_end.isoformat()],
        "post_window": [event_date.isoformat(), post_end.isoformat()],
        "regions_without_built_up_surface": len(no_built_up),
        "from_building_level": len(building_rows),
        "parameters": damage_engine.DEFAULT_PARAMETERS.__dict__,
    }
    if no_built_up:
        result.details["note"] = (
            f"{len(no_built_up)} district(s) have no stored built-up fraction "
            "and were not assessed. Run the built-up surface sync "
            "(POST /intelligence/built-up/sync) first."
        )
    logger.info("building damage: %s", result.details)
    return result


# ---------------------------------------------------------------------------
# Stage: hazard events
# ---------------------------------------------------------------------------


async def update_events(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Open, update and resolve hazard events from this cycle's scores."""
    result = StageResult(stage="events")
    reference_date = reference_date or datetime.now(timezone.utc).date()

    scores = (
        await db.execute(
            select(HazardScore).where(
                HazardScore.reference_date == reference_date,
                HazardScore.calculation_version == HAZARD_VERSION,
            )
        )
    ).scalars().all()
    result.records_in = len(scores)

    open_events = {
        (e.hazard_type, e.region_id): e
        for e in (
            await db.execute(
                select(HazardEvent).where(HazardEvent.status.in_(event_rules.OPEN_STATES))
            )
        ).scalars().all()
    }

    geography = await _region_geography(db)
    sequence = await _next_sequence(db, reference_date.year)

    opened = updated = resolved = 0
    timeline_rows: list[dict[str, Any]] = []

    for score_row in scores:
        existing = open_events.get((score_row.hazard, score_row.region_id))
        state = _to_state(existing) if existing else None

        decision = event_rules.evaluate(
            hazard_type=score_row.hazard,
            region_id=score_row.region_id,
            score=score_row.score,
            severity=score_row.level,
            reference_date=reference_date,
            existing=state,
            data_quality=score_row.data_quality,
            hazard_status=score_row.status,
        )

        if not decision.should_write:
            continue

        province, district = geography.get(score_row.region_id, (None, None))

        if decision.action == "open":
            event_id = event_rules.build_event_id(
                score_row.hazard, reference_date, sequence
            )
            sequence += 1
            event = HazardEvent(
                event_id=event_id,
                hazard_type=score_row.hazard,
                region_id=score_row.region_id,
                region_name=district or score_row.region_id,
                province=province,
                district=district,
                status=decision.status,
                severity=decision.severity,
                peak_severity=decision.severity,
                current_score=decision.score,
                peak_score=decision.score,
                onset_score=decision.score,
                first_detected_at=reference_date,
                last_updated_at=reference_date,
                duration_days=0,
                consecutive_periods=1,
                observation_count=1,
                evidence=decision.evidence,
                source_datasets={"items": _datasets_for(score_row.hazard)},
                reason=decision.reason,
                data_quality=score_row.data_quality,
                calculation_version=event_rules.EVENT_VERSION,
            )
            db.add(event)
            opened += 1
            timeline_rows.append(_timeline_row(event_id, reference_date, decision, score_row))
            continue

        if existing is None:
            continue

        previous_status = existing.status
        existing.status = decision.status
        existing.severity = decision.severity
        existing.current_score = decision.score
        existing.change_rate = decision.change_from_previous
        existing.last_updated_at = reference_date
        existing.duration_days = (reference_date - existing.first_detected_at).days
        existing.observation_count += 1
        existing.consecutive_periods = (
            existing.consecutive_periods + 1 if previous_status == decision.status else 1
        )
        existing.evidence = decision.evidence
        existing.reason = decision.reason
        existing.data_quality = score_row.data_quality
        existing.updated_at = utcnow()

        if decision.score is not None and (
            existing.peak_score is None or decision.score >= existing.peak_score
        ):
            existing.peak_score = decision.score
            existing.peak_severity = decision.severity
            existing.peak_at = reference_date

        if decision.action == "resolve":
            existing.resolved_at = reference_date
            resolved += 1
        else:
            updated += 1

        timeline_rows.append(
            _timeline_row(existing.event_id, reference_date, decision, score_row)
        )

    if timeline_rows:
        await _upsert(db, EventObservation, timeline_rows, "uq_event_observation")

    await db.commit()

    result.records_out = opened + updated + resolved
    result.details = {
        "opened": opened,
        "updated": updated,
        "resolved": resolved,
        "open_events": len(open_events) + opened - resolved,
    }
    logger.info("events: %s", result.details)
    return result


def _timeline_row(
    event_id: str, reference_date: date, decision, score_row
) -> dict[str, Any]:
    return {
        "event_id": event_id,
        "reference_date": reference_date,
        "status": decision.status,
        "severity": decision.severity,
        "score": decision.score,
        "affected_area_km2": (decision.evidence or {}).get("affected_area_km2"),
        "change_from_previous": decision.change_from_previous,
        "data_quality": score_row.data_quality,
        "indicators": {
            "contributors": (score_row.contributors or {}).get("items", []),
            "primary_driver": score_row.primary_driver,
        },
        "transition": decision.transition,
    }


def _to_state(event: HazardEvent) -> event_rules.EventState:
    return event_rules.EventState(
        event_id=event.event_id,
        hazard_type=event.hazard_type,
        region_id=event.region_id,
        status=event.status,
        severity=event.severity,
        current_score=event.current_score,
        peak_score=event.peak_score,
        onset_score=event.onset_score,
        first_detected_at=event.first_detected_at,
        last_updated_at=event.last_updated_at,
        peak_at=event.peak_at,
        consecutive_periods=event.consecutive_periods,
        observation_count=event.observation_count,
        affected_area_km2=event.affected_area_km2,
        peak_area_km2=event.peak_area_km2,
        below_recovery_periods=(event.evidence or {}).get("below_recovery_periods", 0),
    )


def _datasets_for(hazard: str) -> list[str]:
    return {
        "flood": ["sentinel1"],
        "drought": ["chirps", "mod13q1", "mod11a2"],
        "crop_stress": ["mod13q1", "chirps", "mod11a2"],
        "heat_stress": ["mod11a2"],
        "multi_hazard": ["chirps", "mod13q1", "mod11a2", "sentinel1"],
    }.get(hazard, [])


async def _next_sequence(db: AsyncSession, year: int) -> int:
    """Next event number for the year, so ids read FLOOD-2026-0007."""
    count = await db.scalar(
        select(func.count()).select_from(HazardEvent).where(
            func.extract("year", HazardEvent.first_detected_at) == year
        )
    )
    return int(count or 0) + 1


# ---------------------------------------------------------------------------
# Stage: hotspots
# ---------------------------------------------------------------------------


async def detect_hotspots(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Find contiguous clusters of affected regions per hazard."""
    result = StageResult(stage="hotspots")
    reference_date = reference_date or datetime.now(timezone.utc).date()

    stats = await load_geometry_stats(db)
    if not stats:
        result.status = "partial"
        result.details = {
            "note": "no region adjacency available; run the geometry_stats stage first"
        }
        return result

    adjacency = {
        rid: (s.neighbours or {}).get("items", []) for rid, s in stats.items()
    }
    provinces = {rid: s.province for rid, s in stats.items()}

    scores = (
        await db.execute(
            select(HazardScore).where(
                HazardScore.reference_date == reference_date,
                HazardScore.score.isnot(None),
                HazardScore.calculation_version == HAZARD_VERSION,
            )
        )
    ).scalars().all()
    result.records_in = len(scores)

    by_hazard: dict[str, dict[str, float]] = {}
    levels: dict[str, dict[str, str]] = {}
    for row in scores:
        by_hazard.setdefault(row.hazard, {})[row.region_id] = row.score
        levels.setdefault(row.hazard, {})[row.region_id] = row.level

    previous = await _previous_hotspot_members(db, reference_date)

    rows: list[dict[str, Any]] = []
    for hazard, hazard_scores in by_hazard.items():
        found = patterns.detect_hotspots(
            hazard_type=hazard,
            scores=hazard_scores,
            levels=levels.get(hazard, {}),
            adjacency=adjacency,
            provinces=provinces,
        )
        for hotspot in found:
            prior = previous.get((hazard, hotspot.cluster_id))
            growth_regions, growth_rate = patterns.hotspot_growth(hotspot, prior)
            rows.append(
                {
                    "cluster_id": hotspot.cluster_id,
                    "hazard_type": hazard,
                    "reference_date": reference_date,
                    "region_ids": {"items": hotspot.region_ids},
                    "cluster_size": hotspot.cluster_size,
                    "average_severity": round(hotspot.average_severity, 1),
                    "maximum_severity": round(hotspot.maximum_severity, 1),
                    "dominant_level": hotspot.dominant_level,
                    "provinces": {"items": hotspot.provinces},
                    "first_detected": reference_date,
                    "growth_regions": growth_regions,
                    "growth_rate": growth_rate,
                    "calculation_version": patterns.HOTSPOT_VERSION,
                }
            )

    if rows:
        await _upsert(db, HazardHotspot, rows, "uq_hotspot_cycle")

    result.records_out = len(rows)
    result.details = {
        "hotspots": len(rows),
        "by_hazard": {h: sum(1 for r in rows if r["hazard_type"] == h) for h in by_hazard},
        "min_cluster_size": patterns.MIN_CLUSTER_SIZE,
        "score_threshold": patterns.CLUSTER_SCORE_THRESHOLD,
    }
    logger.info("hotspots: %s", result.details)
    return result


async def _previous_hotspot_members(
    db: AsyncSession, reference_date: date
) -> dict[tuple[str, str], set[str]]:
    previous_date = await db.scalar(
        select(func.max(HazardHotspot.reference_date)).where(
            HazardHotspot.reference_date < reference_date
        )
    )
    if previous_date is None:
        return {}
    rows = (
        await db.execute(
            select(HazardHotspot).where(HazardHotspot.reference_date == previous_date)
        )
    ).scalars().all()
    return {
        (r.hazard_type, r.cluster_id): set((r.region_ids or {}).get("items", []))
        for r in rows
    }


# ---------------------------------------------------------------------------
# Stage: recovery
# ---------------------------------------------------------------------------


async def compute_recovery(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Track indicators back toward pre-event levels for resolved events."""
    result = StageResult(stage="recovery")
    reference_date = reference_date or datetime.now(timezone.utc).date()

    cutoff = reference_date - timedelta(days=RECOVERY_WINDOW_DAYS)
    resolved = (
        await db.execute(
            select(HazardEvent).where(
                HazardEvent.status == event_rules.RESOLVED,
                HazardEvent.resolved_at.isnot(None),
                HazardEvent.resolved_at >= cutoff,
            )
        )
    ).scalars().all()
    result.records_in = len(resolved)

    if not resolved:
        result.details = {"note": "no recently resolved events to monitor"}
        return result

    rows: list[dict[str, Any]] = []
    for event in resolved:
        windows = event_rules.impact_window(event.first_detected_at, event.resolved_at)
        for metric in RECOVERY_METRICS:
            pre = await _window_mean(db, event.region_id, metric, windows["before"])
            low = await _window_extreme(db, event.region_id, metric, windows["during"], "min")
            current = await _window_mean(
                db, event.region_id, metric,
                (reference_date - timedelta(days=30), reference_date),
            )
            previous = await db.scalar(
                select(RecoveryMetric.recovery_pct)
                .where(
                    RecoveryMetric.event_id == event.event_id,
                    RecoveryMetric.metric == metric,
                    RecoveryMetric.reference_date < reference_date,
                )
                .order_by(desc(RecoveryMetric.reference_date))
                .limit(1)
            )

            assessment = patterns.assess_recovery(
                region_id=event.region_id,
                metric=metric,
                pre_event_value=pre,
                minimum_value=low,
                current_value=current,
                days_since_event=(reference_date - event.resolved_at).days,
                previous_recovery_pct=previous,
            )
            rows.append(
                {
                    "event_id": event.event_id,
                    "region_id": event.region_id,
                    "metric": metric,
                    "reference_date": reference_date,
                    "baseline_value": None,
                    "pre_event_value": pre,
                    "minimum_value": low,
                    "current_value": current,
                    "recovery_pct": assessment.recovery_pct,
                    "days_since_event": assessment.days_since_event,
                    "recovery_status": assessment.status,
                    "trend": assessment.trend,
                    "reason": assessment.reason,
                    "calculation_version": patterns.RECOVERY_VERSION,
                }
            )

    if rows:
        await _upsert(db, RecoveryMetric, rows, "uq_recovery_identity")

    result.records_out = len(rows)
    known = sum(1 for r in rows if r["recovery_pct"] is not None)
    result.details = {
        "events_monitored": len(resolved),
        "metrics_written": len(rows),
        "with_recovery_estimate": known,
    }
    logger.info("recovery: %s", result.details)
    return result


async def _window_mean(
    db: AsyncSession, region_id: str, metric: str, window: tuple[date, date]
) -> Optional[float]:
    value = await db.scalar(
        select(func.avg(Observation.value)).where(
            Observation.region_id == region_id,
            Observation.metric == metric,
            Observation.value.isnot(None),
            Observation.observation_date >= window[0],
            Observation.observation_date <= window[1],
        )
    )
    return round(float(value), 4) if value is not None else None


async def _window_extreme(
    db: AsyncSession, region_id: str, metric: str, window: tuple[date, date], how: str
) -> Optional[float]:
    aggregate = func.min if how == "min" else func.max
    value = await db.scalar(
        select(aggregate(Observation.value)).where(
            Observation.region_id == region_id,
            Observation.metric == metric,
            Observation.value.isnot(None),
            Observation.observation_date >= window[0],
            Observation.observation_date <= window[1],
        )
    )
    return round(float(value), 4) if value is not None else None


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


async def _region_geography(db: AsyncSession) -> dict[str, tuple]:
    # The 119-row region registry carries the same names as the observations
    # (verified 2026-09-22); DISTINCT ON over ~1M observations cost ~100 s.
    registry = (
        await db.execute(
            select(
                RegionGeometryStats.region_id,
                RegionGeometryStats.province,
                RegionGeometryStats.district,
            )
        )
    ).all()
    if registry:
        return {r.region_id: (r.province, r.district) for r in registry}
    rows = (
        await db.execute(
            select(
                Observation.region_id, Observation.province, Observation.district
            ).distinct(Observation.region_id)
        )
    ).all()
    return {r.region_id: (r.province, r.district) for r in rows}


async def _upsert(
    db: AsyncSession, model, rows: list[dict[str, Any]], constraint: str
) -> None:
    for start in range(0, len(rows), 300):
        chunk = rows[start : start + 300]
        stmt = pg_insert(model).values(chunk)
        keys = {c.name for c in model.__table__.primary_key.columns}
        update_cols = {col: stmt.excluded[col] for col in chunk[0] if col not in keys}
        await db.execute(
            stmt.on_conflict_do_update(constraint=constraint, set_=update_cols)
        )
    await db.commit()
