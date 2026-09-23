# packages/backend/app/api/v1/endpoints/drought.py
"""Module 9.2 — Drought Score endpoints.

Mounted at /api/v1/features/drought. Reads return stored rows; nothing is
recomputed per request, so the number on screen is the number that was
persisted. Reads need a signed-in user; triggering a computation needs admin
and is written to the audit log, as /intelligence/run-cycle is.

Scores are per DISTRICT (GAUL level 2), the unit the whole observation store is
keyed by. The path parameter is therefore `region_id`, not `tehsil_id`; see
docs/module-9.2-existing-schema.md.
"""
from datetime import date
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user, require_admin
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import DroughtScore, User
from app.services.features.drought_job import REGION_TYPE, run_drought_computation
from app.services.features.drought_service import DroughtService

router = APIRouter()

# GAUL codes are digits; file-sourced ROIs may use short slugs. Anything else
# is rejected with 422 before it reaches a query.
REGION_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,64}$"


class DroughtScoreListItem(BaseModel):
    region_id: str
    region_type: str = REGION_TYPE
    province: Optional[str] = None
    district: Optional[str] = None
    drought_score: int
    severity: str
    score_date: date
    # Raw inputs, so a map can colour by any one component without a request
    # per district. Additive: older clients ignore them.
    ndvi_value: Optional[float] = None
    spi_value: Optional[float] = None
    lst_anomaly_c: Optional[float] = None


class DroughtScoreResponse(DroughtScoreListItem):
    previous_severity: Optional[str] = None
    raw_severity: str
    ndvi_scaled: Optional[float] = None
    spi_scaled: Optional[float] = None
    lst_scaled: Optional[float] = None
    ndvi_observation_date: Optional[date] = None
    spi_reference_years: Optional[int] = None
    lst_observation_date: Optional[date] = None
    calculation_version: str


class DroughtScoreList(BaseModel):
    count: int
    province: Optional[str] = None
    items: list[DroughtScoreListItem]


class DroughtHistoryPoint(BaseModel):
    score_date: date
    drought_score: int
    severity: str
    raw_severity: str
    ndvi_value: Optional[float] = None
    spi_value: Optional[float] = None
    lst_anomaly_c: Optional[float] = None


class DroughtHistory(BaseModel):
    region_id: str
    region_type: str = REGION_TYPE
    start: Optional[date] = None
    end: Optional[date] = None
    count: int
    items: list[DroughtHistoryPoint]


class DroughtComputationResponse(BaseModel):
    score_date: Optional[date] = None
    region_type: str
    regions_considered: int
    regions_processed: int
    regions_skipped: int
    skipped_reasons: dict[str, int]
    severity_counts: dict[str, int]
    calculation_version: str
    note: Optional[str] = None


def _item(score: DroughtScore, province: Optional[str], district: Optional[str]) -> dict[str, Any]:
    return {
        "region_id": score.region_id,
        "province": province,
        "district": district,
        "drought_score": score.drought_score,
        "severity": score.severity,
        "score_date": score.score_date,
        "ndvi_value": score.ndvi_value,
        "spi_value": score.spi_value,
        "lst_anomaly_c": score.lst_anomaly_c,
    }


def _latest_scores():
    """Each district's newest score, joined to its province and name."""
    return (
        select(DroughtScore, RegionGeometryStats.province, RegionGeometryStats.district)
        .join(RegionGeometryStats, RegionGeometryStats.region_id == DroughtScore.region_id)
        .distinct(DroughtScore.region_id)
        .order_by(DroughtScore.region_id, DroughtScore.score_date.desc())
    )


# Static routes are declared before /{region_id}. /compute is POST-only; the
# explicit GET below makes `GET /compute` a 405 instead of a lookup for a
# region literally named "compute".


@router.post("/compute", response_model=DroughtComputationResponse)
async def compute_drought_scores(
    score_date: Optional[date] = Query(
        None, description="Snapped to its week-ending Sunday. Defaults to the newest week all inputs reach."
    ),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_admin),
):
    """Run the Module 9.2 computation now. Admin only.

    Reads stored observations and writes drought_scores. It never contacts
    Earth Engine, and re-running the same week updates rows in place.
    """
    try:
        summary = await run_drought_computation(score_date, db=db)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc))

    db.add(
        AuditLog(
            actor=user.username,
            actor_role=user.role,
            action="features.drought.compute",
            entity_type="drought_scores",
            entity_id=summary.get("score_date"),
            outcome="success",
            detail=summary,
        )
    )
    await db.commit()
    return summary


@router.get("/compute", include_in_schema=False)
async def compute_wrong_method():
    raise HTTPException(
        status_code=status.HTTP_405_METHOD_NOT_ALLOWED,
        detail="Use POST to run the drought computation",
        headers={"Allow": "POST"},
    )


@router.get("/", response_model=DroughtScoreList)
async def list_drought_scores(
    province: Optional[str] = Query(
        None,
        min_length=1,
        max_length=128,
        description="GAUL 2015 province name, case-insensitive (e.g. Punjab, Sindh).",
    ),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """The latest Drought Score for every district that has one."""
    stmt = _latest_scores()
    if province:
        stmt = stmt.where(func.lower(RegionGeometryStats.province) == province.strip().lower())
    rows = (await db.execute(stmt)).all()
    items = [_item(score, prov, dist) for score, prov, dist in rows]
    return {"count": len(items), "province": province, "items": items}


@router.get("/{region_id}", response_model=DroughtScoreResponse)
async def get_drought_score(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """The latest Drought Score for one district, with its inputs."""
    row = (
        await db.execute(
            select(DroughtScore, RegionGeometryStats.province, RegionGeometryStats.district)
            .join(RegionGeometryStats, RegionGeometryStats.region_id == DroughtScore.region_id)
            .where(DroughtScore.region_id == region_id)
            .order_by(DroughtScore.score_date.desc())
            .limit(1)
        )
    ).first()

    if row is None:
        known = await db.scalar(
            select(RegionGeometryStats.region_id).where(RegionGeometryStats.region_id == region_id)
        )
        detail = (
            f"no drought score computed yet for region {region_id!r}"
            if known
            else f"unknown region {region_id!r}"
        )
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=detail)

    score, province, district = row
    return {
        **_item(score, province, district),
        "previous_severity": score.previous_severity,
        # The stored score is raw; its tier can differ from `severity` for the
        # one week hysteresis holds a change back.
        "raw_severity": DroughtService.classify_severity(score.drought_score),
        "ndvi_scaled": score.ndvi_scaled,
        "spi_scaled": score.spi_scaled,
        "lst_scaled": score.lst_scaled,
        "ndvi_observation_date": score.ndvi_observation_date,
        "spi_reference_years": score.spi_reference_years,
        "lst_observation_date": score.lst_observation_date,
        "calculation_version": score.calculation_version,
    }


@router.get("/{region_id}/history", response_model=DroughtHistory)
async def get_drought_history(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    start: Optional[date] = Query(None),
    end: Optional[date] = Query(None),
    limit: int = Query(260, ge=1, le=1000, description="Newest N weeks within the window."),
    db: AsyncSession = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    """Weekly scores for one district, oldest first. Weeks never computed are
    absent, not zero-filled."""
    if start and end and start > end:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail="start must not be after end")
    stmt = select(DroughtScore).where(DroughtScore.region_id == region_id)
    if start:
        stmt = stmt.where(DroughtScore.score_date >= start)
    if end:
        stmt = stmt.where(DroughtScore.score_date <= end)
    rows = (
        await db.execute(stmt.order_by(DroughtScore.score_date.desc()).limit(limit))
    ).scalars().all()
    rows = list(reversed(rows))
    return {
        "region_id": region_id,
        "start": start,
        "end": end,
        "count": len(rows),
        "items": [
            {
                "score_date": r.score_date,
                "drought_score": r.drought_score,
                "severity": r.severity,
                "raw_severity": DroughtService.classify_severity(r.drought_score),
                "ndvi_value": r.ndvi_value,
                "spi_value": r.spi_value,
                "lst_anomaly_c": r.lst_anomaly_c,
            }
            for r in rows
        ],
    }
