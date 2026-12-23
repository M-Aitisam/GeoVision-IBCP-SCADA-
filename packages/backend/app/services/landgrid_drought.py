# packages/backend/app/services/landgrid_drought.py
"""Reads for the land-level (1 km) drought results.

Rows are written by packages/ml-pipeline/landgrid/drought_publish.py into the
tables created by migration 0027_landgrid_drought. Nothing is computed here:
the API returns exactly what was published, with the model version, so the
number on screen can be traced to a registered model and its test results.

Every function takes an optional district scope (see app.services.district_scope)
and applies it in SQL, so a district-bound user never receives another
district's rows.
"""
from __future__ import annotations

from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.district_scope import NO_DISTRICT, Scope

#: Model / method published by the pipeline that the API serves. Changing
#: the served model is a deliberate one-line change, never automatic.
WHEAT_MODEL = "landgrid-wheat-logit-v1-20261219"
KHARIF_METHOD = "landgrid-kharif-condition-v1-20261219"


def _scope_sql(scope: Scope, column: str, params: dict[str, Any]) -> str:
    if scope is None:
        return ""
    params["scope"] = list(scope) or [NO_DISTRICT]
    return f" AND {column} = ANY(:scope)"


async def latest_wheat_year(db: AsyncSession) -> Optional[int]:
    r = await db.execute(text(
        "SELECT max(harvest_year) FROM gv_drought_wheat_district WHERE model_version = :m"),
        {"m": WHEAT_MODEL})
    return r.scalar()


async def wheat_districts(db: AsyncSession, harvest_year: int, scope: Scope) -> list[dict[str, Any]]:
    params: dict[str, Any] = {"m": WHEAT_MODEL, "y": harvest_year}
    sql = (
        "SELECT w.region_id, b.province, b.district, w.harvest_year, w.issued_on, w.held_out, "
        "w.p_drought, w.risk_level, w.share_severe, w.share_warning, w.share_watch, w.main_driver, "
        "w.farmland_squares, w.yield_anomaly, w.drought_impact, w.loss_cause "
        "FROM gv_drought_wheat_district w "
        "LEFT JOIN gv_district_boundaries b ON b.region_id = w.region_id "
        "WHERE w.model_version = :m AND w.harvest_year = :y"
        + _scope_sql(scope, "w.region_id", params)
        + " ORDER BY w.p_drought DESC"
    )
    return [dict(r) for r in (await db.execute(text(sql), params)).mappings().all()]


async def wheat_history(db: AsyncSession, region_id: str) -> list[dict[str, Any]]:
    sql = (
        "SELECT harvest_year, issued_on, held_out, p_drought, risk_level, share_severe, "
        "share_warning, share_watch, main_driver, yield_anomaly, drought_impact, loss_cause "
        "FROM gv_drought_wheat_district WHERE model_version = :m AND region_id = :r "
        "ORDER BY harvest_year"
    )
    rows = await db.execute(text(sql), {"m": WHEAT_MODEL, "r": region_id})
    return [dict(r) for r in rows.mappings().all()]


async def wheat_squares(db: AsyncSession, region_id: str, harvest_year: int) -> list[dict[str, Any]]:
    sql = (
        "SELECT cell_id, lon, lat, p_drought, risk_level, main_driver "
        "FROM gv_drought_wheat_squares "
        "WHERE model_version = :m AND region_id = :r AND harvest_year = :y"
    )
    rows = await db.execute(text(sql), {"m": WHEAT_MODEL, "r": region_id, "y": harvest_year})
    return [dict(r) for r in rows.mappings().all()]


async def latest_square_year(db: AsyncSession) -> Optional[int]:
    r = await db.execute(text(
        "SELECT max(harvest_year) FROM gv_drought_wheat_squares WHERE model_version = :m"),
        {"m": WHEAT_MODEL})
    return r.scalar()


async def kharif_districts(db: AsyncSession, year: int, scope: Scope) -> list[dict[str, Any]]:
    params: dict[str, Any] = {"m": KHARIF_METHOD, "y": year}
    sql = (
        "SELECT k.region_id, b.province, b.district, k.year, k.condition_pct, k.share_very_dry, "
        "k.rain_3m_pct, k.soil_pct, k.ndvi_pct, k.et_ratio_pct, k.canal_supply_pct "
        "FROM gv_drought_kharif_condition_district k "
        "LEFT JOIN gv_district_boundaries b ON b.region_id = k.region_id "
        "WHERE k.method_version = :m AND k.year = :y"
        + _scope_sql(scope, "k.region_id", params)
        + " ORDER BY k.condition_pct"
    )
    return [dict(r) for r in (await db.execute(text(sql), params)).mappings().all()]


async def latest_kharif_year(db: AsyncSession) -> Optional[int]:
    r = await db.execute(text(
        "SELECT max(year) FROM gv_drought_kharif_condition_district WHERE method_version = :m"),
        {"m": KHARIF_METHOD})
    return r.scalar()


async def wheat_model_card(db: AsyncSession) -> Optional[dict[str, Any]]:
    r = await db.execute(text(
        "SELECT model_version, model_type, target, status, trained_at, features, "
        "validation_metrics, feature_importance, notes "
        "FROM gv_model_versions WHERE model_version = :m"), {"m": WHEAT_MODEL})
    row = r.mappings().first()
    return dict(row) if row else None
