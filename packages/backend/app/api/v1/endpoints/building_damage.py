# packages/backend/app/api/v1/endpoints/building_damage.py
"""Module 9.5 — building-level damage API (mounted at /intelligence/damage/buildings).

Reads only persisted results: nothing here touches Earth Engine except
POST /assess, which is operator-only. The area-level index at
GET /intelligence/damage (Module 5) is unchanged; districts with a recent
building-level assessment feed the same `building_damage` hazard score the
risk index and alerts read (see event_service.assess_building_damage).
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, require_operator
from app.databases.timestampdb.events import (
    BuildingDamage,
    DamageAssessment,
    FloodExtent,
    RegionGeometryStats,
)
from app.db.database import get_db
from app.db.models import User
from app.intelligence import building_damage as engine
from app.services import building_damage as service

router = APIRouter()

CLASS_QUERY = Query(
    None,
    description="DESTROYED | PARTIAL | SAFE | INSUFFICIENT_DATA (repeatable)",
)

TEHSIL_NOTE = (
    "Tehsil aggregation is unavailable: the project's administrative boundaries "
    "are FAO GAUL level 2 (district). Buildings carry a tehsil only when tehsil "
    "boundaries are configured (GEE_ROI_GEOJSON_PATH)."
)

METHODOLOGY = {
    "change": "|σ⁰_post − σ⁰_pre| / σ⁰_pre × 100 on linear intensity (VV), footprint mean",
    "classes": "> destroyed_change_pct → DESTROYED; ≥ partial_change_pct → PARTIAL; else SAFE",
    "damage_density": "(DESTROYED + PARTIAL) / assessed × 100",
    "damage_index": "(DESTROYED + 0.5 × PARTIAL) / assessed × 100 (Module 9.6 indicator)",
    "insufficient_data": (
        "too few pixels, missing/invalid SAR, or still under water post-flood — never SAFE"
    ),
}


def _classes(values: Optional[list[str]]) -> Optional[list[str]]:
    if not values:
        return None
    upper = [v.strip().upper() for v in values if v and v.strip()]
    bad = [v for v in upper if v not in engine.ALL_STATES]
    if bad:
        raise HTTPException(status_code=422, detail=f"unknown classification: {', '.join(bad)}")
    return upper


def _iso(value: Any) -> Any:
    return value.isoformat() if isinstance(value, (date, datetime)) else value


def assessment_json(a: DamageAssessment) -> dict[str, Any]:
    counts = service.counts_of(a).to_json() if a.status in (service.STATUS_OK, service.STATUS_PARTIAL) else None
    return {
        "assessment_id": a.id,
        "region_id": a.region_id,
        "province": a.province,
        "district": a.district,
        "event_id": a.event_id,
        "flood_extent_date": _iso(a.flood_extent_date),
        "status": a.status,
        "status_detail": a.status_detail,
        "pre_window": [_iso(a.pre_window_start), _iso(a.pre_window_end)],
        "post_window": [_iso(a.post_window_start), _iso(a.post_window_end)],
        "pre_scene_count": a.pre_scene_count,
        "post_scene_count": a.post_scene_count,
        "footprint_source": a.footprint_source,
        "buildings_in_area": a.buildings_in_area,
        "buildings_stored": a.buildings_stored,
        "invalid_geometries": a.invalid_geometries,
        # Counts only when buildings were classified; never fake zeros.
        "counts": counts,
        "affected_population": a.affected_population,
        "population_status": a.population_status,
        "parameters": a.parameters,
        "calculation_version": a.calculation_version,
        "started_at": _iso(a.started_at),
        "finished_at": _iso(a.finished_at),
    }


def building_json(b: BuildingDamage, a: Optional[DamageAssessment] = None) -> dict[str, Any]:
    out = {
        "building_id": b.building_id,
        "assessment_id": b.assessment_id,
        "region_id": b.region_id,
        "tehsil": b.tehsil,
        "latitude": b.latitude,
        "longitude": b.longitude,
        "area_m2": b.area_m2,
        "pixel_count": b.pixel_count,
        "pre_vv_db": b.pre_vv_db,
        "post_vv_db": b.post_vv_db,
        "post_water_fraction": b.post_water_fraction,
        "change_pct": b.change_pct,
        "classification": b.classification,
        "reason": b.reason,
    }
    if a is not None:
        out.update({
            "province": a.province,
            "district": a.district,
            "event_id": a.event_id,
            "pre_window": [_iso(a.pre_window_start), _iso(a.pre_window_end)],
            "post_window": [_iso(a.post_window_start), _iso(a.post_window_end)],
            "footprint_source": a.footprint_source,
        })
    return out


async def _province_regions(db: AsyncSession, province: Optional[str]) -> Optional[list[str]]:
    if not province:
        return None
    wanted = province.strip().lower()
    rows = (await db.execute(select(RegionGeometryStats.region_id, RegionGeometryStats.province))).all()
    return [r for r, p in rows if (p or "").lower() == wanted]


async def _target_assessments(
    db: AsyncSession, *, assessment_id: Optional[str], region_id: Optional[str],
    province: Optional[str], event_id: Optional[str],
) -> list[DamageAssessment]:
    if assessment_id:
        row = await db.get(DamageAssessment, assessment_id)
        if row is None:
            raise HTTPException(status_code=404, detail="assessment not found")
        return [row]
    regions = [region_id] if region_id else await _province_regions(db, province)
    return await service.latest_assessments(db, region_ids=regions, event_id=event_id)


def _no_data(detail: Optional[str] = None) -> dict[str, Any]:
    return {
        "status": "success",
        "data_source": "no_data",
        "detail": detail or "No building damage assessment is available for this event.",
    }


@router.get("/summary")
async def damage_summary(
    province: Optional[str] = Query(None),
    event_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Totals over each district's latest classified assessment, plus the breakdown."""
    rows = await service.latest_assessments(db, region_ids=await _province_regions(db, province), event_id=event_id)
    if not rows:
        return {**_no_data(), "districts": [], "totals": None}
    total = engine.DamageCounts()
    for a in rows:
        total = total.merge(service.counts_of(a))
    return {
        "status": "success",
        "data_source": "timestampdb",
        "province": province,
        "event_id": event_id,
        "totals": {
            **total.to_json(),
            "districts_assessed": len(rows),
            "districts_affected": sum(1 for a in rows if (a.destroyed or 0) + (a.partial or 0) > 0),
            "buildings_in_flood_areas": sum(a.buildings_in_area or 0 for a in rows),
        },
        "affected_population": None,
        "population_status": service.POPULATION_UNAVAILABLE,
        "districts": [_district_json(a) for a in sorted(rows, key=lambda a: -(a.damage_index or 0))],
        "tehsil_note": TEHSIL_NOTE,
        "methodology": METHODOLOGY,
    }


def _district_json(a: DamageAssessment) -> dict[str, Any]:
    return {
        **service.counts_of(a).to_json(),
        "region_id": a.region_id,
        "province": a.province,
        "district": a.district,
        "assessment_id": a.id,
        "event_id": a.event_id,
        "status": a.status,
        "post_window_end": _iso(a.post_window_end),
        "buildings_in_area": a.buildings_in_area,
        # No tehsil boundaries exist, so this cannot be counted (not zero).
        "affected_tehsils": None,
    }


@router.get("/districts")
async def damage_by_district(
    province: Optional[str] = Query(None),
    event_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """District aggregation, summed from building counts (never averaged %)."""
    rows = await service.latest_assessments(db, region_ids=await _province_regions(db, province), event_id=event_id)
    if not rows:
        return {**_no_data(), "districts": []}
    return {"status": "success", "data_source": "timestampdb", "count": len(rows),
            "districts": [_district_json(a) for a in rows], "tehsil_note": TEHSIL_NOTE}


@router.get("/tehsils")
async def damage_by_tehsil(
    region_id: str = Query(...),
    assessment_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Tehsil aggregation within one district's assessment."""
    targets = await _target_assessments(db, assessment_id=assessment_id, region_id=region_id, province=None, event_id=None)
    if not targets:
        return {**_no_data(), "tehsils": []}
    a = targets[0]
    rows = (
        await db.execute(
            select(BuildingDamage.tehsil, BuildingDamage.classification, BuildingDamage.reason, func.count())
            .where(BuildingDamage.assessment_id == a.id)
            .group_by(BuildingDamage.tehsil, BuildingDamage.classification, BuildingDamage.reason)
        )
    ).all()
    by_tehsil: dict[Optional[str], engine.DamageCounts] = {}
    for tehsil, cls, reason, n in rows:
        by_tehsil.setdefault(tehsil, engine.DamageCounts()).add(cls, reason, n)
    named = [{"tehsil": t, **c.to_json()} for t, c in by_tehsil.items() if t]
    unassigned = by_tehsil.get(None)
    return {
        "status": "success",
        "assessment_id": a.id,
        "region_id": a.region_id,
        "district": a.district,
        "available": bool(named),
        "tehsils": named,
        "unassigned": unassigned.to_json() if unassigned else None,
        "note": None if named else TEHSIL_NOTE,
    }


@router.get("")
async def list_buildings(
    region_id: Optional[str] = Query(None),
    assessment_id: Optional[str] = Query(None),
    classification: Optional[list[str]] = CLASS_QUERY,
    limit: int = Query(500, ge=1, le=5000),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Building-level results for one district (latest) or one assessment."""
    if not region_id and not assessment_id:
        raise HTTPException(status_code=422, detail="region_id or assessment_id is required")
    classes = _classes(classification)  # validate input before looking anything up
    targets = await _target_assessments(db, assessment_id=assessment_id, region_id=region_id, province=None, event_id=None)
    if not targets:
        return {**_no_data(), "count": 0, "buildings": []}
    a = targets[0]
    query = select(BuildingDamage).where(BuildingDamage.assessment_id == a.id)
    if classes:
        query = query.where(BuildingDamage.classification.in_(classes))
    rows = (await db.execute(query.order_by(BuildingDamage.change_pct.desc().nullslast()).offset(offset).limit(limit))).scalars().all()
    return {"status": "success", "assessment": assessment_json(a), "count": len(rows),
            "buildings": [building_json(b) for b in rows]}


@router.get("/geojson")
async def damage_geojson(
    region_id: Optional[str] = Query(None),
    assessment_id: Optional[str] = Query(None),
    province: Optional[str] = Query(None),
    event_id: Optional[str] = Query(None),
    classification: Optional[list[str]] = CLASS_QUERY,
    limit: int = Query(5000, ge=1, le=20000),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Map layer: footprints coloured by classification, with detail properties."""
    classes = _classes(classification)  # validate input before looking anything up
    targets = await _target_assessments(db, assessment_id=assessment_id, region_id=region_id, province=province, event_id=event_id)
    if not targets:
        return {**_no_data(), "count": 0, "geojson": {"type": "FeatureCollection", "features": []}}
    by_id = {a.id: a for a in targets}
    query = select(BuildingDamage).where(BuildingDamage.assessment_id.in_(list(by_id)))
    if classes:
        query = query.where(BuildingDamage.classification.in_(classes))
    rows = (await db.execute(query.limit(limit))).scalars().all()
    features = [
        {"type": "Feature", "geometry": b.geometry,
         "properties": {k: v for k, v in building_json(b, by_id[b.assessment_id]).items()
                        if k not in ("pre_window", "post_window", "footprint_source")}}
        for b in rows if b.geometry
    ]
    return {
        "status": "success",
        "data_source": "timestampdb",
        "count": len(features),
        "assessments": [assessment_json(a) for a in targets],
        "geojson": {"type": "FeatureCollection", "features": features},
    }


@router.get("/assessments")
async def assessment_history(
    region_id: Optional[str] = Query(None),
    event_id: Optional[str] = Query(None),
    limit: int = Query(50, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Every assessment run (including failed ones), newest first."""
    query = select(DamageAssessment)
    if region_id:
        query = query.where(DamageAssessment.region_id == region_id)
    if event_id:
        query = query.where(DamageAssessment.event_id == event_id)
    rows = (await db.execute(query.order_by(DamageAssessment.started_at.desc()).limit(limit))).scalars().all()
    return {"status": "success", "count": len(rows), "assessments": [assessment_json(a) for a in rows]}


@router.get("/assessments/{assessment_id}/buildings/{building_id}")
async def building_detail(
    assessment_id: str,
    building_id: str,
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    a = await db.get(DamageAssessment, assessment_id)
    if a is None:
        raise HTTPException(status_code=404, detail="assessment not found")
    b = (await db.execute(select(BuildingDamage).where(
        BuildingDamage.assessment_id == assessment_id, BuildingDamage.building_id == building_id
    ))).scalars().first()
    if b is None:
        raise HTTPException(status_code=404, detail="building not found in this assessment")
    return {"status": "success", "building": {**building_json(b, a), "geometry": b.geometry},
            "methodology": METHODOLOGY}


@router.get("/status")
async def processing_status(
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(require_operator),
):
    """Data-quality view: run outcomes, freshness, failures. No credentials."""
    by_status = dict((await db.execute(
        select(DamageAssessment.status, func.count()).group_by(DamageAssessment.status)
    )).all())
    last_ok = (await db.execute(
        select(DamageAssessment).where(DamageAssessment.status.in_((service.STATUS_OK, service.STATUS_PARTIAL)))
        .order_by(DamageAssessment.finished_at.desc()).limit(1)
    )).scalars().first()
    totals = (await db.execute(select(
        func.coalesce(func.sum(DamageAssessment.buildings_stored), 0),
        func.coalesce(func.sum(DamageAssessment.invalid_geometries), 0),
        func.coalesce(func.sum(DamageAssessment.insufficient), 0),
    ))).one()
    recent = (await db.execute(select(DamageAssessment).order_by(DamageAssessment.started_at.desc()).limit(10))).scalars().all()
    extents = await db.scalar(select(func.count()).select_from(FloodExtent).where(FloodExtent.status == "ok"))
    age_days = (
        (datetime.now(timezone.utc) - last_ok.finished_at).days
        if last_ok and last_ok.finished_at else None
    )
    return {
        "status": "success",
        "runs_by_status": by_status,
        "last_successful": assessment_json(last_ok) if last_ok else None,
        "days_since_last_success": age_days,
        "buildings_processed": int(totals[0]),
        "invalid_geometries": int(totals[1]),
        "insufficient_data_buildings": int(totals[2]),
        "runs_missing_sar": by_status.get(service.STATUS_INSUFFICIENT_SAR, 0),
        "runs_footprints_unavailable": by_status.get(service.STATUS_NO_FOOTPRINTS, 0),
        "assessable_flood_extents": extents or 0,
        "recent": [assessment_json(a) for a in recent],
    }


@router.post("/assess", status_code=202)
async def assess(
    region_id: Optional[list[str]] = Query(None, description="district region_id (repeatable)"),
    event_id: Optional[str] = Query(None, description="flood event: assess every district it has an extent for"),
    extent_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_operator),
):
    """Run building-level assessments (Earth Engine). Operators only.

    Each district run is stored with its own status; one failing district
    does not stop the others, and nothing that failed is reported as SAFE.
    """
    regions = [r.strip() for r in (region_id or []) if r and r.strip()]
    if event_id and not regions:
        regions = list((await db.execute(
            select(FloodExtent.region_id).where(FloodExtent.event_id == event_id).distinct()
        )).scalars().all())
    if not regions:
        raise HTTPException(status_code=422, detail="pass region_id, or an event_id with flood extents")
    known = set((await db.execute(
        select(RegionGeometryStats.region_id).where(RegionGeometryStats.region_id.in_(regions))
    )).scalars().all())
    unknown = [r for r in regions if r not in known]
    if unknown:
        raise HTTPException(status_code=404, detail=f"unknown region_id: {', '.join(unknown)}")

    results = []
    for rid in regions:
        row = await service.run_assessment(
            db, region_id=rid, event_id=event_id, extent_date=extent_date, requested_by=user.username,
        )
        results.append(assessment_json(row))
    return {"status": "success", "count": len(results), "assessments": results}
