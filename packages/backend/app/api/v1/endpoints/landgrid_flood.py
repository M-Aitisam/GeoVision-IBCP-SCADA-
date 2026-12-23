# packages/backend/app/api/v1/endpoints/landgrid_flood.py
"""Land-level (1 km farmland squares) flood nowcast.

Mounted twice with the same rules:
  /api/v1/features/landgrid-flood   super admin (national), operator (own district)
  /api/v1/officer/landgrid-flood    field officer (assigned districts); officer
                                    tokens only reach /officer/* paths
Every read is narrowed to the caller's district scope in SQL; asking for a
district outside it returns 404, so nothing is revealed about it.

Each issue gives, per 1 km farmland square, the chance it is under water
(>= 30% of the square) in the 8 days from the issue date, made with the GFS
rain forecast as issued. `held_out` = the row came from data the model never
trained on. `observed_flood_share` = what the radar later saw, for checking.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.deps import get_current_user
from app.db.database import get_db
from app.db.models import User
from app.services import landgrid_flood as repo
from app.services.district_scope import Scope, district_scope, require_in_scope

router = APIRouter()
REGION_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,64}$"


class FloodDistrict(BaseModel):
    region_id: str
    province: Optional[str] = None
    district: Optional[str] = None
    issued_on: date
    window_end: date
    held_out: bool
    p_mean: float
    p_max: float
    risk_level: str
    share_severe: Optional[float] = None
    share_warning: Optional[float] = None
    share_watch: Optional[float] = None
    flooded_now_share: Optional[float] = None
    main_driver: Optional[str] = None
    rain_forecast_mm: Optional[float] = None
    farmland_squares: Optional[int] = None
    observed_flood_share: Optional[float] = None
    observed_squares: Optional[int] = None


class FloodDistrictList(BaseModel):
    model_version: str
    issued_on: Optional[date]
    count: int
    items: list[FloodDistrict]


class FloodHistoryPoint(BaseModel):
    issued_on: date
    window_end: date
    held_out: bool
    p_mean: float
    p_max: float
    risk_level: str
    share_severe: Optional[float] = None
    share_warning: Optional[float] = None
    share_watch: Optional[float] = None
    flooded_now_share: Optional[float] = None
    main_driver: Optional[str] = None
    rain_forecast_mm: Optional[float] = None
    observed_flood_share: Optional[float] = None
    observed_squares: Optional[int] = None


class FloodHistory(BaseModel):
    model_version: str
    region_id: str
    items: list[FloodHistoryPoint]


class FloodSquare(BaseModel):
    cell_id: str
    lon: float
    lat: float
    p_flood: float
    risk_level: str
    main_driver: Optional[str] = None
    wet_now: Optional[bool] = None
    rain_forecast_mm: Optional[float] = None


class FloodSquares(BaseModel):
    model_version: str
    region_id: str
    issued_on: Optional[date]
    count: int
    items: list[FloodSquare]


@router.get("/districts", response_model=FloodDistrictList)
async def flood_districts(
    issued_on: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    d = issued_on or await repo.latest_issue(db)
    items = await repo.districts(db, d, scope) if d else []
    return {"model_version": repo.FLOOD_MODEL, "issued_on": d, "count": len(items), "items": items}


@router.get("/districts/{region_id}/history", response_model=FloodHistory)
async def flood_history(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    since: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    require_in_scope(scope, region_id, "district")
    items = await repo.history(db, region_id, since)
    if not items:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no such district")
    return {"model_version": repo.FLOOD_MODEL, "region_id": region_id, "items": items}


@router.get("/districts/{region_id}/squares", response_model=FloodSquares)
async def flood_squares(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    """1 km squares of one district for the latest issue (history is kept per
    district only, to keep the database small)."""
    require_in_scope(scope, region_id, "district")
    d = await repo.latest_square_issue(db)
    items = await repo.squares(db, region_id, d) if d else []
    return {"model_version": repo.FLOOD_MODEL, "region_id": region_id, "issued_on": d,
            "count": len(items), "items": items}


@router.get("/model")
async def flood_model_card(db: AsyncSession = Depends(get_db),
                           _user: User = Depends(get_current_user)) -> Any:
    """What the flood model is, how it was tested and its limits."""
    card = await repo.model_card(db)
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="model not registered")
    return card
