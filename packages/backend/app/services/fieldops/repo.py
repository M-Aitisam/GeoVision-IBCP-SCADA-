"""Database access for field operations (PostGIS via plain SQL).

The spatial tables are not mapped in the ORM: their geometry columns need
PostGIS types the rest of the app (and its offline test suite) does not load.
Everything here is parameterised SQL; geometry crosses the boundary as GeoJSON
text in and out.

Writers call `set_actor` first, in the same transaction: the history trigger
(gv_inspection_log) reads those settings, so the actor and remarks of every
status change are recorded by the database itself.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.fieldops import lifecycle

DEFAULT_SETTINGS: dict[str, Any] = {
    "ai_task_policy": "require_approval",
    "officer_discovery_policy": "require_approval",
    "ai_min_flood_patch_km2": 1.0,
    "ai_max_flood_patches_per_district": 3,
    "ai_max_age_days": 180,
    "duplicate_radius_m": 250,
    "border_margin_m": 1000,
}
POLICIES = ("require_approval", "auto_assign")


def new_id(prefix: str) -> str:
    return f"{prefix}-{datetime.now(timezone.utc):%Y%m%d}-{uuid.uuid4().hex[:8]}"


# ---------------------------------------------------------------- errors
def db_rule_message(exc: BaseException) -> Optional[str]:
    """The message of a rule the database refused (RAISE ... ERRCODE P0001)."""
    orig = getattr(exc, "orig", None)
    if getattr(orig, "sqlstate", None) != "P0001":
        return None
    msg = str(orig)
    # asyncpg via SQLAlchemy: "<class 'asyncpg.exceptions.RaiseError'>: message"
    if ">: " in msg:
        msg = msg.split(">: ", 1)[1]
    return msg.strip()


def is_unique_violation(exc: BaseException) -> bool:
    orig = getattr(exc, "orig", None)
    return isinstance(exc, IntegrityError) and getattr(orig, "sqlstate", None) == "23505"


__all__ = ["DBAPIError"]


# ---------------------------------------------------------------- actor
async def set_actor(db: AsyncSession, *, actor: str, role: Optional[str], action: str,
                    remarks: Optional[str] = None) -> None:
    await db.execute(
        text("SELECT set_config('gv.actor', :a, true), set_config('gv.actor_role', :r, true), "
             "set_config('gv.action', :act, true), set_config('gv.remarks', :rem, true)"),
        {"a": actor, "r": role or "", "act": action, "rem": remarks or ""},
    )


# ---------------------------------------------------------------- settings
async def get_settings(db: AsyncSession) -> dict[str, Any]:
    rows = (await db.execute(text("SELECT key, value FROM gv_fieldops_settings"))).all()
    out = dict(DEFAULT_SETTINGS)
    for key, value in rows:
        out[key] = value
    return out


async def put_setting(db: AsyncSession, key: str, value: Any, actor: str) -> None:
    await db.execute(
        text("INSERT INTO gv_fieldops_settings (key, value, updated_by, updated_at) "
             "VALUES (:k, CAST(:v AS jsonb), :u, now()) "
             "ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, "
             "updated_at = now()"),
        {"k": key, "v": json.dumps(value), "u": actor},
    )


# ---------------------------------------------------------------- geography
async def district_at(db: AsyncSession, lat: float, lon: float) -> Optional[dict[str, Any]]:
    row = (await db.execute(
        text("SELECT b.region_id, b.district, b.province FROM gv_district_boundaries b "
             "WHERE ST_Covers(b.geom, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)) LIMIT 1"),
        {"lat": lat, "lon": lon},
    )).mappings().first()
    return dict(row) if row else None


async def containment(db: AsyncSession, region_id: str, lat: float, lon: float, margin_m: float) -> dict[str, Any]:
    """Where a point stands relative to one district, by the same rule as the trigger."""
    row = (await db.execute(
        text("""
        WITH p AS (SELECT ST_SetSRID(ST_MakePoint(:lon, :lat), 4326) AS g)
        SELECT ST_Covers(b.geom, p.g) AS inside,
               ST_Distance(b.geom::geography, p.g::geography) AS distance_m,
               (SELECT o.region_id FROM gv_district_boundaries o WHERE ST_Covers(o.geom, p.g) LIMIT 1) AS at_region,
               (SELECT o.district FROM gv_district_boundaries o WHERE ST_Covers(o.geom, p.g) LIMIT 1) AS at_district
          FROM gv_district_boundaries b, p WHERE b.region_id = :rid
        """),
        {"lat": lat, "lon": lon, "rid": region_id},
    )).mappings().first()
    if row is None:
        return {"status": "no_boundary", "distance_m": None, "at_region": None, "at_district": None}
    if row["inside"]:
        status = "inside"
    elif row["at_region"]:
        status = "other_district"
    elif row["distance_m"] is not None and row["distance_m"] <= margin_m:
        status = "border_margin"
    else:
        status = "outside"
    return {"status": status, "distance_m": row["distance_m"], "at_region": row["at_region"],
            "at_district": row["at_district"]}


async def district_boundary(db: AsyncSession, region_id: str) -> Optional[dict[str, Any]]:
    row = (await db.execute(
        text("SELECT region_id, district, province, source, simplify_metres, loaded_at, "
             "ST_AsGeoJSON(geom, 5)::json AS geometry, ST_Area(geom::geography)/1e6 AS area_km2, "
             "ST_Y(ST_PointOnSurface(geom)) AS lat, ST_X(ST_PointOnSurface(geom)) AS lon "
             "FROM gv_district_boundaries WHERE region_id = :r"),
        {"r": region_id},
    )).mappings().first()
    if row is None:
        return None
    return {
        "type": "Feature",
        "geometry": row["geometry"],
        "properties": {
            "region_id": row["region_id"], "district": row["district"], "province": row["province"],
            "area_km2": row["area_km2"], "source": row["source"],
            "simplify_metres": row["simplify_metres"], "loaded_at": _iso(row["loaded_at"]),
            "label_lat": row["lat"], "label_lon": row["lon"],
        },
    }


LOCALITY_LEVELS = ("tehsil", "union_council", "mouza", "village")


async def locality_coverage(db: AsyncSession, region_ids: Optional[list[str]] = None) -> dict[str, Any]:
    params: dict[str, Any] = {}
    where = ""
    if region_ids is not None:
        where = "WHERE region_id = ANY(:r)"
        params["r"] = region_ids or [""]
    rows = (await db.execute(
        text(f"SELECT level, count(*) AS n, array_agg(DISTINCT source) AS sources FROM gv_admin_localities {where} GROUP BY level"),
        params,
    )).all()
    by_level = {level: {"count": n, "sources": sources} for level, n, sources in rows}
    src = (await db.execute(
        text("SELECT source, simplify_metres, max(loaded_at) AS loaded_at, count(*) AS districts "
             "FROM gv_district_boundaries GROUP BY 1, 2 ORDER BY 4 DESC LIMIT 1")
    )).mappings().first()
    return {
        "levels": [
            {"level": level, "available": level in by_level, "count": by_level.get(level, {}).get("count", 0),
             "sources": by_level.get(level, {}).get("sources", [])}
            for level in LOCALITY_LEVELS
        ],
        "districts": ({k: _iso(v) for k, v in src.items()} if src else None),
    }


async def search_localities(db: AsyncSession, q: str, region_ids: Optional[list[str]], limit: int = 20) -> list[dict[str, Any]]:
    params: dict[str, Any] = {"q": f"%{q.lower()}%", "lim": limit}
    scope = ""
    if region_ids is not None:
        scope = "AND l.region_id = ANY(:r)"
        params["r"] = region_ids or [""]
    rows = (await db.execute(
        text(f"""
        SELECT l.id, l.level, l.name, l.name_alt, l.parent_name, l.region_id, s.district, l.source,
               ST_Y(ST_PointOnSurface(l.geom)) AS lat, ST_X(ST_PointOnSurface(l.geom)) AS lon,
               ST_AsGeoJSON(l.geom, 6)::json AS geometry
          FROM gv_admin_localities l LEFT JOIN gv_region_geometry_stats s ON s.region_id = l.region_id
         WHERE (lower(l.name) LIKE :q OR lower(coalesce(l.name_alt, '')) LIKE :q) {scope}
         ORDER BY similarity(lower(l.name), :raw) DESC, l.name LIMIT :lim
        """),
        {**params, "raw": q.lower()},
    )).mappings().all()
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- officers
async def officers_for_region(db: AsyncSession, region_id: Optional[str] = None) -> list[dict[str, Any]]:
    """Active field officers (of one district, or all) with their open workload."""
    params: dict[str, Any] = {"open": list(lifecycle.ACTIVE)}
    where = "u.role = 'field_officer' AND u.is_active"
    if region_id:
        where += " AND EXISTS (SELECT 1 FROM gv_officer_districts o WHERE o.user_id = u.id AND o.region_id = :rid)"
        params["rid"] = region_id
    rows = (await db.execute(
        text(f"""
        SELECT u.id, u.username, u.full_name, u.email,
               (SELECT array_agg(o.region_id ORDER BY o.region_id) FROM gv_officer_districts o WHERE o.user_id = u.id) AS region_ids,
               (SELECT count(*) FROM gv_inspections i WHERE i.assigned_to = u.id AND i.status = ANY(:open)) AS open_tasks
          FROM users u WHERE {where} ORDER BY u.username
        """),
        params,
    )).mappings().all()
    return [{**dict(r), "region_ids": list(r["region_ids"] or [])} for r in rows]


async def pick_officer(db: AsyncSession, region_id: str) -> Optional[dict[str, Any]]:
    """The district's officer with the fewest open tasks (ties: username)."""
    officers = await officers_for_region(db, region_id)
    if not officers:
        return None
    return sorted(officers, key=lambda o: (o["open_tasks"], o["username"]))[0]


async def officer_has_region(db: AsyncSession, user_id: str, region_id: str) -> bool:
    return bool(await db.scalar(
        text("SELECT 1 FROM gv_officer_districts WHERE user_id = :u AND region_id = :r"),
        {"u": user_id, "r": region_id},
    ))


async def admin_user_ids(db: AsyncSession) -> list[str]:
    rows = await db.execute(text("SELECT id FROM users WHERE role IN ('admin','super_admin') AND is_active"))
    return [r[0] for r in rows.all()]


# ---------------------------------------------------------------- inspections
INSPECTION_COLUMNS = """
  i.inspection_id, i.source, i.status, i.hazard, i.title, i.instructions, i.observations, i.priority,
  i.due_at, i.region_id, s.district, s.province, i.precision,
  ST_Y(i.location) AS latitude, ST_X(i.location) AS longitude,
  i.area_ha, i.containment, i.position_source, i.gps_accuracy_m, i.position_adjusted,
  i.locality_id, i.detection_id, i.assigned_to, au.username AS assigned_username,
  au.full_name AS assigned_name, i.assigned_by, i.assigned_at, i.created_by, i.created_by_user_id,
  i.created_at, i.updated_at, i.accepted_at, i.started_at, i.submitted_at, i.reviewed_by,
  i.reviewed_at, i.review_notes, i.closed_at,
  ST_Y(ST_PointOnSurface(db.geom)) AS district_lat, ST_X(ST_PointOnSurface(db.geom)) AS district_lon
"""
INSPECTION_FROM = """
  FROM gv_inspections i
  JOIN gv_region_geometry_stats s ON s.region_id = i.region_id
  LEFT JOIN gv_district_boundaries db ON db.region_id = i.region_id
  LEFT JOIN users au ON au.id = i.assigned_to
"""


def _iso(value: Any) -> Any:
    return value.isoformat() if hasattr(value, "isoformat") else value


def inspection_json(row: dict[str, Any]) -> dict[str, Any]:
    out = {k: _iso(v) for k, v in row.items() if k != "boundary"}
    out["status_label"] = lifecycle.STATUS_LABEL.get(row["status"], row["status"])
    if "boundary" in row:
        out["boundary"] = row["boundary"]
    return out


async def get_inspection(db: AsyncSession, inspection_id: str, *, with_boundary: bool = True,
                         for_update: bool = False) -> Optional[dict[str, Any]]:
    cols = INSPECTION_COLUMNS + (", ST_AsGeoJSON(i.boundary, 6)::json AS boundary" if with_boundary else "")
    lock = " FOR UPDATE OF i" if for_update else ""
    row = (await db.execute(
        text(f"SELECT {cols} {INSPECTION_FROM} WHERE i.inspection_id = :id{lock}"), {"id": inspection_id}
    )).mappings().first()
    return dict(row) if row else None


async def list_inspections(db: AsyncSession, *, where: str = "TRUE", params: Optional[dict[str, Any]] = None,
                           limit: int = 500, with_boundary: bool = False) -> list[dict[str, Any]]:
    cols = INSPECTION_COLUMNS + (", ST_AsGeoJSON(i.boundary, 5)::json AS boundary" if with_boundary else "")
    rows = (await db.execute(
        text(f"SELECT {cols} {INSPECTION_FROM} WHERE {where} ORDER BY i.updated_at DESC LIMIT :lim"),
        {**(params or {}), "lim": limit},
    )).mappings().all()
    return [dict(r) for r in rows]


async def find_duplicate(db: AsyncSession, *, hazard: str, region_id: str, lat: Optional[float],
                         lon: Optional[float], boundary: Optional[dict[str, Any]], radius_m: float,
                         exclude: Optional[str] = None) -> Optional[dict[str, Any]]:
    """An open inspection of the same hazard at (nearly) the same place."""
    if lat is None and boundary is None:
        return None
    params: dict[str, Any] = {"hz": hazard, "rid": region_id, "open": list(lifecycle.OPEN),
                              "rad": radius_m, "ex": exclude or ""}
    conds = []
    if lat is not None:
        params.update(lat=lat, lon=lon)
        conds.append("ST_DWithin(i.location::geography, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography, :rad)")
    if boundary is not None:
        params["b"] = json.dumps(boundary)
        conds.append("(i.boundary IS NOT NULL AND ST_Intersects(i.boundary, ST_SetSRID(ST_GeomFromGeoJSON(:b), 4326)))")
    row = (await db.execute(
        text(f"""SELECT i.inspection_id, i.status, i.title FROM gv_inspections i
                 WHERE i.hazard = :hz AND i.region_id = :rid AND i.status = ANY(:open)
                   AND i.inspection_id <> :ex AND ({' OR '.join(conds)})
                 ORDER BY i.created_at LIMIT 1"""),
        params,
    )).mappings().first()
    return dict(row) if row else None


async def insert_inspection(db: AsyncSession, values: dict[str, Any]) -> str:
    """Insert one inspection. `location` is (lat, lon) or None; `boundary` GeoJSON or None."""
    inspection_id = values.get("inspection_id") or new_id("INS")
    loc = values.pop("location", None)
    boundary = values.pop("boundary", None)
    boundary_sql = values.pop("boundary_sql", None)
    cols = dict(values, inspection_id=inspection_id)
    names = list(cols)
    exprs = [f":{n}" for n in names]
    params = dict(cols)
    if loc is not None:
        names.append("location")
        exprs.append("ST_SetSRID(ST_MakePoint(:_lon, :_lat), 4326)")
        params["_lat"], params["_lon"] = loc
    if boundary is not None:
        names.append("boundary")
        exprs.append("ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:_b), 4326))")
        params["_b"] = json.dumps(boundary)
    elif boundary_sql is not None:
        names.append("boundary")
        exprs.append(boundary_sql)
    await db.execute(
        text(f"INSERT INTO gv_inspections ({', '.join(names)}) VALUES ({', '.join(exprs)})"), params
    )
    return inspection_id


async def update_inspection(db: AsyncSession, inspection_id: str, values: dict[str, Any]) -> None:
    if not values:
        return
    sets = ", ".join(f"{k} = :{k}" for k in values)
    await db.execute(text(f"UPDATE gv_inspections SET {sets} WHERE inspection_id = :_id"),
                     {**values, "_id": inspection_id})


async def history(db: AsyncSession, inspection_id: str) -> list[dict[str, Any]]:
    rows = (await db.execute(
        text("""SELECT e.id, e.occurred_at, e.actor, e.actor_role, e.action, e.from_status, e.to_status,
                       e.from_officer, fo.username AS from_officer_username, e.to_officer,
                       t.username AS to_officer_username, e.remarks
                  FROM gv_inspection_events e
                  LEFT JOIN users fo ON fo.id = e.from_officer
                  LEFT JOIN users t ON t.id = e.to_officer
                 WHERE e.inspection_id = :id ORDER BY e.occurred_at, e.id"""),
        {"id": inspection_id},
    )).mappings().all()
    return [{k: _iso(v) for k, v in r.items()} for r in rows]


async def reports(db: AsyncSession, inspection_id: str) -> list[dict[str, Any]]:
    rows = (await db.execute(
        text("""SELECT id, submitted_by, submitted_at, observed_at, ST_Y(location) AS latitude,
                       ST_X(location) AS longitude, gps_accuracy_m, position_source, position_adjusted,
                       containment, ST_AsGeoJSON(boundary, 6)::json AS boundary, area_ha,
                       observed_condition, severity, drought_findings, flood_findings, stress_findings,
                       notes, verification_result
                  FROM gv_inspection_reports WHERE inspection_id = :id ORDER BY submitted_at, id"""),
        {"id": inspection_id},
    )).mappings().all()
    return [{k: _iso(v) for k, v in r.items()} for r in rows]


async def evidence(db: AsyncSession, inspection_id: str) -> list[dict[str, Any]]:
    rows = (await db.execute(
        text("""SELECT id, report_id, content_type, size_bytes, sha256, latitude, longitude, caption,
                       uploaded_by, uploaded_at FROM gv_inspection_evidence
                 WHERE inspection_id = :id ORDER BY id"""),
        {"id": inspection_id},
    )).mappings().all()
    return [{k: _iso(v) for k, v in r.items()} for r in rows]


async def detection(db: AsyncSession, detection_id: Optional[str], *, with_geom: bool = False) -> Optional[dict[str, Any]]:
    if not detection_id:
        return None
    geom = ", ST_AsGeoJSON(d.geom, 5)::json AS geometry" if with_geom else ""
    row = (await db.execute(
        text(f"""SELECT d.detection_id, d.hazard, d.region_id, s.district, s.province, d.source_table, d.source_id,
                        d.source_dataset, d.model_version, d.observed_on, d.detected_at, d.severity, d.score,
                        d.confidence, d.affected_area_km2, d.precision, ST_Y(d.location) AS latitude,
                        ST_X(d.location) AS longitude, d.environment, d.evidence, d.status, d.decided_by,
                        d.decided_at, d.decision_notes {geom}
                   FROM gv_inspection_detections d JOIN gv_region_geometry_stats s ON s.region_id = d.region_id
                  WHERE d.detection_id = :id"""),
        {"id": detection_id},
    )).mappings().first()
    return {k: _iso(v) for k, v in row.items()} if row else None


# ---------------------------------------------------------------- notifications
async def notify(db: AsyncSession, user_ids: Iterable[str], *, kind: str, message: str,
                 inspection_id: Optional[str] = None) -> list[int]:
    ids: list[int] = []
    for uid in dict.fromkeys(u for u in user_ids if u):
        nid = await db.scalar(
            text("INSERT INTO gv_inspection_notifications (user_id, inspection_id, kind, message) "
                 "VALUES (:u, :i, :k, :m) RETURNING id"),
            {"u": uid, "i": inspection_id, "k": kind, "m": message[:2000]},
        )
        ids.append(nid)
    return ids


async def notifications(db: AsyncSession, user_id: str, *, unread_only: bool = False, limit: int = 50) -> dict[str, Any]:
    rows = (await db.execute(
        text(f"""SELECT id, inspection_id, kind, message, created_at, read_at, email_status
                   FROM gv_inspection_notifications WHERE user_id = :u
                   {'AND read_at IS NULL' if unread_only else ''}
                  ORDER BY created_at DESC LIMIT :lim"""),
        {"u": user_id, "lim": limit},
    )).mappings().all()
    unread = await db.scalar(
        text("SELECT count(*) FROM gv_inspection_notifications WHERE user_id = :u AND read_at IS NULL"), {"u": user_id}
    )
    return {"unread": unread or 0, "notifications": [{k: _iso(v) for k, v in r.items()} for r in rows]}


async def mark_notifications_read(db: AsyncSession, user_id: str, ids: Optional[list[int]]) -> int:
    if ids:
        res = await db.execute(
            text("UPDATE gv_inspection_notifications SET read_at = now() "
                 "WHERE user_id = :u AND read_at IS NULL AND id = ANY(:ids)"),
            {"u": user_id, "ids": ids},
        )
    else:
        res = await db.execute(
            text("UPDATE gv_inspection_notifications SET read_at = now() WHERE user_id = :u AND read_at IS NULL"),
            {"u": user_id},
        )
    return res.rowcount or 0
