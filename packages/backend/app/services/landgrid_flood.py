"""Reads for the land-level (1 km) flood nowcast results.

Rows are written by packages/ml-pipeline/landgrid/flood_publish.py into the
tables created by migration 0028_landgrid_flood. Nothing is computed here:
the API returns exactly what was published, with the model version, so the
number on screen can be traced to a registered model and its test results.

Every function takes an optional district scope (see app.services.district_scope)
and applies it in SQL, so a district-bound user never receives another
district's rows.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.district_scope import NO_DISTRICT, Scope

#: Model published by the pipeline that the API serves. Changing the served
#: model is a deliberate one-line change, never automatic.
FLOOD_MODEL = "landgrid-flood-gfs-v1-20261223"


def _scope_sql(scope: Scope, column: str, params: dict[str, Any]) -> str:
    if scope is None:
        return ""
    params["scope"] = list(scope) or [NO_DISTRICT]
    return f" AND {column} = ANY(:scope)"


async def latest_issue(db: AsyncSession) -> Optional[date]:
    r = await db.execute(text(
        "SELECT max(issued_on) FROM gv_flood_nowcast_district WHERE model_version = :m"),
        {"m": FLOOD_MODEL})
    return r.scalar()


async def districts(db: AsyncSession, issued_on: date, scope: Scope) -> list[dict[str, Any]]:
    params: dict[str, Any] = {"m": FLOOD_MODEL, "d": issued_on}
    sql = (
        "SELECT f.region_id, b.province, b.district, f.issued_on, f.window_end, f.held_out, "
        "f.p_mean, f.p_max, f.risk_level, f.share_severe, f.share_warning, f.share_watch, "
        "f.flooded_now_share, f.main_driver, f.rain_forecast_mm, f.farmland_squares, "
        "f.observed_flood_share, f.observed_squares "
        "FROM gv_flood_nowcast_district f "
        "LEFT JOIN gv_district_boundaries b ON b.region_id = f.region_id "
        "WHERE f.model_version = :m AND f.issued_on = :d"
        + _scope_sql(scope, "f.region_id", params)
        + " ORDER BY f.p_max DESC"
    )
    return [dict(r) for r in (await db.execute(text(sql), params)).mappings().all()]


async def history(db: AsyncSession, region_id: str, since: Optional[date]) -> list[dict[str, Any]]:
    params: dict[str, Any] = {"m": FLOOD_MODEL, "r": region_id}
    sql = (
        "SELECT issued_on, window_end, held_out, p_mean, p_max, risk_level, share_severe, "
        "share_warning, share_watch, flooded_now_share, main_driver, rain_forecast_mm, "
        "observed_flood_share, observed_squares "
        "FROM gv_flood_nowcast_district WHERE model_version = :m AND region_id = :r"
    )
    if since is not None:
        sql += " AND issued_on >= :s"
        params["s"] = since
    sql += " ORDER BY issued_on"
    rows = await db.execute(text(sql), params)
    return [dict(r) for r in rows.mappings().all()]


async def latest_square_issue(db: AsyncSession) -> Optional[date]:
    r = await db.execute(text(
        "SELECT max(issued_on) FROM gv_flood_nowcast_squares WHERE model_version = :m"),
        {"m": FLOOD_MODEL})
    return r.scalar()


async def squares(db: AsyncSession, region_id: str, issued_on: date) -> list[dict[str, Any]]:
    sql = (
        "SELECT cell_id, lon, lat, p_flood, risk_level, main_driver, wet_now, rain_forecast_mm "
        "FROM gv_flood_nowcast_squares "
        "WHERE model_version = :m AND region_id = :r AND issued_on = :d"
    )
    rows = await db.execute(text(sql), {"m": FLOOD_MODEL, "r": region_id, "d": issued_on})
    return [dict(r) for r in rows.mappings().all()]


async def model_card(db: AsyncSession) -> Optional[dict[str, Any]]:
    r = await db.execute(text(
        "SELECT model_version, model_type, target, status, trained_at, features, "
        "validation_metrics, feature_importance, notes "
        "FROM gv_model_versions WHERE model_version = :m"), {"m": FLOOD_MODEL})
    row = r.mappings().first()
    return dict(row) if row else None
