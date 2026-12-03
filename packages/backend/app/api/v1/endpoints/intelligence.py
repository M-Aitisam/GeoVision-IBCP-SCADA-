# packages/backend/app/api/v1/endpoints/intelligence.py
"""Intelligence API — hazards, alerts, briefs, lineage, pipeline observability.

Every endpoint reads rows the analytics cascade wrote. None of them compute a
hazard score at request time: scoring is a nightly job whose output is
versioned and auditable, and recomputing it per request would mean the number
on screen could differ from the number that raised an alert.

Read endpoints need a signed-in user. Anything that mutates state — running a
cycle, acknowledging an alert — requires the operator role and is written to
the audit log.
"""
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, require_admin, require_operator
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.intelligence import (
    Alert,
    AuditLog,
    DailyBrief,
    DatasetRegistry,
    DerivedFeature,
    HazardScore,
    MetricBaseline,
    PipelineStageRun,
)
from app.databases.timestampdb.models import IngestionRun, SatelliteObservation, utcnow
from app.db.database import get_db
from app.db.models import User
from app.intelligence import alerts as alert_rules
from app.intelligence import damage as damage_engine
from app.intelligence import baselines as baseline_engine
from app.intelligence import hazards as hazard_engine
from app.intelligence import orchestrator
from app.intelligence import registry_service
from app.intelligence.analytics_service import FEATURE_VERSION
from app.services import built_up as built_up_service
from app.services import flood_extent as flood_extent_service
from app.ingestion.registry import DATASETS

router = APIRouter()

DISCLAIMER = alert_rules.DISCLAIMER


async def _latest_scored_date(db: AsyncSession, hazard: str) -> Optional[date]:
    """Newest cycle that actually produced scores for this hazard.

    Falling back to the newest date with any row would show an
    all-INSUFFICIENT_DATA cycle in preference to an older informative one.
    """
    return await db.scalar(
        select(func.max(HazardScore.reference_date)).where(
            HazardScore.hazard == hazard, HazardScore.score.isnot(None)
        )
    ) or await db.scalar(
        select(func.max(HazardScore.reference_date)).where(HazardScore.hazard == hazard)
    )


# ---------------------------------------------------------------------------
# Phase 25 — dataset catalogue from the registry
# ---------------------------------------------------------------------------


@router.get("/datasets")
async def list_datasets(
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Every configured dataset with its measured runtime state.

    Read from `gv_dataset_registry`, which the cascade keeps current — the
    dashboard does not recompute coverage from the observation table.
    """
    rows = (
        await db.execute(select(DatasetRegistry).order_by(DatasetRegistry.dataset_id))
    ).scalars().all()

    return {
        "status": "success",
        "count": len(rows),
        "datasets": [
            {
                "dataset_id": r.dataset_id,
                "name": r.name,
                "gee_collection": r.gee_collection,
                "satellite": r.satellite,
                "provider": r.provider,
                "spatial_resolution_m": r.spatial_resolution_m,
                "temporal_resolution": r.temporal_resolution,
                "expected_update_days": r.expected_update_days,
                "earliest_observation": _iso(r.earliest_observation),
                "latest_observation": _iso(r.latest_observation),
                "latest_available_at_source": _iso(r.latest_available_date),
                "last_attempted_ingestion": _iso(r.last_attempted_ingestion),
                "last_successful_ingestion": _iso(r.last_successful_ingestion),
                "status": r.status,
                "freshness_state": r.freshness_state,
                "lag_days": r.lag_days,
                "processing_method": r.processing_method,
                "cloud_filter": r.cloud_filter,
                "bands": (r.bands or {}).get("items", []),
                "derived_indices": (r.derived_indices or {}).get("items", []),
                "region_count": r.region_count,
                "record_count": r.record_count,
                "coverage_pct": r.coverage_pct,
                "quality_score": r.quality_score,
                "failure_count": r.failure_count,
                "last_error": r.last_error,
                "metadata": r.extra_metadata,
                "updated_at": _iso(r.updated_at),
            }
            for r in rows
        ],
    }


@router.get("/freshness")
async def freshness(
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Phase 5 — per-dataset lag against what the source has actually published."""
    rows = (await db.execute(select(DatasetRegistry))).scalars().all()
    states = [r.freshness_state for r in rows if r.freshness_state]

    return {
        "status": "success",
        "as_of": datetime.now(timezone.utc).date().isoformat(),
        "overall": (
            registry_service.STALE
            if registry_service.STALE in states
            else registry_service.DELAYED
            if registry_service.DELAYED in states
            else registry_service.FRESH
            if states
            else registry_service.UNAVAILABLE
        ),
        "datasets": [
            {
                "dataset_id": r.dataset_id,
                "state": r.freshness_state,
                "lag_days": r.lag_days,
                "latest_observation": _iso(r.latest_observation),
                "expected_latest": _iso(r.latest_available_date),
                "last_successful_ingestion": _iso(r.last_successful_ingestion),
                "next_expected_update": (r.extra_metadata or {}).get("next_expected_update"),
                "detail": ((r.extra_metadata or {}).get("freshness") or {}).get("detail"),
            }
            for r in rows
        ],
        "states": [
            registry_service.FRESH,
            registry_service.DELAYED,
            registry_service.STALE,
            registry_service.UNAVAILABLE,
        ],
    }


# ---------------------------------------------------------------------------
# Phases 13/20 — hazard scores for the map and ranking
# ---------------------------------------------------------------------------


@router.get("/hazards")
async def list_hazards(
    hazard: str = Query(hazard_engine.HAZARD_MULTI),
    reference_date: Optional[date] = Query(None),
    province: Optional[str] = Query(None),
    min_score: Optional[float] = Query(None, ge=0, le=100),
    level: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Per-region hazard scores for one hazard and cycle."""
    target = reference_date or await _latest_scored_date(db, hazard)
    if target is None:
        return {
            "status": "success",
            "data_source": "no_data",
            "hazard": hazard,
            "reference_date": None,
            "count": 0,
            "regions": [],
            "detail": "no hazard scores have been computed yet",
        }

    stmt = select(HazardScore).where(
        HazardScore.hazard == hazard, HazardScore.reference_date == target
    )
    if min_score is not None:
        stmt = stmt.where(HazardScore.score >= min_score)
    if level:
        stmt = stmt.where(HazardScore.level == level)
    rows = (await db.execute(stmt.order_by(desc(HazardScore.score)))).scalars().all()

    geography = await _region_geography(db)
    if province:
        rows = [r for r in rows if geography.get(r.region_id, {}).get("province") == province]

    return {
        "status": "success",
        "data_source": "timestampdb" if rows else "no_data",
        "hazard": hazard,
        "reference_date": target.isoformat(),
        "count": len(rows),
        "regions": [
            {
                "region_id": r.region_id,
                **geography.get(r.region_id, {}),
                "score": r.score,
                "level": r.level,
                "confidence": r.confidence,
                "primary_driver": r.primary_driver,
                "reason": r.reason,
                "previous_level": r.previous_level,
                "consecutive_periods": r.consecutive_periods,
                "data_quality": r.data_quality,
                "status": r.status,
            }
            for r in rows
        ],
        "levels": {
            "hazard": [b[1] for b in hazard_engine.DROUGHT_BANDS],
            "risk": [b[1] for b in hazard_engine.RISK_BANDS],
        },
        # Module 6 classification, served rather than restated client-side.
        # The bands and the action wording live in app/intelligence/hazards.py;
        # a frontend that hardcoded either would drift from the engine that
        # assigned the level.
        "classification": _risk_classification(),
        "calculation_version": hazard_engine.HAZARD_VERSION,
        "disclaimer": DISCLAIMER,
    }


def _risk_classification() -> dict[str, Any]:
    """The risk bands, their ranges and the action each implies."""
    bands = list(hazard_engine.RISK_BANDS)  # descending by threshold
    entries = []
    for index, (threshold, level) in enumerate(bands):
        upper = 100.0 if index == 0 else bands[index - 1][0] - 1
        entries.append(
            {
                "level": level,
                "min_score": threshold,
                "max_score": upper,
                "recommended_action": hazard_engine.RECOMMENDED_ACTIONS[level],
            }
        )
    return {
        "bands": entries,
        "weights": hazard_engine.MULTI_HAZARD_WEIGHTS,
        "min_components": hazard_engine.MIN_COMPONENTS,
        "note": (
            "Weights are a documented, configurable starting point, not a "
            "published calibration. Missing hazards are excluded and the "
            "remaining weights renormalised, so an unassessed hazard is never "
            "scored as zero."
        ),
    }


# Inputs each hazard is built from, for the coverage view. Order matters only
# for display.
_HAZARD_INPUTS: dict[str, list[tuple[str, str]]] = {
    "drought": [("chirps", "rainfall_mm"), ("mod13q1", "ndvi"), ("mod11a2", "lst_day_c")],
    "crop_stress": [("mod13q1", "ndvi"), ("mod13q1", "evi"), ("chirps", "rainfall_mm"), ("mod11a2", "lst_day_c")],
    "heat_stress": [("mod11a2", "lst_day_c"), ("mod11a2", "lst_night_c")],
    "flood": [("sentinel1", "water_fraction"), ("chirps", "rainfall_mm")],
    "multi_hazard": [],
}


@router.get("/hazard-coverage")
async def hazard_coverage(
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Which hazards can be scored now, which last could, and why not.

    Answers "why are all the alerts heat stress?" from stored facts only: the
    latest cycle, each hazard's latest SCORED cycle, the most common reason a
    district was not scored, the newest observation of every input, and when
    the daily ingestion last succeeded. Nothing is estimated.
    """
    latest_cycle = await db.scalar(select(func.max(HazardScore.reference_date)))

    per_cycle = (
        await db.execute(
            select(
                HazardScore.hazard,
                HazardScore.reference_date,
                func.count(),
                func.count(HazardScore.score),
            )
            .group_by(HazardScore.hazard, HazardScore.reference_date)
        )
    ).all()
    latest_scored: dict[str, tuple[date, int]] = {}
    in_latest: dict[str, tuple[int, int]] = {}
    for hazard, ref, total, scored in per_cycle:
        if scored and (hazard not in latest_scored or ref > latest_scored[hazard][0]):
            latest_scored[hazard] = (ref, scored)
        if ref == latest_cycle:
            in_latest[hazard] = (total, scored)

    reasons: dict[str, list[dict[str, Any]]] = {}
    if latest_cycle is not None:
        rows = (
            await db.execute(
                select(HazardScore.hazard, HazardScore.reason, func.count())
                .where(HazardScore.reference_date == latest_cycle, HazardScore.score.is_(None))
                .group_by(HazardScore.hazard, HazardScore.reason)
                .order_by(func.count().desc())
            )
        ).all()
        for hazard, reason, n in rows:
            reasons.setdefault(hazard, []).append({"reason": reason, "districts": n})

    newest = {
        (d, m): obs
        for d, m, obs in (
            await db.execute(
                select(
                    SatelliteObservation.dataset,
                    SatelliteObservation.metric,
                    func.max(SatelliteObservation.observation_date),
                ).group_by(SatelliteObservation.dataset, SatelliteObservation.metric)
            )
        ).all()
    }
    today = datetime.now(timezone.utc).date()

    def input_state(dataset: str, metric: str) -> dict[str, Any]:
        obs = newest.get((dataset, metric))
        return {
            "dataset": dataset,
            "metric": metric,
            "latest_observation": obs.isoformat() if obs else None,
            "age_days": (today - obs).days if obs else None,
        }

    hazards = []
    for hazard in ("multi_hazard", "drought", "crop_stress", "heat_stress", "flood"):
        last = latest_scored.get(hazard)
        cur = in_latest.get(hazard)
        hazards.append(
            {
                "hazard": hazard,
                "scored_in_latest_cycle": cur[1] if cur else 0,
                "assessed_in_latest_cycle": cur[0] if cur else 0,
                "latest_scored_cycle": last[0].isoformat() if last else None,
                "scored_in_that_cycle": last[1] if last else 0,
                "unscored_reasons": reasons.get(hazard, [])[:3],
                "inputs": [input_state(d, m) for d, m in _HAZARD_INPUTS.get(hazard, [])],
            }
        )

    last_daily_success = await db.scalar(
        select(func.max(IngestionRun.finished_at)).where(
            IngestionRun.mode == "daily", IngestionRun.status == "success"
        )
    )
    last_daily_attempt = await db.scalar(
        select(func.max(IngestionRun.started_at)).where(IngestionRun.mode == "daily")
    )
    return {
        "status": "success",
        "as_of": today.isoformat(),
        "latest_cycle": latest_cycle.isoformat() if latest_cycle else None,
        "hazards": hazards,
        "ingestion": {
            "last_daily_success": last_daily_success.isoformat() if last_daily_success else None,
            "last_daily_attempt": last_daily_attempt.isoformat() if last_daily_attempt else None,
        },
        "freshness_window_days": 32,
    }


@router.get("/hazards/{region_id}")
async def region_hazards(
    region_id: str,
    reference_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Phase 14 — every hazard for one region, with full contributor breakdown.

    This is the "why is this region at risk?" answer: each score's inputs,
    their weights and their signed contributions, ranked by influence.
    """
    # The newest cycle that scored ANY hazard for this region. Using the newest
    # multi-hazard cycle instead showed an all-unscored cycle for a district
    # whose heat-stress alert came from an earlier, scored one.
    target = reference_date or await db.scalar(
        select(func.max(HazardScore.reference_date)).where(
            HazardScore.region_id == region_id, HazardScore.score.isnot(None)
        )
    ) or await _latest_scored_date(db, hazard_engine.HAZARD_MULTI)
    if target is None:
        return {"status": "success", "data_source": "no_data", "region_id": region_id, "hazards": []}

    rows = (
        await db.execute(
            select(HazardScore).where(
                HazardScore.region_id == region_id,
                HazardScore.reference_date == target,
            )
        )
    ).scalars().all()

    features = (
        await db.execute(
            select(DerivedFeature).where(
                DerivedFeature.region_id == region_id,
                DerivedFeature.reference_date == target,
            )
        )
    ).scalars().all()

    geography = await _region_geography(db)

    return {
        "status": "success",
        "data_source": "timestampdb" if rows else "no_data",
        "region_id": region_id,
        "region": geography.get(region_id, {}),
        "reference_date": target.isoformat(),
        "hazards": [
            {
                "hazard": r.hazard,
                "score": r.score,
                "level": r.level,
                "confidence": r.confidence,
                "primary_driver": r.primary_driver,
                "reason": r.reason,
                "status": r.status,
                # Ranked by contribution so the answer leads with what drove it.
                "contributors": sorted(
                    (r.contributors or {}).get("items", []),
                    key=lambda c: c.get("contribution") or 0,
                    reverse=True,
                ),
                "previous_level": r.previous_level,
                "consecutive_periods": r.consecutive_periods,
                "calculation_version": r.calculation_version,
            }
            for r in rows
        ],
        "features": [_feature_json(f) for f in features],
        "classification": "satellite-derived analytical indicator",
        "is_official_warning": False,
        "disclaimer": DISCLAIMER,
    }


@router.get("/hazards/{region_id}/history")
async def region_hazard_history(
    region_id: str,
    hazard: str = Query(hazard_engine.HAZARD_MULTI),
    limit: int = Query(24, ge=1, le=120),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Stored scores for one region and hazard across past cycles, oldest first.

    Read straight from the rows each analytics cycle wrote — nothing is
    interpolated, and a cycle that could not score the region keeps its null
    score and INSUFFICIENT_DATA level. ``direction`` compares the two most
    recent *scored* cycles and is null when fewer than two exist.
    """
    rows = (
        await db.execute(
            select(
                HazardScore.reference_date,
                HazardScore.score,
                HazardScore.level,
                HazardScore.confidence,
            )
            .where(HazardScore.region_id == region_id, HazardScore.hazard == hazard)
            .order_by(desc(HazardScore.reference_date))
            .limit(limit)
        )
    ).all()
    points = [
        {
            "reference_date": r.reference_date.isoformat(),
            "score": r.score,
            "level": r.level,
            "confidence": r.confidence,
        }
        for r in reversed(rows)
    ]
    scored = [p for p in points if p["score"] is not None]
    direction = None
    delta = None
    if len(scored) >= 2:
        delta = round(scored[-1]["score"] - scored[-2]["score"], 1)
        # Same 5-point noise floor the "what changed" comparison uses
        # (analytics_service: |delta| >= 5 is reported as movement).
        direction = "increasing" if delta >= 5 else "decreasing" if delta <= -5 else "stable"
    return {
        "status": "success",
        "data_source": "timestampdb" if points else "no_data",
        "region_id": region_id,
        "hazard": hazard,
        "count": len(points),
        "scored_count": len(scored),
        "direction": direction,
        "delta": delta,
        "points": points,
        "detail": None if scored else "no scored cycle for this region and hazard",
    }


# ---------------------------------------------------------------------------
# Phase 18 — alerts
# ---------------------------------------------------------------------------


@router.get("/alerts")
async def list_alerts(
    status: str = Query("active"),
    hazard: Optional[str] = Query(None),
    severity: Optional[str] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Satellite-derived early-warning indicators. NOT official warnings."""
    stmt = select(Alert)
    if status != "all":
        stmt = stmt.where(Alert.status == status)
    if hazard:
        stmt = stmt.where(Alert.hazard == hazard)
    if severity:
        stmt = stmt.where(Alert.severity == severity)

    rows = (
        await db.execute(stmt.order_by(desc(Alert.reference_date), desc(Alert.score)).limit(limit))
    ).scalars().all()

    counts = {
        r[0]: r[1]
        for r in (
            await db.execute(
                select(Alert.severity, func.count())
                .where(Alert.status == alert_rules.STATUS_ACTIVE)
                .group_by(Alert.severity)
            )
        ).all()
    }

    return {
        "status": "success",
        "count": len(rows),
        "active_by_severity": counts,
        "alerts": [_alert_json(a) for a in rows],
        "severities": list(alert_rules.SEVERITY_RANK),
        "disclaimer": DISCLAIMER,
    }


class AcknowledgeRequest(BaseModel):
    note: Optional[str] = Field(default=None, max_length=500)


@router.post("/alerts/{alert_id}/acknowledge")
async def acknowledge_alert(
    alert_id: str,
    request: AcknowledgeRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Mark an alert as seen by an operator. Audited."""
    alert = await db.scalar(select(Alert).where(Alert.alert_id == alert_id))
    if alert is None:
        raise HTTPException(status_code=404, detail=f"no alert {alert_id!r}")

    alert.acknowledged_at = utcnow()
    alert.acknowledged_by = user.username
    alert.updated_at = utcnow()

    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="alert.acknowledge",
            entity_type="alert",
            entity_id=alert_id,
            detail={"note": request.note, "severity": alert.severity},
        )
    )
    await db.commit()
    return {"status": "success", "alert": _alert_json(alert)}


# ---------------------------------------------------------------------------
# Audit log (F7 admin)
# ---------------------------------------------------------------------------


@router.get("/flood/extent")
async def flood_extent(
    region_id: Optional[str] = Query(None),
    province: Optional[str] = Query(None),
    start: Optional[date] = Query(None, description="history: earliest observation date"),
    end: Optional[date] = Query(None, description="history: latest observation date"),
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Module 9.3 — where the newly inundated area is, as GeoJSON.

    Without `start`/`end` this is the CURRENT picture: each district's most
    recent extent. With them it is the history in that range, every stored
    observation. Distinct from `GET /hazards?hazard=flood`, which says how bad
    it is per district; these polygons say where.
    """
    geography = await _region_geography(db)
    region_ids = None
    if province:
        wanted = province.strip().lower()
        region_ids = [r for r, g in geography.items() if (g.get("province") or "").lower() == wanted]

    history = start is not None or end is not None
    rows = await flood_extent_service.latest_extents(
        db,
        limit=limit,
        region_id=region_id,
        region_ids=region_ids,
        start=start,
        end=end,
        latest_per_region=not history,
    )
    if not rows:
        return {
            "status": "success",
            "data_source": "no_data",
            "mode": "history" if history else "current",
            "count": 0,
            "regions": [],
            "features": [],
            "geojson": {"type": "FeatureCollection", "features": []},
            "detail": (
                "no flood extent has been computed. Run POST /intelligence/flood/extent "
                "for flagged districts, or with region_id for chosen districts, or "
                "`python -m app.ingestion.cli flood-extent`."
            ),
        }

    features: list[dict[str, Any]] = []
    for row in rows:
        for feature in ((row.geometry or {}).get("features") or []):
            properties = dict(feature.get("properties") or {})
            properties.update(
                {
                    "region_id": row.region_id,
                    **geography.get(row.region_id, {}),
                    "observation_date": row.observation_date.isoformat(),
                    "severity": row.severity,
                    "event_id": row.event_id,
                    "kind": "new_inundation" if row.calculation_version != "fx1" else "all_water",
                }
            )
            features.append(
                {"type": "Feature", "geometry": feature.get("geometry"), "properties": properties}
            )

    newest = rows[0]
    return {
        "status": "success",
        "data_source": "timestampdb",
        "mode": "history" if history else "current",
        "count": len(features),
        "regions": [_extent_summary(row, geography) for row in rows],
        "geojson": {"type": "FeatureCollection", "features": features},
        "provenance": {
            "threshold_db": newest.threshold_db,
            "max_slope_degrees": newest.max_slope_degrees,
            "simplify_metres": newest.simplify_metres,
            "source": newest.source,
            "calculation_version": newest.calculation_version,
            "speckle_filter_m": flood_extent_service.SPECKLE_RADIUS_M,
            "low_lying_rule": (
                f"within {flood_extent_service.LOW_LYING_RELATIVE_M:g} m of the lowest "
                f"SRTM ground within {flood_extent_service.LOW_LYING_RADIUS_M:g} m"
            ),
            "jrc_permanent_occurrence_pct": flood_extent_service.JRC_PERMANENT_OCCURRENCE_PCT,
            "min_backscatter_drop_db": flood_extent_service.MIN_BACKSCATTER_DROP_DB,
            "min_cluster_pixels": flood_extent_service.MIN_CLUSTER_PIXELS,
            "note": (
                "Polygons are NEW inundation: Sentinel-1 water (VV below the "
                "threshold on flat ground) during the event window that was dry in "
                "the pre-flood reference. From fx3 the pixel must also be outside "
                "JRC permanent water and have darkened by the stated dB margin, and "
                "specks below the minimum mapping unit are removed. Permanent water "
                "is reported as an area, not drawn. Low-lying ground and cropland "
                "are context, not flood evidence: on cropland in June-August, paddy "
                "irrigation can look like flooding to radar. Rows with "
                "calculation_version fx1 predate change detection and show all "
                "standing water."
            ),
        },
        "disclaimer": DISCLAIMER,
    }


def _summary_value(row: Any, key: str) -> Any:
    """A figure from the summary stored with an extent's polygons (fx3+)."""
    geometry = row.geometry if isinstance(row.geometry, dict) else {}
    return (geometry.get("summary") or {}).get(key)


def _extent_summary(row: Any, geography: dict[str, dict[str, Any]]) -> dict[str, Any]:
    return {
        "region_id": row.region_id,
        **geography.get(row.region_id, {}),
        "observation_date": row.observation_date.isoformat(),
        "status": row.status,
        "severity": row.severity,
        "event_id": row.event_id,
        "window_start": row.window_start.isoformat() if row.window_start else None,
        "pre_window_start": row.pre_window_start.isoformat() if row.pre_window_start else None,
        "pre_window_end": row.pre_window_end.isoformat() if row.pre_window_end else None,
        "pre_scene_count": row.pre_scene_count,
        "during_scene_count": row.during_scene_count,
        "water_area_km2": row.water_area_km2,
        "permanent_water_area_km2": row.permanent_water_area_km2,
        "inundation_area_km2": row.inundation_area_km2,
        "new_water_area_km2": row.new_water_area_km2,
        "low_lying_area_km2": row.low_lying_area_km2,
        "inundation_low_lying_km2": row.inundation_low_lying_km2,
        # fx3+: share of the new water on cropland, kept with the polygons.
        # Paddy irrigation looks like flood to SAR; this is the caveat.
        "inundation_cropland_km2": _summary_value(row, "inundation_cropland_km2"),
        # fx4+: new water that recurs in the same season (paddy-like), and the
        # part whose recurrence could not be judged.
        "inundation_seasonal_km2": _summary_value(row, "inundation_seasonal_km2"),
        "inundation_seasonal_cropland_km2": _summary_value(row, "inundation_seasonal_cropland_km2"),
        "inundation_recurrence_unknown_km2": _summary_value(row, "inundation_recurrence_unknown_km2"),
        "polygon_count": row.polygon_count,
        "calculation_version": row.calculation_version,
    }


@router.get("/flood/extent/{region_id}/progression")
async def flood_progression(
    region_id: str,
    limit: int = Query(60, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Module 9.3 — one district's flood over time.

    Pre-flood reference → initial inundation → expanding → peak → receding,
    from the stored extents only. Nothing is interpolated between
    observations; an observation that could not be assessed is 'unavailable'.
    """
    points = await flood_extent_service.region_progression(db, region_id, limit=limit)
    geography = await _region_geography(db)

    def iso(value: Any) -> Any:
        return value.isoformat() if isinstance(value, date) else value

    first = points[0] if points else None
    return {
        "status": "success",
        "region_id": region_id,
        **geography.get(region_id, {}),
        "count": len(points),
        "pre_flood_reference": (
            {
                "start": iso(first["pre_window_start"]),
                "end": iso(first["pre_window_end"]),
                "permanent_water_area_km2": first["permanent_water_area_km2"],
            }
            if first and first.get("pre_window_start")
            else None
        ),
        "points": [{k: iso(v) for k, v in p.items()} for p in points],
        "min_inundation_km2": flood_extent_service.MIN_INUNDATION_KM2,
        "detail": None if points else "no flood extent stored for this district",
    }


@router.post("/flood/extent", status_code=202)
async def vectorise_flood_extent(
    reference_date: Optional[date] = Query(None),
    window_days: int = Query(12, ge=1, le=60),
    pre_window_days: int = Query(flood_extent_service.PRE_FLOOD_WINDOW_DAYS, ge=6, le=120),
    region_id: Optional[list[str]] = Query(
        None,
        description=(
            "Districts to assess regardless of the flood engine's flags "
            "(repeatable). Omit to assess the districts the engine flagged."
        ),
    ),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Detect new inundation (pre-flood vs during-flood). Operators only.

    Opt-in rather than part of every cycle because change detection is
    materially more expensive per scene than reducing to a mean. Without
    `region_id` it runs for the districts the flood engine flagged at
    `reference_date`; with it, for the named districts. The same logic runs
    from `python -m app.ingestion.cli flood-extent`.
    """
    try:
        result = await flood_extent_service.detect_for_date(
            db,
            reference_date=reference_date,
            window_days=window_days,
            pre_window_days=pre_window_days,
            region_ids=region_id,
        )
    except flood_extent_service.NoTargets as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except flood_extent_service.UnknownRegions as exc:
        raise HTTPException(
            status_code=404, detail=f"unknown region_id: {', '.join(exc.region_ids)}"
        ) from exc
    except flood_extent_service.ExtentUnavailable as exc:
        # Earth Engine failing is a 503, not a 500: an upstream dependency
        # being unavailable, which the caller may usefully retry.
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    if result.get("regions_requested"):
        db.add(
            AuditLog(
                actor=user.username,
                actor_role=user.role,
                action="flood.extent_vectorised",
                entity_type="flood_extent",
                entity_id=result["reference_date"],
                detail=result,
            )
        )
        await db.commit()
    return {"status": "success", **result}


@router.get("/damage")
async def building_damage(
    reference_date: Optional[date] = Query(None),
    province: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Module 5 — area-level building damage per district, plus the totals.

    `GET /hazards?hazard=building_damage` returns the same scores in the shape
    every hazard uses. This adds what is specific to damage: built-up and
    damaged areas in km², damage density, and the explicit nulls for building
    counts and affected population with the reason each is unavailable.

    Nothing here is a building count. The unit of assessment is area, stated in
    every payload, because Sentinel-1 GRD cannot support a per-building verdict.
    """
    target = reference_date or await _latest_scored_date(db, "building_damage")
    if target is None:
        return {
            "status": "success",
            "data_source": "no_data",
            "reference_date": None,
            "count": 0,
            "regions": [],
            "detail": (
                "no damage assessment has been computed. It needs Sentinel-1 "
                "passes on both sides of an event date and a stored built-up "
                "fraction per district."
            ),
        }

    rows = (
        await db.execute(
            select(HazardScore)
            .where(
                HazardScore.hazard == "building_damage",
                HazardScore.reference_date == target,
            )
            .order_by(desc(HazardScore.score))
        )
    ).scalars().all()

    geography = await _region_geography(db)
    if province:
        rows = [
            r for r in rows
            if geography.get(r.region_id, {}).get("province") == province
        ]

    regions: list[dict[str, Any]] = []
    totals = {
        "built_up_area_km2": 0.0,
        "damaged_area_km2": 0.0,
        "destroyed_equivalent_area_km2": 0.0,
        "partial_damage_area_km2": 0.0,
        "safe_area_km2": 0.0,
    }
    by_level: dict[str, int] = {}

    for row in rows:
        assessment = ((row.contributors or {}).get("assessment") or {})
        by_level[row.level] = by_level.get(row.level, 0) + 1
        for key in totals:
            value = assessment.get(key)
            if isinstance(value, (int, float)):
                totals[key] += value
        regions.append(
            {
                "region_id": row.region_id,
                **geography.get(row.region_id, {}),
                "level": row.level,
                "damage_index": row.score,
                "confidence": row.confidence,
                "change_db": assessment.get("change_db"),
                "built_up_area_km2": assessment.get("built_up_area_km2"),
                "damaged_area_km2": assessment.get("damaged_area_km2"),
                "damage_density": assessment.get("damage_density"),
                "pre_event_date": assessment.get("pre_event_date"),
                "post_event_date": assessment.get("post_event_date"),
                "reason": row.reason,
                "status": row.status,
            }
        )

    return {
        "status": "success",
        "data_source": "timestampdb" if rows else "no_data",
        "reference_date": target.isoformat(),
        "count": len(regions),
        "unit_of_assessment": "area",
        "levels": list(damage_engine.DAMAGE_LEVELS),
        "districts_by_level": by_level,
        "totals": {k: round(v, 3) for k, v in totals.items()},
        "regions": regions,
        "building_counts": None,
        "building_counts_unavailable_reason": (
            "Counts of destroyed, partially damaged and safe buildings require "
            "ingested building footprints (Google Open Buildings or Microsoft "
            "Building Footprints). None are stored."
        ),
        "affected_population": None,
        "affected_population_unavailable_reason": (
            "No authoritative population raster (WorldPop, GHS-POP or GPWv4) is "
            "ingested, so an affected-population estimate cannot be produced "
            "without inventing it."
        ),
        "parameters": damage_engine.DEFAULT_PARAMETERS.__dict__,
        "limitations": [
            "Area-level index over built-up surface, not a per-building "
            "classification.",
            "Sentinel-1 GRD amplitude change is a weaker damage proxy than "
            "InSAR coherence change, which requires SLC products this project "
            "does not ingest.",
        ],
        "calculation_version": damage_engine.DAMAGE_VERSION,
        "disclaimer": DISCLAIMER,
    }


@router.post("/built-up/sync", status_code=202)
async def sync_built_up_surface(
    epoch: int = Query(built_up_service.DEFAULT_EPOCH, ge=1975, le=2020),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Refresh built-up surface per district from GHSL. Operators only.

    Damage assessment cannot run without this: a backscatter change over a
    district says nothing about buildings unless the built-up area is known.
    GHSL publishes at five-year epochs, so this is run when a new epoch lands,
    not on the ingestion cadence.
    """
    try:
        result = await built_up_service.sync_built_up(db, epoch=epoch)
    except built_up_service.BuiltUpUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="built_up.sync",
            entity_type="region_geometry_stats",
            entity_id=str(epoch),
            detail=result.to_json(),
        )
    )
    await db.commit()
    return {"status": "success", **result.to_json()}


@router.get("/audit-logs")
async def list_audit_logs(
    actor: Optional[str] = Query(None, description="Exact username"),
    action: Optional[str] = Query(None, description="Prefix, e.g. 'alert.'"),
    entity_type: Optional[str] = Query(None),
    entity_id: Optional[str] = Query(None),
    outcome: Optional[str] = Query(None),
    since: Optional[date] = Query(None),
    until: Optional[date] = Query(None),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    _admin: User = Depends(require_admin),
):
    """The recorded operator and system actions, newest first.

    `gv_audit_logs` has been written since Phase 28 but never served, so the
    admin panel had no audit viewer. This is a read endpoint over rows that
    already exist — it adds no new recording and changes no behaviour.

    Administrators only, not operators: the log names who did what, and an
    operator being able to read their colleagues' actions is a different
    decision from being able to run a pipeline.

    `total` is returned alongside the page so the UI can page honestly rather
    than guessing whether a full page means there is more.
    """
    filters = []
    if actor:
        filters.append(AuditLog.actor == actor)
    if action:
        # Prefix match: actions are namespaced ("alert.acknowledge",
        # "analytics.run_cycle"), so a prefix is how you ask for a whole family.
        filters.append(AuditLog.action.startswith(action))
    if entity_type:
        filters.append(AuditLog.entity_type == entity_type)
    if entity_id:
        filters.append(AuditLog.entity_id == entity_id)
    if outcome:
        filters.append(AuditLog.outcome == outcome)
    if since:
        filters.append(
            AuditLog.occurred_at
            >= datetime.combine(since, datetime.min.time(), tzinfo=timezone.utc)
        )
    if until:
        # Inclusive of the whole `until` day, which is what a date range means to
        # the person typing it.
        filters.append(
            AuditLog.occurred_at
            < datetime.combine(until, datetime.min.time(), tzinfo=timezone.utc)
            + timedelta(days=1)
        )

    total = await db.scalar(select(func.count()).select_from(AuditLog).where(*filters))

    rows = (
        await db.execute(
            select(AuditLog)
            .where(*filters)
            .order_by(desc(AuditLog.occurred_at), desc(AuditLog.id))
            .limit(limit)
            .offset(offset)
        )
    ).scalars().all()

    # Distinct values actually present, so the UI's filter dropdowns offer what
    # exists rather than a hardcoded list that drifts from the data.
    actions = (
        await db.execute(select(AuditLog.action).distinct().order_by(AuditLog.action))
    ).scalars().all()
    actors = (
        await db.execute(
            select(AuditLog.actor)
            .where(AuditLog.actor.isnot(None))
            .distinct()
            .order_by(AuditLog.actor)
        )
    ).scalars().all()

    return {
        "status": "success",
        "count": len(rows),
        "total": total or 0,
        "limit": limit,
        "offset": offset,
        "actions": list(actions),
        "actors": list(actors),
        "entries": [
            {
                "id": r.id,
                "occurred_at": _iso(r.occurred_at),
                "actor": r.actor,
                "actor_role": r.actor_role,
                "action": r.action,
                "entity_type": r.entity_type,
                "entity_id": r.entity_id,
                "outcome": r.outcome,
                "detail": r.detail,
            }
            for r in rows
        ],
    }


# ---------------------------------------------------------------------------
# Phases 19/21 — daily brief and what changed
# ---------------------------------------------------------------------------


@router.get("/brief")
async def get_brief(
    brief_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Phase 19 — the stored situation summary for a day.

    Stored rather than regenerated: a brief is a record of what the system
    believed on that date, and rebuilding it against newer data would quietly
    rewrite history.
    """
    if brief_date is None:
        brief_date = await db.scalar(select(func.max(DailyBrief.brief_date)))
    if brief_date is None:
        return {
            "status": "success",
            "data_source": "no_data",
            "brief": None,
            "detail": "no brief has been generated yet",
        }

    row = await db.scalar(select(DailyBrief).where(DailyBrief.brief_date == brief_date))
    if row is None:
        raise HTTPException(status_code=404, detail=f"no brief for {brief_date}")

    return {
        "status": "success",
        "data_source": "timestampdb",
        "brief": {
            "brief_date": row.brief_date.isoformat(),
            "generated_at": _iso(row.generated_at),
            "headline": row.headline,
            "summary": row.summary,
            "active_alerts": row.active_alerts,
            "new_alerts": row.new_alerts,
            "critical_regions": row.critical_regions,
            "deteriorating_regions": row.deteriorating_regions,
            "improving_regions": row.improving_regions,
            "datasets_healthy": row.datasets_healthy,
            "datasets_degraded": row.datasets_degraded,
            "top_risk_regions": (row.top_risk_regions or {}).get("items", []),
            "changes": row.changes,
            "data_health": row.data_health,
            "calculation_version": row.calculation_version,
        },
        "disclaimer": DISCLAIMER,
    }


@router.get("/changes")
async def what_changed(
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Phase 21 — significant movement since the previous scored cycle."""
    latest = await db.scalar(select(func.max(DailyBrief.brief_date)))
    if latest is None:
        return {"status": "success", "data_source": "no_data", "changes": None}

    row = await db.scalar(select(DailyBrief).where(DailyBrief.brief_date == latest))
    changes = (row.changes or {}) if row else {}
    geography = await _region_geography(db)

    def decorate(items):
        return [{**item, **geography.get(item.get("region_id"), {})} for item in items or []]

    return {
        "status": "success",
        "data_source": "timestampdb",
        "reference_date": latest.isoformat(),
        "previous_date": changes.get("previous_date"),
        "deteriorating": decorate(changes.get("deteriorating")),
        "improving": decorate(changes.get("improving")),
        "new_alerts": row.new_alerts if row else 0,
        "datasets_degraded": row.datasets_degraded if row else 0,
        "note": changes.get("note"),
    }


# ---------------------------------------------------------------------------
# Phase 23 — pipeline observability
# ---------------------------------------------------------------------------


@router.get("/pipeline")
async def pipeline_status(
    limit: int = Query(5, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Recent analytics cycles, stage by stage.

    Rendered as the pipeline page. These are rows the orchestrator actually
    wrote, so the diagram reflects what executed rather than what was intended.
    """
    recent_runs = (
        await db.execute(
            select(PipelineStageRun.run_id, func.max(PipelineStageRun.started_at).label("started"))
            .group_by(PipelineStageRun.run_id)
            .order_by(desc("started"))
            .limit(limit)
        )
    ).all()
    run_ids = [r.run_id for r in recent_runs]

    stages = []
    if run_ids:
        stages = (
            await db.execute(
                select(PipelineStageRun)
                .where(PipelineStageRun.run_id.in_(run_ids))
                .order_by(desc(PipelineStageRun.started_at), PipelineStageRun.sequence)
            )
        ).scalars().all()

    by_run: dict[str, list[dict[str, Any]]] = {}
    for stage in stages:
        by_run.setdefault(stage.run_id, []).append(
            {
                "stage": stage.stage,
                "sequence": stage.sequence,
                "status": stage.status,
                "started_at": _iso(stage.started_at),
                "finished_at": _iso(stage.finished_at),
                "duration_ms": stage.duration_ms,
                "records_in": stage.records_in,
                "records_out": stage.records_out,
                "records_rejected": stage.records_rejected,
                "error": stage.error,
                "details": stage.details,
            }
        )

    return {
        "status": "success",
        "stage_order": list(orchestrator.STAGE_ORDER),
        "dependencies": {k: list(v) for k, v in orchestrator.DEPENDENCIES.items()},
        "runs": [
            {
                "run_id": run_id,
                "stages": sorted(by_run.get(run_id, []), key=lambda s: s["sequence"]),
                "status": _run_status(by_run.get(run_id, [])),
            }
            for run_id in run_ids
        ],
    }


class RunCycleRequest(BaseModel):
    reference_date: Optional[date] = None
    only: Optional[list[str]] = None
    resume_run_id: Optional[str] = None


@router.post("/run-cycle", status_code=202)
async def run_cycle(
    request: RunCycleRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Phase 32 — run the analytics cascade now.

    Safe to expose over HTTP, unlike ingestion: this reads and writes the
    database only, takes tens of seconds rather than hours, and every stage is
    an idempotent upsert. It never contacts Earth Engine.
    """
    result = await orchestrator.run_cycle(
        db,
        reference_date=request.reference_date,
        run_id=request.resume_run_id,
        only=request.only,
        resume=bool(request.resume_run_id),
    )
    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="analytics.run_cycle",
            entity_type="analytics_run",
            entity_id=result.run_id,
            outcome=result.status,
            detail={"stages": [s["stage"] for s in result.stages]},
        )
    )
    await db.commit()
    return {"status": "accepted", **result.to_json()}


# ---------------------------------------------------------------------------
# Phase 6 — data lineage
# ---------------------------------------------------------------------------


@router.get("/lineage")
async def lineage(
    region_id: str = Query(...),
    metric: str = Query(...),
    reference_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Full provenance for one displayed figure.

    Walks the chain backwards: the dashboard metric, the derived feature that
    produced it, the observations behind that, the dataset and GEE collection
    they came from, and the processing applied at each step.

    Assembled on demand rather than stored. A lineage row per displayed metric
    would duplicate what the registry and observation tables already record,
    and duplicated provenance is provenance that can disagree with itself.
    """
    feature_stmt = select(DerivedFeature).where(
        DerivedFeature.region_id == region_id,
        DerivedFeature.metric == metric,
        DerivedFeature.calculation_version == FEATURE_VERSION,
    )
    if reference_date:
        feature_stmt = feature_stmt.where(DerivedFeature.reference_date == reference_date)
    feature = (
        await db.execute(feature_stmt.order_by(desc(DerivedFeature.reference_date)).limit(1))
    ).scalars().first()

    if feature is None:
        return {
            "status": "success",
            "data_source": "no_data",
            "region_id": region_id,
            "metric": metric,
            "detail": "no derived feature stored for this region and metric",
        }

    registry = await db.scalar(
        select(DatasetRegistry).where(DatasetRegistry.dataset_id == feature.dataset)
    )
    config = DATASETS.get(feature.dataset)

    observations = (
        await db.execute(
            select(SatelliteObservation)
            .where(
                SatelliteObservation.region_id == region_id,
                SatelliteObservation.metric == metric,
                SatelliteObservation.dataset == feature.dataset,
                SatelliteObservation.value.isnot(None),
            )
            .order_by(desc(SatelliteObservation.observation_date))
            .limit(5)
        )
    ).scalars().all()

    baseline = await baseline_engine.load_baseline(
        db, region_id=region_id, metric=metric, reference=feature.reference_date
    )

    return {
        "status": "success",
        "data_source": "timestampdb",
        "metric": metric,
        "region_id": region_id,
        "value": feature.current_value,
        "observation_date": _iso(feature.observation_date),
        # The chain, in the order a reader would ask about it.
        "chain": [
            {
                "step": "dashboard_metric",
                "detail": f"{metric} for region {region_id}",
                "value": feature.current_value,
            },
            {
                "step": "derived_feature",
                "detail": (
                    f"windowed regional aggregate over {feature.observation_count} "
                    f"observation(s), reference {feature.reference_date}"
                ),
                "calculation_version": feature.calculation_version,
                "computed_at": _iso(feature.computed_at),
            },
            {
                "step": "baseline",
                "detail": (
                    f"{baseline.sample_years} year(s) of history, "
                    f"{'sufficient' if baseline.is_sufficient else 'BELOW minimum'}"
                    if baseline
                    else "no baseline stored for this period"
                ),
                "calculation_version": baseline.calculation_version if baseline else None,
            },
            {
                "step": "observations",
                "detail": f"{len(observations)} most recent source observation(s)",
                "items": [
                    {
                        "observation_date": _iso(o.observation_date),
                        "observation_timestamp": _iso(o.observation_timestamp),
                        "ingested_at": _iso(o.ingested_at),
                        "value": o.value,
                        "unit": o.unit,
                        "source_image_id": o.source_image_id,
                        "cloud_percentage": o.cloud_percentage,
                        "pixel_count": o.pixel_count,
                        "quality_score": o.quality_score,
                        "quality_status": o.quality_status,
                        "quality_reason": o.quality_reason,
                    }
                    for o in observations
                ],
            },
            {
                "step": "dataset",
                "detail": registry.name if registry else feature.dataset,
                "dataset_id": feature.dataset,
                "gee_collection": registry.gee_collection if registry else (
                    config.asset_id if config else None
                ),
                "provider": registry.provider if registry else None,
                "spatial_resolution_m": registry.spatial_resolution_m if registry else None,
                "temporal_resolution": registry.temporal_resolution if registry else None,
            },
            {
                "step": "processing",
                "detail": registry.processing_method if registry else None,
                "cloud_filter": registry.cloud_filter if registry else None,
            },
        ],
        "quality": {
            "feature_quality_score": feature.quality_score,
            "status": feature.status,
        },
    }


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


async def _region_geography(db: AsyncSession) -> dict[str, dict[str, Any]]:
    """region_id -> {name, province, district}.

    Read from the 119-row region registry, which holds the same names as the
    observation store (verified 2026-09-22). DISTINCT ON over ~1M observations
    took ~100 s and made every hazard request time out. The observation store
    remains the fallback while the registry is empty.
    """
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
        return {
            r.region_id: {
                "province": r.province,
                "district": r.district,
                "tehsil": None,
                "name": r.district or r.region_id,
            }
            for r in registry
        }
    rows = (
        await db.execute(
            select(
                SatelliteObservation.region_id,
                SatelliteObservation.province,
                SatelliteObservation.district,
                SatelliteObservation.tehsil,
            ).distinct(SatelliteObservation.region_id)
        )
    ).all()
    return {
        r.region_id: {
            "province": r.province,
            "district": r.district,
            "tehsil": r.tehsil,
            "name": r.tehsil or r.district or r.region_id,
        }
        for r in rows
    }


def _alert_json(a: Alert) -> dict[str, Any]:
    return {
        "alert_id": a.alert_id,
        "hazard": a.hazard,
        "region_id": a.region_id,
        "region_name": a.region_name,
        "province": a.province,
        "district": a.district,
        "severity": a.severity,
        "previous_severity": a.previous_severity,
        "status": a.status,
        "score": a.score,
        "confidence": a.confidence,
        "reason": a.reason,
        "rule_id": a.rule_id,
        "evidence": a.evidence,
        "occurrence_count": a.occurrence_count,
        "escalation_count": a.escalation_count,
        "first_detected": _iso(a.first_detected),
        "reference_date": _iso(a.reference_date),
        "created_at": _iso(a.created_at),
        "updated_at": _iso(a.updated_at),
        "expires_at": _iso(a.expires_at),
        "acknowledged_at": _iso(a.acknowledged_at),
        "acknowledged_by": a.acknowledged_by,
        # The hazard event this alert was raised for, when the event engine
        # linked one; lets the client go alert → event without a second lookup.
        "event_id": a.event_id,
        "classification": "satellite-derived analytical indicator",
        "is_official_warning": False,
    }


def _feature_json(f: DerivedFeature) -> dict[str, Any]:
    return {
        "metric": f.metric,
        "dataset": f.dataset,
        "current_value": f.current_value,
        "observation_date": _iso(f.observation_date),
        "change_7d_pct": f.change_7d_pct,
        "change_30d_pct": f.change_30d_pct,
        "change_yoy_pct": f.change_yoy_pct,
        "baseline_value": f.baseline_value,
        "baseline_years": f.baseline_years,
        "seasonal_anomaly": f.seasonal_anomaly,
        "z_score": f.z_score,
        "percentile": f.percentile,
        "trend_direction": f.trend_direction,
        "quality_score": f.quality_score,
        "status": f.status,
    }


def _run_status(stages: list[dict[str, Any]]) -> str:
    if not stages:
        return "unknown"
    statuses = {s["status"] for s in stages}
    if "failed" in statuses:
        return "partial" if {"success", "partial"} & statuses else "failed"
    if "partial" in statuses:
        return "partial"
    return "success"


def _iso(value) -> Optional[str]:
    return value.isoformat() if value is not None else None
