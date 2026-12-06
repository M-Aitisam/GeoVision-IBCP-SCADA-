"""Field Operations: AI candidates, admin assignments, officer discoveries, inspections.

Two routers:

* ``admin_router`` at /field-ops — administrators (admin, super_admin).
* ``officer_router`` at /officer/ops — field officers, inside the /officer
  prefix that app.core.deps.field_officer_may_call already confines an
  officer's token to.

Authorisation is layered. The API checks role, district assignment and task
ownership on every call. The database then re-checks what matters most on its
own (migration 0025): location inside the inspection's district, the assigned
officer holding that district, legal status transitions, append-only history
and evidence. The tables have RLS on with no anon/authenticated grants, so the
only path to them is this API.
"""
from __future__ import annotations

import hashlib
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, Body, Depends, File, Form, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints.officer import assigned_region_ids
from app.core.deps import FIELD_OFFICER, require_admin, require_field_officer
from app.databases.timestampdb.intelligence import AuditLog
from app.db.database import get_db
from app.db.models import User
from app.services import field_photos
from app.services.fieldops import detection as detection_service
from app.services.fieldops import geo, lifecycle, repo

logger = logging.getLogger(__name__)

admin_router = APIRouter()
officer_router = APIRouter()

HAZARDS = ("flood", "drought", "crop_stress", "other")
PRIORITIES = ("low", "normal", "high", "urgent")
CONDITIONS = ("normal", "drought_affected", "flood_affected", "crop_stress", "mixed",
              "not_agricultural", "not_accessible")
RESULTS = ("confirmed", "partially_confirmed", "not_confirmed", "inconclusive")
SEVERITIES = ("low", "moderate", "high", "critical")
MAX_EVIDENCE_PER_INSPECTION = 20
EVIDENCE_STATUSES = ("pending_approval", "accepted", "in_progress", "submitted")


# ---------------------------------------------------------------- helpers
@asynccontextmanager
async def db_rules(db: AsyncSession):
    """Turn a rule the database refused into a 422/409 the user can read."""
    try:
        yield
    except DBAPIError as exc:
        await db.rollback()
        if repo.is_unique_violation(exc):
            raise HTTPException(status_code=409, detail="an open inspection already exists for this detection") from None
        message = repo.db_rule_message(exc)
        if message:
            raise HTTPException(status_code=422, detail=message) from None
        raise
    except (geo.GeometryError, lifecycle.TransitionError) as exc:
        await db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Any) -> Any:
    return value.isoformat() if hasattr(value, "isoformat") else value


async def _audit(db: AsyncSession, user: User, action: str, entity_id: str, detail: dict[str, Any]) -> None:
    db.add(AuditLog(actor=user.username, actor_role=user.role, action=action,
                    entity_type="inspection", entity_id=entity_id, detail=detail))


async def _deliver_email(db: AsyncSession, notification_ids: list[int]) -> None:
    """Best-effort email for assignment notices; the in-app notice is the record."""
    if not notification_ids:
        return
    from app.services.notifications import channels  # local: optional dependency chain

    rows = (await db.execute(
        text("""SELECT n.id, n.message, n.inspection_id, u.email FROM gv_inspection_notifications n
                JOIN users u ON u.id = n.user_id WHERE n.id = ANY(:ids)"""),
        {"ids": notification_ids},
    )).mappings().all()
    for r in rows:
        if not r["email"]:
            continue
        result = await channels.send_email(
            to_email=r["email"], subject=f"GeoVision field inspection {r['inspection_id'] or ''}".strip(),
            text_body=r["message"] + "\n\nOpen the GeoVision field officer dashboard to see the location.",
        )
        await db.execute(
            text("UPDATE gv_inspection_notifications SET email_status = :s, email_error = :e WHERE id = :i"),
            {"s": result.status, "e": (result.error or "")[:500] or None, "i": r["id"]},
        )
    await db.commit()


def _evidence_url(prefix: str, inspection_id: str, evidence_id: int) -> str:
    return f"{prefix}/inspections/{inspection_id}/evidence/{evidence_id}"


async def _detail(db: AsyncSession, row: dict[str, Any], url_prefix: str) -> dict[str, Any]:
    out = repo.inspection_json(row)
    ev = await repo.evidence(db, row["inspection_id"])
    for e in ev:
        e["url"] = _evidence_url(url_prefix, row["inspection_id"], e["id"])
    out["history"] = await repo.history(db, row["inspection_id"])
    out["reports"] = await repo.reports(db, row["inspection_id"])
    out["evidence"] = ev
    out["detection"] = await repo.detection(db, row.get("detection_id"))
    out["gps_quality"] = geo.gps_quality(row.get("gps_accuracy_m")) if row.get("position_source") == "gps" else None
    return out


# ---------------------------------------------------------------- request models
class LocationIn(BaseModel):
    latitude: float = Field(..., ge=-90, le=90)
    longitude: float = Field(..., ge=-180, le=180)
    position_source: Literal["gps", "map_pin", "coordinates", "locality"] = "map_pin"
    gps_accuracy_m: Optional[float] = Field(default=None, ge=0, le=100_000)
    position_adjusted: bool = False

    @model_validator(mode="after")
    def _source(self):
        geo.check_position_source(self.position_source, self.gps_accuracy_m, self.position_adjusted)
        return self


def _due(v: Optional[datetime]) -> Optional[datetime]:
    if v is None:
        return v
    if v.tzinfo is None:
        v = v.replace(tzinfo=timezone.utc)
    if v < _now() - timedelta(minutes=5):
        raise ValueError("the deadline is in the past")
    return v


class CreateInspectionIn(BaseModel):
    region_id: Optional[str] = Field(default=None, max_length=64)
    hazard: Literal["flood", "drought", "crop_stress", "other"]
    title: str = Field(..., min_length=3, max_length=200)
    instructions: Optional[str] = Field(default=None, max_length=4000)
    priority: Literal["low", "normal", "high", "urgent"] = "normal"
    due_at: Optional[datetime] = None
    officer_id: Optional[str] = Field(default=None, max_length=36)
    location: Optional[LocationIn] = None
    boundary: Optional[dict[str, Any]] = None
    locality_id: Optional[int] = None
    allow_duplicate: bool = False
    remarks: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("due_at")
    @classmethod
    def _deadline(cls, v: Optional[datetime]) -> Optional[datetime]:
        return _due(v)

    @model_validator(mode="after")
    def _where(self):
        if self.location is None and self.boundary is None:
            raise ValueError("place a map pin, enter coordinates or draw a land boundary")
        if self.allow_duplicate and not (self.remarks and len(self.remarks.strip()) >= 3):
            raise ValueError("creating a duplicate on purpose needs remarks explaining why")
        return self


class DiscoveryIn(BaseModel):
    region_id: str = Field(..., max_length=64)
    hazard: Literal["flood", "drought", "crop_stress", "other"]
    title: str = Field(..., min_length=3, max_length=200)
    observations: str = Field(..., min_length=3, max_length=4000)
    priority: Literal["low", "normal", "high", "urgent"] = "normal"
    location: LocationIn
    boundary: Optional[dict[str, Any]] = None


class ApproveIn(BaseModel):
    officer_id: Optional[str] = Field(default=None, max_length=36)
    priority: Optional[Literal["low", "normal", "high", "urgent"]] = None
    due_at: Optional[datetime] = None
    instructions: Optional[str] = Field(default=None, max_length=4000)
    remarks: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("due_at")
    @classmethod
    def _deadline(cls, v: Optional[datetime]) -> Optional[datetime]:
        return _due(v)


class RemarksIn(BaseModel):
    remarks: str = Field(..., min_length=3, max_length=2000)


class OptionalRemarksIn(BaseModel):
    remarks: Optional[str] = Field(default=None, max_length=2000)


class ReassignIn(BaseModel):
    officer_id: str = Field(..., max_length=36)
    remarks: str = Field(..., min_length=3, max_length=2000)


class ReviewIn(BaseModel):
    action: Literal["start_review", "verify", "reject", "return"]
    remarks: Optional[str] = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def _needs_remarks(self):
        if self.action in ("reject", "return") and not (self.remarks and len(self.remarks.strip()) >= 3):
            raise ValueError("rejecting or returning work needs remarks for the officer")
        return self


class ReportIn(BaseModel):
    observed_at: datetime
    location: LocationIn
    boundary: Optional[dict[str, Any]] = None
    observed_condition: Literal["normal", "drought_affected", "flood_affected", "crop_stress", "mixed",
                                "not_agricultural", "not_accessible"]
    severity: Optional[Literal["low", "moderate", "high", "critical"]] = None
    drought_findings: Optional[str] = Field(default=None, max_length=4000)
    flood_findings: Optional[str] = Field(default=None, max_length=4000)
    stress_findings: Optional[str] = Field(default=None, max_length=4000)
    notes: Optional[str] = Field(default=None, max_length=4000)
    verification_result: Literal["confirmed", "partially_confirmed", "not_confirmed", "inconclusive"]

    @field_validator("observed_at")
    @classmethod
    def _not_future(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        if v > _now() + timedelta(minutes=5):
            raise ValueError("observed_at cannot be in the future")
        if v < _now() - timedelta(days=60):
            raise ValueError("observed_at is more than 60 days ago")
        return v

    @model_validator(mode="after")
    def _source(self):
        if self.location.position_source == "locality":
            raise ValueError("a field report needs the position where you stood: GPS, a map pin or coordinates")
        return self


class DetectionTaskIn(BaseModel):
    officer_id: Optional[str] = Field(default=None, max_length=36)
    priority: Optional[Literal["low", "normal", "high", "urgent"]] = None
    due_at: Optional[datetime] = None
    instructions: Optional[str] = Field(default=None, max_length=4000)
    remarks: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("due_at")
    @classmethod
    def _deadline(cls, v: Optional[datetime]) -> Optional[datetime]:
        return _due(v)


class SettingsIn(BaseModel):
    ai_task_policy: Optional[Literal["require_approval", "auto_assign"]] = None
    officer_discovery_policy: Optional[Literal["require_approval", "auto_assign"]] = None
    ai_min_flood_patch_km2: Optional[float] = Field(default=None, ge=0.01, le=1000)
    ai_max_flood_patches_per_district: Optional[int] = Field(default=None, ge=1, le=20)
    ai_max_age_days: Optional[int] = Field(default=None, ge=1, le=730)
    duplicate_radius_m: Optional[float] = Field(default=None, ge=10, le=5000)
    border_margin_m: Optional[float] = Field(default=None, ge=0, le=2000)


# ---------------------------------------------------------------- geometry prep
def _prepare_geometry(location: Optional[LocationIn], boundary: Optional[dict[str, Any]], *,
                      manual: bool = True) -> tuple[Optional[tuple[float, float]], Optional[dict[str, Any]], str]:
    poly = geo.normalise_polygon(boundary) if boundary is not None else None
    if poly is not None and manual:
        geo.check_manual_area(poly)
    loc = geo.check_point(location.latitude, location.longitude) if location else None
    precision = "polygon" if poly is not None else "point"
    return loc, poly, precision


async def _resolve_region(db: AsyncSession, region_id: Optional[str], loc: Optional[tuple[float, float]],
                          poly: Optional[dict[str, Any]]) -> str:
    if region_id:
        exists = await db.scalar(text("SELECT 1 FROM gv_district_boundaries WHERE region_id = :r"), {"r": region_id})
        if not exists:
            raise HTTPException(status_code=422, detail=f"unknown district {region_id}")
        return region_id
    probe = loc
    if probe is None and poly is not None:
        ring = poly["coordinates"][0][0]
        probe = (sum(p[1] for p in ring[:-1]) / (len(ring) - 1), sum(p[0] for p in ring[:-1]) / (len(ring) - 1))
    found = await repo.district_at(db, *probe) if probe else None
    if not found:
        raise HTTPException(status_code=422, detail="the location is not inside any district of the monitored area")
    return found["region_id"]


# ================================================================= GEOGRAPHY (both)
async def _reference_status(db: AsyncSession, region_ids: Optional[list[str]]) -> dict[str, Any]:
    cov = await repo.locality_coverage(db, region_ids)
    missing = [lvl["level"] for lvl in cov["levels"] if not lvl["available"]]
    return {
        **cov,
        "hierarchy": ["country", "province", "district", "tehsil", "union_council", "mouza/village", "gps", "polygon"],
        "available": ["country", "province", "district", "gps", "polygon"]
        + [lvl["level"] for lvl in cov["levels"] if lvl["available"]],
        "missing": missing,
        "note": (
            "District boundaries are FAO GAUL 2015 level 2 (simplified to 1 km). "
            + ("Tehsil, union council and mouza/village boundaries are not loaded: no reliable dataset of those "
               "levels is stored in this project, so locality search is unavailable for them. "
               if missing else "")
        ),
    }


@admin_router.get("/geo/reference-status")
async def admin_reference_status(db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    return await _reference_status(db, None)


@officer_router.get("/geo/reference-status")
async def officer_reference_status(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    return await _reference_status(db, await assigned_region_ids(db, user))


async def _locate(db: AsyncSession, lat: float, lon: float, region_id: Optional[str]) -> dict[str, Any]:
    with_geo = geo.check_point(lat, lon)
    found = await repo.district_at(db, *with_geo)
    settings = await repo.get_settings(db)
    out: dict[str, Any] = {"latitude": lat, "longitude": lon, "district": found}
    if region_id:
        out["containment"] = await repo.containment(db, region_id, lat, lon, float(settings["border_margin_m"]))
    return out


@admin_router.get("/geo/locate")
async def admin_locate(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
                       region_id: Optional[str] = Query(None, max_length=64),
                       db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    return await _locate(db, lat, lon, region_id)


@officer_router.get("/geo/locate")
async def officer_locate(lat: float = Query(..., ge=-90, le=90), lon: float = Query(..., ge=-180, le=180),
                         region_id: Optional[str] = Query(None, max_length=64),
                         db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    out = await _locate(db, lat, lon, region_id)
    mine = await assigned_region_ids(db, user)
    out["in_my_districts"] = bool(out["district"] and out["district"]["region_id"] in mine)
    return out


@admin_router.get("/geo/localities")
async def admin_localities(q: str = Query(..., min_length=2, max_length=80), region_id: Optional[str] = Query(None),
                           db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    results = await repo.search_localities(db, q, [region_id] if region_id else None)
    return {"results": results, "reference": await _reference_status(db, None)}


@officer_router.get("/geo/localities")
async def officer_localities(q: str = Query(..., min_length=2, max_length=80),
                             db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    mine = await assigned_region_ids(db, user)
    return {"results": await repo.search_localities(db, q, mine), "reference": await _reference_status(db, mine)}


@admin_router.get("/geo/districts/{region_id}/boundary")
async def admin_boundary(region_id: str, db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    feature = await repo.district_boundary(db, region_id)
    if feature is None:
        raise HTTPException(status_code=404, detail="no boundary stored for this district")
    return feature


@officer_router.get("/geo/districts/{region_id}/boundary")
async def officer_boundary(region_id: str, db: AsyncSession = Depends(get_db),
                           user: User = Depends(require_field_officer)):
    if region_id not in await assigned_region_ids(db, user):
        raise HTTPException(status_code=403, detail="this district is not assigned to your account")
    feature = await repo.district_boundary(db, region_id)
    if feature is None:
        raise HTTPException(status_code=404, detail="no boundary stored for this district")
    return feature


async def _environment(db: AsyncSession, region_id: str, lat: Optional[float], lon: Optional[float]) -> dict[str, Any]:
    env = await detection_service.environment_snapshot(db, region_id)
    point: dict[str, Any] = {}
    if lat is not None and lon is not None:
        geo.check_point(lat, lon)
        hit = (await db.execute(
            text("""
            WITH latest AS (
              SELECT id, observation_date, geometry FROM gv_flood_extent
               WHERE region_id = :r AND status = 'ok' ORDER BY observation_date DESC, id DESC LIMIT 1
            )
            SELECT l.observation_date,
                   EXISTS (
                     SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.geometry->'features') = 'array'
                                                             THEN l.geometry->'features' ELSE '[]'::jsonb END) f
                      WHERE f->'geometry'->>'type' IN ('Polygon','MultiPolygon')
                        AND ST_Covers(ST_SetSRID(ST_GeomFromGeoJSON((f->'geometry')::text), 4326),
                                      ST_SetSRID(ST_MakePoint(:lon, :lat), 4326))
                   ) AS inside
              FROM latest l
            """),
            {"r": region_id, "lat": lat, "lon": lon},
        )).mappings().first()
        point = {
            "latitude": lat, "longitude": lon,
            "flood_extent": ({"observation_date": _iso(hit["observation_date"]), "inside_mapped_inundation": hit["inside"]}
                             if hit else {"observation_date": None, "inside_mapped_inundation": None,
                                          "note": "no radar flood check has been run for this district"}),
        }
    return {"region_id": region_id, **env, "point": point or None}


@admin_router.get("/environment")
async def admin_environment(region_id: str = Query(..., max_length=64), lat: Optional[float] = Query(None),
                            lon: Optional[float] = Query(None), db: AsyncSession = Depends(get_db),
                            _u: User = Depends(require_admin)):
    return await _environment(db, region_id, lat, lon)


@officer_router.get("/environment")
async def officer_environment(region_id: str = Query(..., max_length=64), lat: Optional[float] = Query(None),
                              lon: Optional[float] = Query(None), db: AsyncSession = Depends(get_db),
                              user: User = Depends(require_field_officer)):
    if region_id not in await assigned_region_ids(db, user):
        raise HTTPException(status_code=403, detail="this district is not assigned to your account")
    return await _environment(db, region_id, lat, lon)


# ================================================================= ADMIN
@admin_router.get("/settings")
async def get_settings(db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    return {"settings": await repo.get_settings(db), "policies": list(repo.POLICIES)}


@admin_router.put("/settings")
async def put_settings(payload: SettingsIn, db: AsyncSession = Depends(get_db), user: User = Depends(require_admin)):
    changes = payload.model_dump(exclude_none=True)
    if not changes:
        raise HTTPException(status_code=422, detail="nothing to change")
    before = await repo.get_settings(db)
    for key, value in changes.items():
        await repo.put_setting(db, key, value, user.username)
    db.add(AuditLog(actor=user.username, actor_role=user.role, action="fieldops.settings",
                    entity_type="fieldops_settings", entity_id="settings",
                    detail={k: {"from": before.get(k), "to": v} for k, v in changes.items()}))
    await db.commit()
    return {"settings": await repo.get_settings(db)}


@admin_router.get("/officers")
async def officers(region_id: Optional[str] = Query(None, max_length=64), db: AsyncSession = Depends(get_db),
                   _u: User = Depends(require_admin)):
    return {"officers": await repo.officers_for_region(db, region_id)}


@admin_router.get("/summary")
async def summary(db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    by = (await db.execute(text("SELECT source, status, count(*) FROM gv_inspections GROUP BY 1, 2"))).all()
    by_status: dict[str, int] = {}
    by_source: dict[str, int] = {}
    for source, st, n in by:
        by_status[st] = by_status.get(st, 0) + n
        by_source[source] = by_source.get(source, 0) + n
    det = dict((await db.execute(text("SELECT status, count(*) FROM gv_inspection_detections GROUP BY 1"))).all())
    coverage = (await db.execute(text("""
        SELECT s.region_id, s.district, s.province,
               (SELECT count(*) FROM gv_officer_districts o JOIN users u ON u.id = o.user_id
                 WHERE o.region_id = s.region_id AND u.is_active AND u.role = 'field_officer') AS officers,
               count(i.inspection_id) AS total,
               count(*) FILTER (WHERE i.status IN ('assigned','accepted','in_progress')) AS active,
               count(*) FILTER (WHERE i.status IN ('created','pending_approval')) AS pending,
               count(*) FILTER (WHERE i.status IN ('submitted','under_review')) AS awaiting_review,
               count(*) FILTER (WHERE i.status = 'verified') AS verified,
               count(*) FILTER (WHERE i.status = 'rejected') AS rejected,
               max(i.updated_at) AS last_activity
          FROM gv_region_geometry_stats s LEFT JOIN gv_inspections i ON i.region_id = s.region_id
         GROUP BY s.region_id, s.district, s.province
        HAVING count(i.inspection_id) > 0
            OR (SELECT count(*) FROM gv_officer_districts o WHERE o.region_id = s.region_id) > 0
         ORDER BY count(i.inspection_id) DESC, s.district
    """))).mappings().all()
    workload = (await db.execute(text("""
        SELECT u.id, u.username, u.full_name, u.is_active,
               (SELECT array_agg(o.region_id ORDER BY o.region_id) FROM gv_officer_districts o WHERE o.user_id = u.id) AS region_ids,
               count(i.inspection_id) FILTER (WHERE i.status IN ('assigned','accepted','in_progress')) AS active,
               count(i.inspection_id) FILTER (WHERE i.status IN ('submitted','under_review')) AS awaiting_review,
               count(i.inspection_id) FILTER (WHERE i.status = 'verified') AS verified,
               count(i.inspection_id) FILTER (WHERE i.status IN ('assigned','accepted','in_progress') AND i.due_at < now()) AS overdue
          FROM users u LEFT JOIN gv_inspections i ON i.assigned_to = u.id
         WHERE u.role = 'field_officer'
         GROUP BY u.id ORDER BY active DESC, u.username
    """))).mappings().all()
    points = (await db.execute(text("""
        SELECT i.inspection_id, i.source, i.status, i.hazard, i.priority, i.title, i.precision, i.region_id,
               s.district, coalesce(ST_Y(i.location), ST_Y(ST_PointOnSurface(b.geom))) AS lat,
               coalesce(ST_X(i.location), ST_X(ST_PointOnSurface(b.geom))) AS lon, i.updated_at
          FROM gv_inspections i JOIN gv_region_geometry_stats s ON s.region_id = i.region_id
          LEFT JOIN gv_district_boundaries b ON b.region_id = i.region_id
         ORDER BY i.updated_at DESC LIMIT 2000
    """))).mappings().all()
    return {
        "checked_at": _now().isoformat(),
        "totals": {
            "inspections": sum(by_status.values()),
            "ai_generated": by_source.get("ai", 0),
            "admin_created": by_source.get("admin", 0),
            "officer_discovered": by_source.get("officer", 0),
            "pending_approval": by_status.get("pending_approval", 0) + by_status.get("created", 0),
            "active": sum(by_status.get(s, 0) for s in lifecycle.ACTIVE),
            "awaiting_review": by_status.get("submitted", 0) + by_status.get("under_review", 0),
            "completed": by_status.get("verified", 0),
            "rejected": by_status.get("rejected", 0),
            "cancelled": by_status.get("cancelled", 0),
        },
        "by_status": by_status,
        "by_source": by_source,
        "detections": {"candidate": det.get("candidate", 0), "tasked": det.get("tasked", 0),
                       "dismissed": det.get("dismissed", 0)},
        "coverage": [{k: _iso(v) for k, v in r.items()} for r in coverage],
        "workload": [{**{k: _iso(v) for k, v in r.items()}, "region_ids": list(r["region_ids"] or [])} for r in workload],
        "points": [{k: _iso(v) for k, v in r.items()} for r in points],
    }


@admin_router.get("/inspections")
async def admin_list(status_: Optional[str] = Query(None, alias="status", max_length=200),
                     source: Optional[str] = Query(None, pattern="^(ai|admin|officer)$"),
                     region_id: Optional[str] = Query(None, max_length=64),
                     officer_id: Optional[str] = Query(None, max_length=36),
                     limit: int = Query(300, ge=1, le=1000),
                     db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    conds, params = ["TRUE"], {}
    if status_:
        wanted = [s for s in status_.split(",") if s in lifecycle.STATUSES]
        conds.append("i.status = ANY(:st)")
        params["st"] = wanted or [""]
    if source:
        conds.append("i.source = :src")
        params["src"] = source
    if region_id:
        conds.append("i.region_id = :rid")
        params["rid"] = region_id
    if officer_id:
        conds.append("i.assigned_to = :oid")
        params["oid"] = officer_id
    rows = await repo.list_inspections(db, where=" AND ".join(conds), params=params, limit=limit)
    return {"count": len(rows), "inspections": [repo.inspection_json(r) for r in rows]}


async def _admin_row(db: AsyncSession, inspection_id: str, *, for_update: bool = False) -> dict[str, Any]:
    row = await repo.get_inspection(db, inspection_id, for_update=for_update)
    if row is None:
        raise HTTPException(status_code=404, detail="no such inspection")
    return row


@admin_router.get("/inspections/{inspection_id}")
async def admin_detail(inspection_id: str, db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


@admin_router.post("/inspections", status_code=201)
async def admin_create(payload: CreateInspectionIn, db: AsyncSession = Depends(get_db),
                       user: User = Depends(require_admin)):
    async with db_rules(db):
        loc, poly, precision = _prepare_geometry(payload.location, payload.boundary)
        region_id = await _resolve_region(db, payload.region_id, loc, poly)
        settings = await repo.get_settings(db)
        if payload.officer_id and not await repo.officer_has_region(db, payload.officer_id, region_id):
            raise HTTPException(status_code=422, detail="the chosen officer is not assigned to this district")
        dup = await repo.find_duplicate(db, hazard=payload.hazard, region_id=region_id,
                                        lat=loc[0] if loc else None, lon=loc[1] if loc else None,
                                        boundary=poly, radius_m=float(settings["duplicate_radius_m"]))
        if dup and not payload.allow_duplicate:
            raise HTTPException(status_code=409, detail={
                "message": f"an open {payload.hazard} inspection already covers this place ({dup['inspection_id']})",
                "duplicate_of": dup["inspection_id"]})
        status_ = "assigned" if payload.officer_id else "created"
        remarks = payload.remarks
        if dup:
            remarks = f"duplicate of {dup['inspection_id']} created deliberately: {payload.remarks}"
        await repo.set_actor(db, actor=user.username, role=user.role, action="create", remarks=remarks)
        inspection_id = await repo.insert_inspection(db, {
            "source": "admin", "status": status_, "hazard": payload.hazard, "title": payload.title,
            "instructions": payload.instructions, "priority": payload.priority, "due_at": payload.due_at,
            "region_id": region_id, "precision": precision,
            "position_source": payload.location.position_source if payload.location else "map_pin",
            "gps_accuracy_m": payload.location.gps_accuracy_m if payload.location else None,
            "position_adjusted": payload.location.position_adjusted if payload.location else False,
            "locality_id": payload.locality_id,
            "assigned_to": payload.officer_id, "assigned_by": user.username if payload.officer_id else None,
            "assigned_at": _now() if payload.officer_id else None,
            "created_by": user.username, "created_by_user_id": user.id,
            "location": loc, "boundary": poly,
        })
        notes = []
        if payload.officer_id:
            notes = await repo.notify(db, [payload.officer_id], kind="assigned", inspection_id=inspection_id,
                                      message=f"New inspection assigned to you: {payload.title}")
        await _audit(db, user, "inspection.create", inspection_id, {"region_id": region_id, "officer": payload.officer_id})
        await db.commit()
    await _deliver_email(db, notes)
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


async def _assign(db: AsyncSession, user: User, row: dict[str, Any], officer_id: str, *, action: str,
                  remarks: Optional[str], extra: Optional[dict[str, Any]] = None) -> list[int]:
    if not await repo.officer_has_region(db, officer_id, row["region_id"]):
        raise HTTPException(status_code=422, detail="the chosen officer is not assigned to this district")
    lifecycle.require_transition(row["status"], "assigned")
    await repo.set_actor(db, actor=user.username, role=user.role, action=action, remarks=remarks)
    values = {"status": "assigned", "assigned_to": officer_id, "assigned_by": user.username,
              "assigned_at": _now(), "accepted_at": None, "started_at": None, **(extra or {})}
    await repo.update_inspection(db, row["inspection_id"], values)
    notes = await repo.notify(db, [officer_id], kind="assigned", inspection_id=row["inspection_id"],
                              message=f"Inspection assigned to you: {row['title']}")
    if row.get("assigned_to") and row["assigned_to"] != officer_id:
        await repo.notify(db, [row["assigned_to"]], kind="reassigned_away", inspection_id=row["inspection_id"],
                          message=f"Inspection {row['inspection_id']} was reassigned to another officer"
                                  + (f": {remarks}" if remarks else ""))
    return notes


@admin_router.post("/inspections/{inspection_id}/approve")
async def approve(inspection_id: str, payload: ApproveIn, db: AsyncSession = Depends(get_db),
                  user: User = Depends(require_admin)):
    async with db_rules(db):
        row = await _admin_row(db, inspection_id, for_update=True)
        if row["status"] not in ("pending_approval", "created"):
            raise HTTPException(status_code=409, detail=f"only a pending inspection can be approved (this one is {row['status']})")
        officer_id = payload.officer_id or row.get("assigned_to") or (await repo.pick_officer(db, row["region_id"]) or {}).get("id")
        if not officer_id:
            raise HTTPException(status_code=422, detail="no field officer is assigned to this district; assign one first")
        extra: dict[str, Any] = {"reviewed_by": user.username, "reviewed_at": _now()}
        if payload.priority:
            extra["priority"] = payload.priority
        if payload.due_at:
            extra["due_at"] = payload.due_at
        if payload.instructions:
            extra["instructions"] = payload.instructions
        notes = await _assign(db, user, row, officer_id, action="approve", remarks=payload.remarks, extra=extra)
        if row.get("detection_id"):
            await db.execute(text("UPDATE gv_inspection_detections SET decided_by = :u, decided_at = now(), "
                                  "decision_notes = :n WHERE detection_id = :d"),
                             {"u": user.username, "n": payload.remarks, "d": row["detection_id"]})
        await _audit(db, user, "inspection.approve", inspection_id, {"officer": officer_id})
        await db.commit()
    await _deliver_email(db, notes)
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


@admin_router.post("/inspections/{inspection_id}/reassign")
async def reassign(inspection_id: str, payload: ReassignIn, db: AsyncSession = Depends(get_db),
                   user: User = Depends(require_admin)):
    async with db_rules(db):
        row = await _admin_row(db, inspection_id, for_update=True)
        if row["status"] not in lifecycle.REASSIGNABLE + ("created",):
            raise HTTPException(status_code=409, detail=f"a {row['status']} inspection cannot be reassigned")
        if payload.officer_id == row.get("assigned_to"):
            raise HTTPException(status_code=422, detail="the inspection is already assigned to this officer")
        notes = await _assign(db, user, row, payload.officer_id, action="reassign", remarks=payload.remarks)
        await _audit(db, user, "inspection.reassign", inspection_id,
                     {"from": row.get("assigned_to"), "to": payload.officer_id})
        await db.commit()
    await _deliver_email(db, notes)
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


async def _close(db: AsyncSession, user: User, row: dict[str, Any], new_status: str, action: str,
                 remarks: Optional[str], extra: Optional[dict[str, Any]] = None) -> None:
    lifecycle.require_transition(row["status"], new_status)
    await repo.set_actor(db, actor=user.username, role=user.role, action=action, remarks=remarks)
    values: dict[str, Any] = {"status": new_status, **(extra or {})}
    if new_status in lifecycle.TERMINAL:
        values["closed_at"] = _now()
    await repo.update_inspection(db, row["inspection_id"], values)
    targets = [row.get("assigned_to"), row.get("created_by_user_id")]
    await repo.notify(db, [t for t in targets if t and t != user.id], kind=action, inspection_id=row["inspection_id"],
                      message=f"Inspection {row['inspection_id']} ({row['title']}): {lifecycle.STATUS_LABEL[new_status]}"
                              + (f". Remarks: {remarks}" if remarks else ""))


@admin_router.post("/inspections/{inspection_id}/reject")
async def reject(inspection_id: str, payload: RemarksIn, db: AsyncSession = Depends(get_db),
                 user: User = Depends(require_admin)):
    """Reject a pending proposal/candidate (submitted work uses /review)."""
    async with db_rules(db):
        row = await _admin_row(db, inspection_id, for_update=True)
        if row["status"] != "pending_approval":
            raise HTTPException(status_code=409, detail="only a pending proposal can be rejected here; use review for submitted work")
        await _close(db, user, row, "rejected", "reject", payload.remarks,
                     {"reviewed_by": user.username, "reviewed_at": _now(), "review_notes": payload.remarks})
        if row.get("detection_id"):
            await db.execute(text("UPDATE gv_inspection_detections SET status = 'dismissed', decided_by = :u, "
                                  "decided_at = now(), decision_notes = :n WHERE detection_id = :d"),
                             {"u": user.username, "n": payload.remarks, "d": row["detection_id"]})
        await _audit(db, user, "inspection.reject", inspection_id, {"remarks": payload.remarks})
        await db.commit()
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


@admin_router.post("/inspections/{inspection_id}/cancel")
async def cancel(inspection_id: str, payload: RemarksIn, db: AsyncSession = Depends(get_db),
                 user: User = Depends(require_admin)):
    async with db_rules(db):
        row = await _admin_row(db, inspection_id, for_update=True)
        if row["status"] not in lifecycle.CANCELLABLE:
            raise HTTPException(status_code=409, detail=f"a {row['status']} inspection cannot be cancelled")
        await _close(db, user, row, "cancelled", "cancel", payload.remarks)
        await _audit(db, user, "inspection.cancel", inspection_id, {"remarks": payload.remarks})
        await db.commit()
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


@admin_router.post("/inspections/{inspection_id}/review")
async def review(inspection_id: str, payload: ReviewIn, db: AsyncSession = Depends(get_db),
                 user: User = Depends(require_admin)):
    async with db_rules(db):
        row = await _admin_row(db, inspection_id, for_update=True)
        if row["status"] not in ("submitted", "under_review"):
            raise HTTPException(status_code=409, detail="only submitted work can be reviewed")
        new_status = lifecycle.REVIEW_ACTIONS[payload.action]
        extra: dict[str, Any] = {"reviewed_by": user.username, "reviewed_at": _now()}
        if payload.remarks:
            extra["review_notes"] = payload.remarks
        if payload.action == "return":
            extra["submitted_at"] = None
        await _close(db, user, row, new_status, payload.action, payload.remarks, extra)
        await _audit(db, user, f"inspection.{payload.action}", inspection_id, {"remarks": payload.remarks})
        await db.commit()
    return {"inspection": await _detail(db, await _admin_row(db, inspection_id), "/field-ops")}


# ---------------------------------------------------------------- AI candidates
@admin_router.get("/detections")
async def detections(status_: Optional[str] = Query(None, alias="status", pattern="^(candidate|tasked|dismissed)$"),
                     limit: int = Query(200, ge=1, le=1000), db: AsyncSession = Depends(get_db),
                     _u: User = Depends(require_admin)):
    rows = (await db.execute(
        text(f"""SELECT d.detection_id, d.hazard, d.region_id, s.district, s.province, d.source_table, d.source_id,
                        d.source_dataset, d.model_version, d.observed_on, d.detected_at, d.severity, d.score,
                        d.affected_area_km2, d.precision, ST_Y(d.location) AS latitude, ST_X(d.location) AS longitude,
                        d.status, d.decided_by, d.decided_at, d.decision_notes,
                        (SELECT i.inspection_id FROM gv_inspections i WHERE i.detection_id = d.detection_id
                          ORDER BY i.created_at DESC LIMIT 1) AS inspection_id,
                        (SELECT i.status FROM gv_inspections i WHERE i.detection_id = d.detection_id
                          ORDER BY i.created_at DESC LIMIT 1) AS inspection_status
                   FROM gv_inspection_detections d JOIN gv_region_geometry_stats s ON s.region_id = d.region_id
                  {'WHERE d.status = :st' if status_ else ''}
                  ORDER BY d.detected_at DESC LIMIT :lim"""),
        {"st": status_, "lim": limit},
    )).mappings().all()
    return {"count": len(rows), "detections": [{k: _iso(v) for k, v in r.items()} for r in rows]}


@admin_router.get("/detections/{detection_id}")
async def detection_detail(detection_id: str, db: AsyncSession = Depends(get_db), _u: User = Depends(require_admin)):
    det = await repo.detection(db, detection_id, with_geom=True)
    if det is None:
        raise HTTPException(status_code=404, detail="no such detection")
    return {"detection": det}


@admin_router.post("/detections/scan")
async def scan(db: AsyncSession = Depends(get_db), user: User = Depends(require_admin)):
    async with db_rules(db):
        result = await detection_service.scan(db, actor=f"{user.username} (manual scan)", actor_role=user.role)
    db.add(AuditLog(actor=user.username, actor_role=user.role, action="fieldops.scan", entity_type="fieldops",
                    entity_id="scan", detail={k: v for k, v in result.to_json().items() if k != "candidates"}))
    await db.commit()
    return result.to_json()


@admin_router.post("/detections/{detection_id}/task", status_code=201)
async def detection_task(detection_id: str, payload: DetectionTaskIn, db: AsyncSession = Depends(get_db),
                         user: User = Depends(require_admin)):
    async with db_rules(db):
        det = await repo.detection(db, detection_id)
        if det is None:
            raise HTTPException(status_code=404, detail="no such detection")
        if det["status"] == "dismissed":
            raise HTTPException(status_code=409, detail="this detection was dismissed")
        if payload.officer_id and not await repo.officer_has_region(db, payload.officer_id, det["region_id"]):
            raise HTTPException(status_code=422, detail="the chosen officer is not assigned to this district")
        task = await detection_service.create_task_for_detection(
            db, det, policy="require_approval", actor=user.username, actor_role=user.role,
            officer_id=payload.officer_id, priority=payload.priority, due_at=payload.due_at,
            instructions=payload.instructions, remarks=payload.remarks)
        await _audit(db, user, "inspection.create_from_detection", task["inspection_id"], {"detection_id": detection_id})
        await db.commit()
    return {"inspection": await _detail(db, await _admin_row(db, task["inspection_id"]), "/field-ops")}


@admin_router.post("/detections/{detection_id}/dismiss")
async def dismiss(detection_id: str, payload: RemarksIn, db: AsyncSession = Depends(get_db),
                  user: User = Depends(require_admin)):
    async with db_rules(db):
        det = await repo.detection(db, detection_id)
        if det is None:
            raise HTTPException(status_code=404, detail="no such detection")
        open_task = (await db.execute(
            text("SELECT inspection_id, status FROM gv_inspections WHERE detection_id = :d AND status = ANY(:open)"),
            {"d": detection_id, "open": list(lifecycle.OPEN)},
        )).mappings().first()
        if open_task and open_task["status"] not in ("created", "pending_approval"):
            raise HTTPException(status_code=409, detail=f"inspection {open_task['inspection_id']} is already {open_task['status']}; cancel it instead")
        if open_task:
            row = await _admin_row(db, open_task["inspection_id"], for_update=True)
            await _close(db, user, row, "cancelled" if row["status"] == "created" else "rejected",
                         "dismiss_detection", payload.remarks)
        await db.execute(text("UPDATE gv_inspection_detections SET status = 'dismissed', decided_by = :u, "
                              "decided_at = now(), decision_notes = :n WHERE detection_id = :d"),
                         {"u": user.username, "n": payload.remarks, "d": detection_id})
        await _audit(db, user, "detection.dismiss", detection_id, {"remarks": payload.remarks})
        await db.commit()
    return {"detection": await repo.detection(db, detection_id)}


# ---------------------------------------------------------------- notifications (both)
@admin_router.get("/notifications")
async def admin_notifications(unread_only: bool = Query(False), db: AsyncSession = Depends(get_db),
                              user: User = Depends(require_admin)):
    return await repo.notifications(db, user.id, unread_only=unread_only)


@admin_router.post("/notifications/read")
async def admin_notifications_read(ids: Optional[list[int]] = Body(default=None, embed=True), db: AsyncSession = Depends(get_db),
                                   user: User = Depends(require_admin)):
    n = await repo.mark_notifications_read(db, user.id, ids)
    await db.commit()
    return {"marked": n}


@officer_router.get("/notifications")
async def officer_notifications(unread_only: bool = Query(False), db: AsyncSession = Depends(get_db),
                                user: User = Depends(require_field_officer)):
    return await repo.notifications(db, user.id, unread_only=unread_only)


@officer_router.post("/notifications/read")
async def officer_notifications_read(ids: Optional[list[int]] = Body(default=None, embed=True), db: AsyncSession = Depends(get_db),
                                     user: User = Depends(require_field_officer)):
    n = await repo.mark_notifications_read(db, user.id, ids)
    await db.commit()
    return {"marked": n}


# ================================================================= OFFICER
def _officer_may_see(row: dict[str, Any], user: User) -> bool:
    if row.get("created_by_user_id") == user.id:
        return True
    return row.get("assigned_to") == user.id and row["status"] in lifecycle.OFFICER_VISIBLE


async def _officer_row(db: AsyncSession, user: User, inspection_id: str, *, for_update: bool = False) -> dict[str, Any]:
    row = await repo.get_inspection(db, inspection_id, for_update=for_update)
    # 404, not 403: an officer learns nothing about other officers' tasks.
    if row is None or not _officer_may_see(row, user):
        raise HTTPException(status_code=404, detail="no such inspection")
    return row


@officer_router.get("/summary")
async def officer_summary(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    rows = (await db.execute(
        text("""SELECT status, count(*) FROM gv_inspections
                 WHERE (assigned_to = :u AND status = ANY(:vis)) OR created_by_user_id = :u GROUP BY status"""),
        {"u": user.id, "vis": list(lifecycle.OFFICER_VISIBLE)},
    )).all()
    counts = dict(rows)
    overdue = await db.scalar(
        text("SELECT count(*) FROM gv_inspections WHERE assigned_to = :u AND status = ANY(:act) AND due_at < now()"),
        {"u": user.id, "act": list(lifecycle.ACTIVE)},
    )
    notes = await repo.notifications(db, user.id, unread_only=True, limit=5)
    settings = await repo.get_settings(db)
    return {"by_status": counts, "active": sum(counts.get(s, 0) for s in lifecycle.ACTIVE),
            "overdue": overdue or 0, "unread_notifications": notes["unread"],
            "discovery_policy": settings["officer_discovery_policy"],
            "border_margin_m": settings["border_margin_m"],
            "gps": {"good_m": geo.GPS_GOOD_M, "fair_m": geo.GPS_FAIR_M}}


@officer_router.get("/inspections")
async def officer_list(scope: str = Query("all", pattern="^(all|active|proposals|closed)$"),
                       db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    where = "((i.assigned_to = :u AND i.status = ANY(:vis)) OR i.created_by_user_id = :u)"
    params: dict[str, Any] = {"u": user.id, "vis": list(lifecycle.OFFICER_VISIBLE)}
    if scope == "active":
        where += " AND i.status = ANY(:sel)"
        params["sel"] = list(lifecycle.ACTIVE) + ["submitted", "under_review"]
    elif scope == "proposals":
        where += " AND i.source = 'officer' AND i.created_by_user_id = :u"
    elif scope == "closed":
        where += " AND i.status = ANY(:sel)"
        params["sel"] = list(lifecycle.TERMINAL)
    rows = await repo.list_inspections(db, where=where, params=params, limit=500, with_boundary=True)
    return {"count": len(rows), "inspections": [repo.inspection_json(r) for r in rows]}


@officer_router.get("/inspections/{inspection_id}")
async def officer_detail(inspection_id: str, db: AsyncSession = Depends(get_db),
                         user: User = Depends(require_field_officer)):
    return {"inspection": await _detail(db, await _officer_row(db, user, inspection_id), "/officer/ops")}


@officer_router.post("/discoveries", status_code=201)
async def discover(payload: DiscoveryIn, db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    mine = await assigned_region_ids(db, user)
    if payload.region_id not in mine:
        raise HTTPException(status_code=403, detail="this district is not assigned to your account")
    async with db_rules(db):
        loc, poly, precision = _prepare_geometry(payload.location, payload.boundary)
        settings = await repo.get_settings(db)
        where = await repo.containment(db, payload.region_id, loc[0], loc[1], float(settings["border_margin_m"]))
        if where["status"] in ("other_district", "outside", "no_boundary"):
            msg = {
                "other_district": f"this location is in {where['at_district']}, which is not your district",
                "outside": "this location is outside your assigned district",
                "no_boundary": "no boundary is stored for this district",
            }[where["status"]]
            raise HTTPException(status_code=422, detail=msg)
        dup = await repo.find_duplicate(db, hazard=payload.hazard, region_id=payload.region_id, lat=loc[0],
                                        lon=loc[1], boundary=poly, radius_m=float(settings["duplicate_radius_m"]))
        if dup:
            raise HTTPException(status_code=409, detail={
                "message": f"an open inspection already covers this place ({dup['inspection_id']}: {dup['title']})",
                "duplicate_of": dup["inspection_id"]})
        auto = settings["officer_discovery_policy"] == "auto_assign"
        await repo.set_actor(db, actor=user.username, role=user.role, action="discover",
                             remarks="officer-discovered location")
        inspection_id = await repo.insert_inspection(db, {
            "source": "officer", "status": "assigned" if auto else "pending_approval",
            "hazard": payload.hazard, "title": payload.title, "observations": payload.observations,
            "priority": payload.priority, "region_id": payload.region_id, "precision": precision,
            "position_source": payload.location.position_source,
            "gps_accuracy_m": payload.location.gps_accuracy_m,
            "position_adjusted": payload.location.position_adjusted,
            # The discovering officer is the proposed (or, under auto_assign, the actual) assignee.
            "assigned_to": user.id, "assigned_by": "policy:auto_assign" if auto else None,
            "assigned_at": _now() if auto else None,
            "created_by": user.username, "created_by_user_id": user.id,
            "location": loc, "boundary": poly,
        })
        await repo.notify(db, await repo.admin_user_ids(db), kind="discovery", inspection_id=inspection_id,
                          message=(f"{user.full_name or user.username} reported a possible {payload.hazard.replace('_', ' ')} "
                                   f"location: {payload.title}" + ("" if auto else " (awaiting approval)")))
        await _audit(db, user, "inspection.discover", inspection_id, {"region_id": payload.region_id})
        await db.commit()
    return {"inspection": await _detail(db, await _officer_row(db, user, inspection_id), "/officer/ops")}


@officer_router.post("/inspections/{inspection_id}/accept")
async def officer_accept(inspection_id: str, payload: OptionalRemarksIn, db: AsyncSession = Depends(get_db),
                         user: User = Depends(require_field_officer)):
    return await _officer_action(db, user, inspection_id, "accept", payload.remarks)


@officer_router.post("/inspections/{inspection_id}/start")
async def officer_start(inspection_id: str, payload: OptionalRemarksIn, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_field_officer)):
    return await _officer_action(db, user, inspection_id, "start", payload.remarks)


async def _officer_action(db: AsyncSession, user: User, inspection_id: str, action: str,
                          remarks: Optional[str]) -> dict[str, Any]:
    async with db_rules(db):
        row = await _officer_row(db, user, inspection_id, for_update=True)
        if row.get("assigned_to") != user.id:
            raise HTTPException(status_code=404, detail="no such inspection")
        frm, to = lifecycle.OFFICER_ACTIONS[action]
        if row["status"] != frm:
            raise HTTPException(status_code=409, detail=f"the inspection is {lifecycle.STATUS_LABEL[row['status']].lower()}, not {lifecycle.STATUS_LABEL[frm].lower()}")
        await repo.set_actor(db, actor=user.username, role=user.role, action=action, remarks=remarks)
        await repo.update_inspection(db, inspection_id, {"status": to, ("accepted_at" if action == "accept" else "started_at"): _now()})
        await db.commit()
    return {"inspection": await _detail(db, await _officer_row(db, user, inspection_id), "/officer/ops")}


@officer_router.post("/inspections/{inspection_id}/reports", status_code=201)
async def submit_report(inspection_id: str, payload: ReportIn, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_field_officer)):
    async with db_rules(db):
        row = await _officer_row(db, user, inspection_id, for_update=True)
        if row.get("assigned_to") != user.id or row["status"] not in ("accepted", "in_progress"):
            raise HTTPException(status_code=409, detail="a report can be filed only on an accepted or in-progress task assigned to you")
        loc, poly, _ = _prepare_geometry(payload.location, payload.boundary)
        if row["status"] == "accepted":
            await repo.set_actor(db, actor=user.username, role=user.role, action="start", remarks="started on report submission")
            await repo.update_inspection(db, inspection_id, {"status": "in_progress", "started_at": _now()})
        report_id = await db.scalar(
            text("""INSERT INTO gv_inspection_reports
                    (inspection_id, submitted_by, submitted_by_user_id, observed_at, location, gps_accuracy_m,
                     position_source, position_adjusted, boundary, observed_condition, severity, drought_findings,
                     flood_findings, stress_findings, notes, verification_result)
                    VALUES (:i, :u, :uid, :obs, ST_SetSRID(ST_MakePoint(:lon, :lat), 4326), :acc, :src, :adj,
                            CASE WHEN CAST(:b AS text) IS NULL THEN NULL
                                 ELSE ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(CAST(:b AS text)), 4326)) END,
                            :cond, :sev, :df, :ff, :sf, :notes, :res)
                    RETURNING id"""),
            {"i": inspection_id, "u": user.username, "uid": user.id, "obs": payload.observed_at,
             "lat": loc[0], "lon": loc[1], "acc": payload.location.gps_accuracy_m,
             "src": payload.location.position_source, "adj": payload.location.position_adjusted,
             "b": json.dumps(poly) if poly else None, "cond": payload.observed_condition, "sev": payload.severity,
             "df": payload.drought_findings, "ff": payload.flood_findings, "sf": payload.stress_findings,
             "notes": payload.notes, "res": payload.verification_result},
        )
        await repo.set_actor(db, actor=user.username, role=user.role, action="submit",
                             remarks=f"field report {report_id}: {payload.verification_result}")
        await repo.update_inspection(db, inspection_id, {"status": "submitted", "submitted_at": _now()})
        await repo.notify(db, await repo.admin_user_ids(db), kind="submitted", inspection_id=inspection_id,
                          message=f"{user.full_name or user.username} submitted findings for {row['title']} "
                                  f"({payload.verification_result.replace('_', ' ')})")
        await _audit(db, user, "inspection.submit", inspection_id, {"report_id": report_id})
        await db.commit()
    return {"report_id": report_id,
            "inspection": await _detail(db, await _officer_row(db, user, inspection_id), "/officer/ops")}


@officer_router.post("/inspections/{inspection_id}/evidence", status_code=201)
async def upload_evidence(inspection_id: str, file: UploadFile = File(...),
                          latitude: Optional[float] = Form(None), longitude: Optional[float] = Form(None),
                          caption: Optional[str] = Form(None), db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_field_officer)):
    row = await _officer_row(db, user, inspection_id)
    if row.get("assigned_to") != user.id and row.get("created_by_user_id") != user.id:
        raise HTTPException(status_code=404, detail="no such inspection")
    if row["status"] not in EVIDENCE_STATUSES:
        raise HTTPException(status_code=409, detail=f"photos cannot be added while the inspection is {row['status']}")
    if (latitude is None) != (longitude is None):
        raise HTTPException(status_code=422, detail="send both latitude and longitude, or neither")
    if latitude is not None:
        try:
            geo.check_point(latitude, longitude)
        except geo.GeometryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None
    count = await db.scalar(text("SELECT count(*) FROM gv_inspection_evidence WHERE inspection_id = :i"), {"i": inspection_id})
    if (count or 0) >= MAX_EVIDENCE_PER_INSPECTION:
        raise HTTPException(status_code=409, detail=f"an inspection can carry at most {MAX_EVIDENCE_PER_INSPECTION} photos")
    data = await file.read(field_photos.MAX_PHOTO_BYTES + 1)
    try:
        stored = await field_photos.upload(f"inspections/{inspection_id}", data)
    except field_photos.InvalidPhoto as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    latest_report = await db.scalar(
        text("SELECT max(id) FROM gv_inspection_reports WHERE inspection_id = :i"), {"i": inspection_id})
    eid = await db.scalar(
        text("""INSERT INTO gv_inspection_evidence (inspection_id, report_id, storage_path, content_type, size_bytes,
                    sha256, latitude, longitude, caption, uploaded_by, uploaded_by_user_id)
                VALUES (:i, :r, :p, :ct, :sz, :sha, :lat, :lon, :cap, :u, :uid) RETURNING id"""),
        {"i": inspection_id, "r": latest_report if row["status"] == "submitted" else None, "p": stored.storage_path,
         "ct": stored.content_type, "sz": stored.size_bytes, "sha": hashlib.sha256(data).hexdigest(),
         "lat": latitude, "lon": longitude, "cap": (caption or "")[:300] or None, "u": user.username, "uid": user.id},
    )
    await db.commit()
    return {"evidence": {"id": eid, "url": _evidence_url("/officer/ops", inspection_id, eid),
                         "content_type": stored.content_type, "size_bytes": stored.size_bytes}}


async def _evidence_bytes(db: AsyncSession, inspection_id: str, evidence_id: int) -> Response:
    row = (await db.execute(
        text("SELECT storage_path, content_type FROM gv_inspection_evidence WHERE id = :e AND inspection_id = :i"),
        {"e": evidence_id, "i": inspection_id},
    )).mappings().first()
    if row is None:
        raise HTTPException(status_code=404, detail="no such photo")
    try:
        data = await field_photos.download(row["storage_path"])
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return Response(content=data, media_type=row["content_type"],
                    headers={"Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff"})


@officer_router.get("/inspections/{inspection_id}/evidence/{evidence_id}")
async def officer_evidence(inspection_id: str, evidence_id: int, db: AsyncSession = Depends(get_db),
                           user: User = Depends(require_field_officer)):
    await _officer_row(db, user, inspection_id)
    return await _evidence_bytes(db, inspection_id, evidence_id)


@admin_router.get("/inspections/{inspection_id}/evidence/{evidence_id}")
async def admin_evidence(inspection_id: str, evidence_id: int, db: AsyncSession = Depends(get_db),
                         _u: User = Depends(require_admin)):
    await _admin_row(db, inspection_id)
    return await _evidence_bytes(db, inspection_id, evidence_id)
