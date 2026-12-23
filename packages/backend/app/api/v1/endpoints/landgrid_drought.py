# packages/backend/app/api/v1/endpoints/landgrid_drought.py
"""Land-level (1 km farmland squares) drought results.

Mounted twice with the same rules:
  /api/v1/features/landgrid-drought   super admin (national), operator (own district)
  /api/v1/officer/landgrid-drought    field officer (assigned districts); officer
                                      tokens only reach /officer/* paths
Every read is narrowed to the caller's district scope in SQL; asking for a
district outside it returns 404, so nothing is revealed about it.

Wheat: risk issued at the end of February (probability, level, share of
farmland squares per level, main driver). `held_out` = the row came from a
model trained without that year. Kharif (rice / cotton / sugarcane): drought
CONDITION only; the model found no skill for Kharif crop losses, so no
forecast is served for them.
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
from app.services import landgrid_drought as repo
from app.services.district_scope import Scope, district_scope, require_in_scope

router = APIRouter()
REGION_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,64}$"


class WheatDistrict(BaseModel):
    region_id: str
    province: Optional[str] = None
    district: Optional[str] = None
    harvest_year: int
    issued_on: date
    held_out: bool
    p_drought: float
    risk_level: str
    share_severe: Optional[float] = None
    share_warning: Optional[float] = None
    share_watch: Optional[float] = None
    main_driver: Optional[str] = None
    farmland_squares: Optional[int] = None
    # Observed outcome once the harvest is known, for checking the warning.
    yield_anomaly: Optional[float] = None
    drought_impact: Optional[bool] = None
    loss_cause: Optional[str] = None


class WheatDistrictList(BaseModel):
    model_version: str
    harvest_year: Optional[int]
    count: int
    items: list[WheatDistrict]


class WheatHistoryPoint(BaseModel):
    harvest_year: int
    issued_on: date
    held_out: bool
    p_drought: float
    risk_level: str
    share_severe: Optional[float] = None
    share_warning: Optional[float] = None
    share_watch: Optional[float] = None
    main_driver: Optional[str] = None
    yield_anomaly: Optional[float] = None
    drought_impact: Optional[bool] = None
    loss_cause: Optional[str] = None


class WheatHistory(BaseModel):
    model_version: str
    region_id: str
    items: list[WheatHistoryPoint]


class WheatSquare(BaseModel):
    cell_id: str
    lon: float
    lat: float
    p_drought: float
    risk_level: str
    main_driver: Optional[str] = None


class WheatSquares(BaseModel):
    model_version: str
    region_id: str
    harvest_year: Optional[int]
    count: int
    items: list[WheatSquare]


class KharifCondition(BaseModel):
    region_id: str
    province: Optional[str] = None
    district: Optional[str] = None
    year: int
    condition_pct: Optional[float] = None
    share_very_dry: Optional[float] = None
    rain_3m_pct: Optional[float] = None
    soil_pct: Optional[float] = None
    ndvi_pct: Optional[float] = None
    et_ratio_pct: Optional[float] = None
    canal_supply_pct: Optional[float] = None


class KharifConditionList(BaseModel):
    method_version: str
    year: Optional[int]
    note: str = ("Drought condition only (percentiles vs the same place in other years; low = drier). "
                 "Not a crop-loss forecast: no skill was found for Kharif crop losses.")
    count: int
    items: list[KharifCondition]


@router.get("/wheat/districts", response_model=WheatDistrictList)
async def wheat_districts(
    harvest_year: Optional[int] = Query(None, ge=2000, le=2100),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    year = harvest_year or await repo.latest_wheat_year(db)
    items = await repo.wheat_districts(db, year, scope) if year else []
    return {"model_version": repo.WHEAT_MODEL, "harvest_year": year, "count": len(items), "items": items}


@router.get("/wheat/districts/{region_id}/history", response_model=WheatHistory)
async def wheat_history(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    require_in_scope(scope, region_id, "district")
    items = await repo.wheat_history(db, region_id)
    if not items:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="no such district")
    return {"model_version": repo.WHEAT_MODEL, "region_id": region_id, "items": items}


@router.get("/wheat/districts/{region_id}/squares", response_model=WheatSquares)
async def wheat_squares(
    region_id: str = Path(..., pattern=REGION_ID_PATTERN),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    """1 km squares of one district for the latest published season (history
    is kept per district only, to keep the database small)."""
    require_in_scope(scope, region_id, "district")
    year = await repo.latest_square_year(db)
    items = await repo.wheat_squares(db, region_id, year) if year else []
    return {"model_version": repo.WHEAT_MODEL, "region_id": region_id, "harvest_year": year,
            "count": len(items), "items": items}


@router.get("/kharif/districts", response_model=KharifConditionList)
async def kharif_districts(
    year: Optional[int] = Query(None, ge=2000, le=2100),
    db: AsyncSession = Depends(get_db),
    scope: Scope = Depends(district_scope),
) -> Any:
    y = year or await repo.latest_kharif_year(db)
    items = await repo.kharif_districts(db, y, scope) if y else []
    return {"method_version": repo.KHARIF_METHOD, "year": y, "count": len(items), "items": items}


@router.get("/model")
async def model_card(db: AsyncSession = Depends(get_db),
                     _user: User = Depends(get_current_user)) -> Any:
    """What the wheat model is, how it was tested and its limits."""
    card = await repo.wheat_model_card(db)
    if card is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="model not registered")
    return card
