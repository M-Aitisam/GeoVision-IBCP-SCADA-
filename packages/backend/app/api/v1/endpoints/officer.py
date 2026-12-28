# packages/backend/app/api/v1/endpoints/officer.py
"""Field officer API: everything scoped to the districts an officer is assigned.

The only routes a field officer's token can reach besides /auth/me and
/auth/logout (see app.core.deps.field_officer_may_call). Every district-level
read goes through `_require_district`, so an officer asking for a district
outside their assignment gets 403 whatever the dashboard shows.

Nothing here computes risk. The district views call the same handlers the
national dashboard uses (geovision region detail, intelligence hazards and
flood extent, ml_predict forecasts, drought scores), so an officer and an
analyst looking at one district see the same figures with the same dates and
the same "no data" answers. Missing data stays missing; it is never shown as
zero risk.

Designed to be reused unchanged by the future mobile client: JSON in and out,
bearer auth, multipart only for photo upload.
"""
from __future__ import annotations

import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Iterable, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Query, Response, UploadFile, status
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.v1.endpoints import drought as drought_api
from app.api.v1.endpoints import geovision as geovision_api
from app.api.v1.endpoints import intelligence as intelligence_api
from app.api.v1.endpoints import ml_predict as ml_api
from app.api.v1.endpoints.events import _report_json
from app.core.cache import OFFICER_PREFIX, cached_value, invalidate
from app.core.config import settings
from app.core.deps import FIELD_OFFICER, get_current_user, require_admin, require_field_officer
from app.databases.timestampdb.events import AlertHistory, FieldReport, RegionGeometryStats
from app.databases.timestampdb.field import (
    AlertRead, FieldReportDocument, FieldReportPhoto, FieldReportRead, OfficerDistrict,
)
from app.databases.timestampdb.intelligence import Alert, AuditLog
from app.databases.timestampdb.models import HistoryObservation, SatelliteObservation, utcnow
from app.db.database import get_db
from app.db.models import User
from app.services import report_workflow
from app.services import district_scope, field_documents, field_photos, photo_analysis
from app.services import region_geometry as region_geometry_service
from app.services.fieldops import repo as fieldops_repo

router = APIRouter()
logger = logging.getLogger(__name__)

REPORT_KINDS = ("field_report", "incident")
CATEGORIES = {
    "flood_observation": "Flood observation",
    "drought_conditions": "Drought conditions",
    "crop_damage": "Crop damage",
    "agricultural_stress": "Agricultural stress",
    "infrastructure_damage": "Infrastructure damage",
    "other_environmental": "Other environmental incident",
}
#: Which hazard each category speaks to, stored in hazard_type so the existing
#: field-verification views (per event, per hazard) pick the report up.
CATEGORY_HAZARD = {
    "flood_observation": "flood",
    "drought_conditions": "drought",
    "crop_damage": "crop_stress",
    "agricultural_stress": "crop_stress",
    # Recorded as a field incident; the building damage module was removed.
    "infrastructure_damage": None,
    "other_environmental": None,
}
SEVERITIES = ("low", "moderate", "high", "critical")
#: Alert states an officer should still act on; the rest are history.
OPEN_ALERT_STATES = ("active", "OPEN", "ACKNOWLEDGED", "INVESTIGATING", "CONFIRMED")
REVIEWER_ROLES = ("super_admin", "admin", "operator")


# ---------------------------------------------------------------- caching
OVERVIEW_TTL = 120.0
MAP_TTL = 600.0


def _cache_key(user: User, view: str, region_ids: list[str]) -> str:
    """Per officer and per assignment: a changed assignment is a new key, so a
    district taken away is never served from the cache."""
    return f"{OFFICER_PREFIX}{user.id}:{view}:{','.join(region_ids)}"


# ---------------------------------------------------------------- scoping
async def assigned_region_ids(db: AsyncSession, user: User) -> list[str]:
    rows = await db.execute(
        select(OfficerDistrict.region_id).where(OfficerDistrict.user_id == user.id)
        .order_by(OfficerDistrict.region_id)
    )
    return [r[0] for r in rows.all()]


async def _require_district(db: AsyncSession, user: User, region_id: str) -> None:
    if region_id not in await assigned_region_ids(db, user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN,
                            detail="this district is not assigned to your account")


async def _geography(db: AsyncSession, region_ids: list[str]) -> dict[str, dict[str, Any]]:
    if not region_ids:
        return {}
    rows = (await db.execute(
        select(RegionGeometryStats).where(RegionGeometryStats.region_id.in_(region_ids))
    )).scalars().all()
    return {
        r.region_id: {
            "region_id": r.region_id, "district": r.district, "province": r.province,
            "area_km2": r.area_km2, "centroid_lat": r.centroid_lat, "centroid_lon": r.centroid_lon,
            "bbox": [r.bbox_min_lon, r.bbox_min_lat, r.bbox_max_lon, r.bbox_max_lat],
        }
        for r in rows
    }


def _iso(value: Any) -> Optional[str]:
    return value.isoformat() if value is not None else None


# ---------------------------------------------------------------- profile
@router.get("/me")
async def officer_profile(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    region_ids = await assigned_region_ids(db, user)
    geography = await _geography(db, region_ids)
    return {
        "user": {
            "id": user.id, "username": user.username, "email": user.email,
            "full_name": user.full_name, "role": user.role, "team": user.team,
            "is_active": user.is_active, "created_at": _iso(user.created_at),
            "last_login_at": _iso(user.last_login_at),
        },
        "districts": [geography.get(r, {"region_id": r}) for r in region_ids],
        "assigned": bool(region_ids),
        "detail": None if region_ids else
        "no district is assigned to this account yet; ask an administrator to assign one",
    }


@router.get("/options")
async def report_options(_user: User = Depends(require_field_officer)):
    """Choices for the report forms, so web and mobile clients share them."""
    return {
        "kinds": list(REPORT_KINDS),
        "categories": [{"value": k, "label": v} for k, v in CATEGORIES.items()],
        "severities": list(SEVERITIES),
        "photo": {
            "enabled": field_photos.settings.photo_storage_configured,
            "max_bytes": field_photos.MAX_PHOTO_BYTES,
            "max_per_report": field_photos.MAX_PHOTOS_PER_REPORT,
            "types": ["image/jpeg", "image/png", "image/webp"],
        },
        "document": {
            "enabled": field_photos.settings.photo_storage_configured,
            "max_bytes": field_documents.MAX_DOCUMENT_BYTES,
            "max_per_report": field_documents.MAX_DOCUMENTS_PER_REPORT,
        },
    }


# ---------------------------------------------------------------- district data
async def _optional(call) -> tuple[Optional[dict], Optional[str]]:
    """Run an existing handler; a 404/503 becomes (None, reason), not an error."""
    try:
        return await call, None
    except HTTPException as exc:
        if exc.status_code in (404, 503):
            return None, str(exc.detail)
        raise


async def _drought_score(db: AsyncSession, user: User, region_id: str) -> tuple[Optional[dict], Optional[str]]:
    """The latest weekly Drought Score, or the concrete reason there is none.

    The weekly score is SPI-based: it compares the district's rainfall with the
    same calendar window in at least DROUGHT_SPI_MIN_YEARS earlier years. When
    no score is stored, saying "not computed yet" hides the actual blocker, so
    the note states what rainfall record this district really has.
    """
    score, note = await _optional(drought_api.get_drought_score(region_id, db, user))
    if score is not None:
        return score, None
    first, last = (await db.execute(
        select(func.min(SatelliteObservation.observation_date), func.max(SatelliteObservation.observation_date))
        .where(SatelliteObservation.region_id == region_id, SatelliteObservation.dataset == "chirps",
               SatelliteObservation.metric == "rainfall_mm")
    )).one()
    # Years before the live table are kept in gv_history_observations.
    archived = await db.scalar(
        select(func.min(HistoryObservation.observation_date))
        .where(HistoryObservation.region_id == region_id, HistoryObservation.dataset == "chirps",
               HistoryObservation.metric == "rainfall_mm")
    )
    if archived is not None:
        first = archived if first is None else min(first, archived)
        last = last or archived
    need = settings.DROUGHT_SPI_MIN_YEARS
    if first is None:
        return None, f"No weekly drought index: it needs at least {need} years of daily rainfall, and none is stored for this district."
    span = (last - first).days / 365.25
    if span < need:
        return None, (
            f"No weekly drought index: it compares rainfall with at least {need} earlier years, "
            f"and this district's stored rainfall covers {first.isoformat()} to {last.isoformat()} "
            f"(about {span:.1f} years). The vegetation-and-temperature drought score above is computed instead."
        )
    return None, note


def _flood_note(flood: dict, datasets: list[dict[str, Any]]) -> Optional[str]:
    """Why no flood extent is shown, in terms an officer can act on.

    The flood endpoint's own note is written for operators (which endpoint or
    CLI command to run); an officer needs to know what has not happened and
    since when the radar it depends on has been received.
    """
    if flood.get("regions"):
        return flood.get("detail")
    radar = next((d.get("latest_observation") for d in datasets if d.get("dataset") == "sentinel1"), None)
    when = (f"Sentinel-1 radar for this district was last received on {radar}." if radar
            else "No Sentinel-1 radar has been received for this district.")
    return ("No radar flood check has been run for this district, so no flood extent can be shown. "
            "Flood extents are mapped from Sentinel-1 radar change detection. " + when)


async def _latest_by_dataset(db: AsyncSession, region_id: str) -> list[dict[str, Any]]:
    rows = (await db.execute(
        select(SatelliteObservation.dataset, func.max(SatelliteObservation.observation_date))
        .where(SatelliteObservation.region_id == region_id)
        .group_by(SatelliteObservation.dataset)
    )).all()
    return [{"dataset": d, "latest_observation": _iso(latest)} for d, latest in sorted(rows)]


def _hazard_summary(hazards: Optional[dict]) -> dict[str, Any]:
    if not hazards or not hazards.get("hazards"):
        return {"reference_date": None, "breakdown": {}, "by_hazard": {}}
    combined = next((h for h in hazards["hazards"] if h["hazard"] == "multi_hazard"), {})
    return {
        "reference_date": hazards.get("reference_date"),
        # Points each hazard adds to the combined score; they sum to it.
        "breakdown": {c["component"]: c["contribution"] for c in combined.get("contributors") or []
                      if c.get("component") and c.get("contribution") is not None},
        "by_hazard": {
            h["hazard"]: {k: h.get(k) for k in ("reference_date", "score", "level", "confidence", "primary_driver", "reason", "status")}
            for h in hazards["hazards"]
        },
    }


async def _alert_counts(db: AsyncSession, user: User, region_ids: list[str]) -> dict[str, dict[str, int]]:
    if not region_ids:
        return {}
    rows = (await db.execute(
        select(Alert.region_id, Alert.alert_id, AlertRead.alert_id)
        .outerjoin(AlertRead, (AlertRead.alert_id == Alert.alert_id) & (AlertRead.user_id == user.id))
        .where(Alert.region_id.in_(region_ids), Alert.status.in_(OPEN_ALERT_STATES))
    )).all()
    out: dict[str, dict[str, int]] = {r: {"open": 0, "unread": 0} for r in region_ids}
    for region_id, _alert, read in rows:
        out[region_id]["open"] += 1
        out[region_id]["unread"] += read is None
    return out


def forecast_days(history: list[dict[str, Any]], horizon: int = 7) -> list[dict[str, Any]]:
    """The next `horizon` days after the newest inputs, one row per day.

    The model forecasts a single day, `horizon` days past its inputs, so a day
    is filled only when a stored forecast was made for exactly that date. The
    others keep null: a class is never interpolated between two forecasts.
    """
    if not history:
        return []
    by_date = {f["prediction_date"]: f for f in history}
    start = max(date.fromisoformat(f["data_as_of"]) for f in history)
    rows = []
    for day in range(1, horizon + 1):
        when = (start + timedelta(days=day)).isoformat()
        f = by_date.get(when, {})
        rows.append({"day": day, "date": when, "class_name": f.get("class_name"),
                     "confidence": f.get("confidence"), "score": f.get("forecast_score")})
    return rows


@router.get("/overview")
async def overview(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    """One card per assigned district: current risk, forecast, latest data, alerts, reports."""
    region_ids = await assigned_region_ids(db, user)
    return await cached_value(_cache_key(user, "overview", region_ids), OVERVIEW_TTL,
                              lambda: _overview(db, user, region_ids))


async def _overview(db: AsyncSession, user: User, region_ids: list[str]) -> dict[str, Any]:
    geography = await _geography(db, region_ids)
    alerts = await _alert_counts(db, user, region_ids)
    districts = []
    for region_id in region_ids:
        hazards, _ = await _optional(intelligence_api.region_hazards(region_id, None, db, user))
        forecast, forecast_note = await _optional(ml_api.predict_region(region_id, False, db, user))
        history, _ = await _optional(ml_api.predict_history(region_id, 30, db, user))
        drought, drought_note = await _drought_score(db, user, region_id)
        districts.append({
            **geography.get(region_id, {"region_id": region_id}),
            "hazards": _hazard_summary(hazards),
            "forecast": forecast, "forecast_note": forecast_note,
            "forecast_days": forecast_days((history or {}).get("history", [])),
            "drought_score": drought, "drought_score_note": drought_note,
            "datasets": await _latest_by_dataset(db, region_id),
            "alerts": alerts.get(region_id, {"open": 0, "unread": 0}),
        })
    recent = (await db.execute(
        select(FieldReport).where(FieldReport.reporter_user_id == user.id)
        .order_by(desc(FieldReport.reported_at)).limit(5)
    )).scalars().all()
    return {
        "checked_at": datetime.now(timezone.utc).isoformat(),
        "assigned": bool(region_ids),
        "districts": districts,
        "recent_reports": [_report_json(r) for r in recent],
    }


@router.get("/districts/{region_id}")
async def district_detail(region_id: str, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_field_officer)):
    await _require_district(db, user, region_id)
    # Six months, so the trend still has a comparison period when the newest
    # input is weeks old (CHIRPS publishes with a lag).
    window = geovision_api.gv.resolve_window(range_key="6m", start=None, end=None)
    detail = await geovision_api.get_region_detail(region_id, window, db, user)
    hazards, _ = await _optional(intelligence_api.region_hazards(region_id, None, db, user))
    forecast, forecast_note = await _optional(ml_api.predict_region(region_id, False, db, user))
    forecast_history, _ = await _optional(ml_api.predict_history(region_id, 30, db, user))
    drought, drought_note = await _drought_score(db, user, region_id)
    flood = await intelligence_api.flood_extent(region_id, None, None, None, 20, db, user)
    datasets = await _latest_by_dataset(db, region_id)
    geography = await _geography(db, [region_id])
    return {
        "region": geography.get(region_id, {"region_id": region_id}),
        "observations": detail,
        "datasets": datasets,
        "hazards": hazards,
        "forecast": forecast, "forecast_note": forecast_note,
        "forecast_history": (forecast_history or {}).get("history", []),
        "drought_score": drought, "drought_score_note": drought_note,
        "flood": {"regions": flood.get("regions", []),
                  "detail": _flood_note(flood, datasets),
                  "disclaimer": flood.get("disclaimer")},
    }


@router.get("/districts/{region_id}/timeseries")
async def district_timeseries(region_id: str, metric: str = Query(..., max_length=40),
                              days: int = Query(365, ge=7, le=3650),
                              db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    await _require_district(db, user, region_id)
    return await geovision_api.get_region_timeseries(region_id, metric, days, db, user)


@router.get("/districts/{region_id}/hazard-history")
async def district_hazard_history(region_id: str, hazard: str = Query("multi_hazard", max_length=32),
                                  limit: int = Query(24, ge=1, le=120),
                                  db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    await _require_district(db, user, region_id)
    return await intelligence_api.region_hazard_history(region_id, hazard, limit, db, user)


@router.get("/map")
async def officer_map(response: Response, db: AsyncSession = Depends(get_db),
                      user: User = Depends(require_field_officer)):
    """Boundaries, hazard levels, flood polygons and open alerts for the assigned districts only."""
    # no-cache, not max-age: the answer depends on the officer's district
    # assignment, which an administrator can change at any moment. A browser
    # holding a five-minute copy from before the assignment showed "District
    # boundaries are unavailable" next to a profile that said the districts
    # were assigned. The dashboard's own query cache still avoids refetching.
    response.headers["Cache-Control"] = "private, no-cache"
    region_ids = await assigned_region_ids(db, user)
    return await cached_value(_cache_key(user, "map", region_ids), MAP_TTL,
                              lambda: _officer_map(db, user, region_ids))


async def _officer_map(db: AsyncSession, user: User, region_ids: list[str]) -> dict[str, Any]:
    wanted = set(region_ids)
    boundaries: list[dict] = []
    boundary_note = None
    if region_ids:
        try:
            payload = await region_geometry_service.region_geometry(db=db)
            boundaries = [f for f in payload.get("features", [])
                          if (f.get("properties") or {}).get("region_id") in wanted]
        except region_geometry_service.GeometryUnavailable as exc:
            boundary_note = str(exc)
    hazards = {}
    flood_features: list[dict] = []
    flood_regions: list[dict] = []
    for region_id in region_ids:
        h, _ = await _optional(intelligence_api.region_hazards(region_id, None, db, user))
        hazards[region_id] = _hazard_summary(h)
        flood = await intelligence_api.flood_extent(region_id, None, None, None, 20, db, user)
        flood_features += flood.get("geojson", {}).get("features", [])
        flood_regions += flood.get("regions", [])
    alerts = (await db.execute(
        select(Alert).where(Alert.region_id.in_(region_ids or [""]), Alert.status.in_(OPEN_ALERT_STATES))
        .order_by(desc(Alert.reference_date))
    )).scalars().all()
    return {
        "region_ids": region_ids,
        "boundaries": {"type": "FeatureCollection", "features": boundaries},
        "boundary_note": boundary_note,
        "hazards": hazards,
        "flood": {"type": "FeatureCollection", "features": flood_features},
        "flood_regions": flood_regions,
        "alerts": [intelligence_api._alert_json(a) for a in alerts],
    }


# ---------------------------------------------------------------- alerts
@router.get("/alerts")
async def officer_alerts(state: str = Query("open", pattern="^(open|all)$"), unread_only: bool = Query(False),
                         limit: int = Query(100, ge=1, le=500),
                         db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    region_ids = await assigned_region_ids(db, user)
    stmt = (select(Alert, AlertRead.read_at)
            .outerjoin(AlertRead, (AlertRead.alert_id == Alert.alert_id) & (AlertRead.user_id == user.id))
            .where(Alert.region_id.in_(region_ids or [""])))
    if state == "open":
        stmt = stmt.where(Alert.status.in_(OPEN_ALERT_STATES))
    if unread_only:
        stmt = stmt.where(AlertRead.read_at.is_(None))
    rows = (await db.execute(stmt.order_by(desc(Alert.reference_date), desc(Alert.updated_at)).limit(limit))).all()
    items = [{**intelligence_api._alert_json(a), "read": read_at is not None, "read_at": _iso(read_at)}
             for a, read_at in rows]
    return {"count": len(items), "unread": sum(not i["read"] for i in items), "state": state,
            "alerts": items, "disclaimer": intelligence_api.DISCLAIMER}


async def _mark_read(db: AsyncSession, user: User, alert_ids: list[str]) -> int:
    existing = set((await db.execute(
        select(AlertRead.alert_id).where(AlertRead.user_id == user.id, AlertRead.alert_id.in_(alert_ids or [""]))
    )).scalars().all())
    new = [a for a in alert_ids if a not in existing]
    for alert_id in new:
        db.add(AlertRead(user_id=user.id, alert_id=alert_id, read_at=utcnow()))
    await db.commit()
    await invalidate(f"{OFFICER_PREFIX}{user.id}:")
    return len(new)


@router.get("/alerts/{alert_id}")
async def officer_alert(alert_id: str, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_field_officer)):
    """One alert of the officer's districts, with every status change it went through."""
    alert = await db.scalar(select(Alert).where(Alert.alert_id == alert_id))
    if alert is None or alert.region_id not in await assigned_region_ids(db, user):
        raise HTTPException(status_code=404, detail="no such alert")
    read = await db.scalar(select(AlertRead.read_at).where(AlertRead.alert_id == alert_id, AlertRead.user_id == user.id))
    history = (await db.execute(
        select(AlertHistory).where(AlertHistory.alert_id == alert_id).order_by(AlertHistory.occurred_at)
    )).scalars().all()
    return {
        "alert": {**intelligence_api._alert_json(alert), "read": read is not None, "read_at": _iso(read)},
        "history": [{"at": _iso(h.occurred_at), "from": h.from_status, "to": h.to_status,
                     "actor": h.actor, "note": h.note} for h in history],
        "disclaimer": intelligence_api.DISCLAIMER,
    }


@router.post("/alerts/{alert_id}/read")
async def mark_alert_read(alert_id: str, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_field_officer)):
    alert = await db.scalar(select(Alert).where(Alert.alert_id == alert_id))
    if alert is None:
        raise HTTPException(status_code=404, detail="no such alert")
    await _require_district(db, user, alert.region_id)
    await _mark_read(db, user, [alert_id])
    return {"alert_id": alert_id, "read": True}


@router.post("/alerts/read-all")
async def mark_all_read(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    region_ids = await assigned_region_ids(db, user)
    ids = list((await db.execute(
        select(Alert.alert_id).where(Alert.region_id.in_(region_ids or [""]), Alert.status.in_(OPEN_ALERT_STATES))
    )).scalars().all())
    return {"marked": await _mark_read(db, user, ids)}


# ---------------------------------------------------------------- reports
class OfficerReportRequest(BaseModel):
    report_kind: str = Field("field_report")
    category: str
    title: str = Field(..., min_length=3, max_length=200)
    description: str = Field(..., min_length=3, max_length=4000)
    region_id: str = Field(..., max_length=64)
    observed_at: Optional[datetime] = None
    location_description: Optional[str] = Field(default=None, max_length=500)
    latitude: Optional[float] = Field(default=None, ge=-90, le=90)
    longitude: Optional[float] = Field(default=None, ge=-180, le=180)
    severity: Optional[str] = None
    notes: Optional[str] = Field(default=None, max_length=4000)
    alert_id: Optional[str] = Field(default=None, max_length=64)

    @field_validator("report_kind")
    @classmethod
    def _kind(cls, v: str) -> str:
        if v not in REPORT_KINDS:
            raise ValueError(f"report_kind must be one of {list(REPORT_KINDS)}")
        return v

    @field_validator("category")
    @classmethod
    def _category(cls, v: str) -> str:
        if v not in CATEGORIES:
            raise ValueError(f"category must be one of {list(CATEGORIES)}")
        return v

    @field_validator("severity")
    @classmethod
    def _severity(cls, v: Optional[str]) -> Optional[str]:
        if v not in (None, "") and v not in SEVERITIES:
            raise ValueError(f"severity must be one of {list(SEVERITIES)}")
        return v or None

    @field_validator("observed_at")
    @classmethod
    def _not_future(cls, v: Optional[datetime]) -> Optional[datetime]:
        if v is None:
            return v
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        if v > datetime.now(timezone.utc) + timedelta(minutes=5):
            raise ValueError("observed_at cannot be in the future")
        return v


async def _require_point_in_district(db: AsyncSession, region_id: str, lat: Optional[float], lon: Optional[float]) -> None:
    """A report's GPS point must lie in the district it is filed under (or
    within the configured border margin), by the same rule inspections use.
    Otherwise the map would show, say, an Abbottabad report in Islamabad."""
    if lat is None or lon is None:
        return
    settings_ = await fieldops_repo.get_settings(db)
    where = await fieldops_repo.containment(db, region_id, lat, lon, float(settings_["border_margin_m"]))
    if where["status"] == "other_district":
        raise HTTPException(status_code=422, detail=f"this location is in {where['at_district']}, not in the district this report is filed under")
    if where["status"] == "outside":
        raise HTTPException(status_code=422, detail="this location is outside the district this report is filed under")


@router.post("/reports", status_code=201)
async def submit_officer_report(payload: OfficerReportRequest, db: AsyncSession = Depends(get_db),
                                user: User = Depends(require_field_officer)):
    await _require_district(db, user, payload.region_id)
    if (payload.latitude is None) != (payload.longitude is None):
        raise HTTPException(status_code=422, detail="give both latitude and longitude, or neither")
    await _require_point_in_district(db, payload.region_id, payload.latitude, payload.longitude)
    if payload.alert_id:
        alert_region = await db.scalar(select(Alert.region_id).where(Alert.alert_id == payload.alert_id))
        if alert_region is None:
            raise HTTPException(status_code=404, detail="no such alert")
        if alert_region != payload.region_id:
            raise HTTPException(status_code=422, detail="the alert belongs to a different district")
    now = utcnow()
    report = FieldReport(
        report_id=f"FR-{now:%Y%m%d}-{uuid.uuid4().hex[:8]}",
        reported_at=now, created_at=now, updated_at=now,
        alert_id=payload.alert_id, region_id=payload.region_id,
        reported_by=user.username, reporter_user_id=user.id,
        latitude=payload.latitude, longitude=payload.longitude,
        hazard_type=CATEGORY_HAZARD[payload.category],
        observation=payload.description, severity=payload.severity, notes=payload.notes,
        verification_status=report_workflow.PENDING_OPERATOR, last_action="submit",
        report_kind=payload.report_kind, category=payload.category,
        title=payload.title, observed_at=payload.observed_at,
        location_description=payload.location_description,
    )
    db.add(report)
    db.add(AuditLog(actor=user.username, actor_role=user.role, action=f"{payload.report_kind}.submit",
                    entity_type="field_report", entity_id=report.report_id,
                    detail={"region_id": payload.region_id, "category": payload.category}))
    await db.commit()
    await invalidate(f"{OFFICER_PREFIX}{user.id}:")
    return {"report": {**_report_json(report), "photos": []}}


@router.get("/reports")
async def my_reports(kind: Optional[str] = Query(None, pattern="^(field_report|incident)$"),
                     limit: int = Query(100, ge=1, le=500),
                     db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    stmt = select(FieldReport).where(FieldReport.reporter_user_id == user.id)
    if kind:
        stmt = stmt.where(FieldReport.report_kind == kind)
    rows = (await db.execute(stmt.order_by(desc(FieldReport.reported_at)).limit(limit))).scalars().all()
    ids = [r.report_id for r in rows]
    photos = await attachment_counts(db, FieldReportPhoto, ids)
    documents = await attachment_counts(db, FieldReportDocument, ids)
    return {"count": len(rows),
            "reports": [{**_report_json(r), "photo_count": photos.get(r.report_id, 0),
                         "document_count": documents.get(r.report_id, 0)} for r in rows]}


async def attachment_counts(db: AsyncSession, model: Any, report_ids: list[str]) -> dict[str, int]:
    """Photos or documents per report."""
    if not report_ids:
        return {}
    rows = (await db.execute(
        select(model.report_id, func.count()).where(model.report_id.in_(report_ids)).group_by(model.report_id)
    )).all()
    return {report_id: n for report_id, n in rows}


async def _own_pending_report(db: AsyncSession, user: User, report_id: str) -> FieldReport:
    """The officer's own report, locked, while no operator has picked it up.

    The lock makes this and an operator's "start review" take turns, so a
    report under review can never change beneath the reviewer.
    """
    report = await db.scalar(select(FieldReport).where(FieldReport.report_id == report_id).with_for_update())
    if report is None or report.reporter_user_id != user.id:
        raise HTTPException(status_code=404, detail="no such report")
    if report_workflow.normalise(report.verification_status) != report_workflow.PENDING_OPERATOR:
        raise HTTPException(status_code=409, detail="a report can only be changed while it is pending review")
    return report


@router.put("/reports/{report_id}")
async def edit_report(report_id: str, payload: OfficerReportRequest, db: AsyncSession = Depends(get_db),
                      user: User = Depends(require_field_officer)):
    """Correct a report that is still pending. Its kind and linked alert stay as submitted."""
    await _require_district(db, user, payload.region_id)
    report = await _own_pending_report(db, user, report_id)
    new = {
        "region_id": payload.region_id, "category": payload.category, "title": payload.title,
        "hazard_type": CATEGORY_HAZARD[payload.category], "observation": payload.description,
        "severity": payload.severity, "notes": payload.notes, "observed_at": payload.observed_at,
        "latitude": payload.latitude, "longitude": payload.longitude,
        "location_description": payload.location_description,
    }
    changed = sorted(k for k, v in new.items() if getattr(report, k) != v)
    if changed:
        if "region_id" in changed:
            # An operator of the old district cannot see it any more.
            report.assigned_to = report.assigned_at = None
        for key in changed:
            setattr(report, key, new[key])
        report.last_action = "edit"
        report.updated_at = utcnow()
        db.add(AuditLog(actor=user.username, actor_role=user.role, action="field_report.edit",
                        entity_type="field_report", entity_id=report_id, detail={"changed": changed}))
        await db.commit()
        await invalidate(f"{OFFICER_PREFIX}{user.id}:")
    return {"report": _report_json(report)}


@router.delete("/reports/{report_id}")
async def delete_report(report_id: str, db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_field_officer)):
    """Withdraw a report nobody has reviewed, with its photos and documents. Audited."""
    report = await _own_pending_report(db, user, report_id)
    if report.triaged_at is not None:
        raise HTTPException(status_code=409, detail="this report was already reviewed and returned; correct it instead")
    photos = (await db.execute(
        select(FieldReportPhoto.storage_path).where(FieldReportPhoto.report_id == report_id))).scalars().all()
    documents = (await db.execute(
        select(FieldReportDocument.storage_path).where(FieldReportDocument.report_id == report_id))).scalars().all()
    # The attachment and read-state rows go with it (ON DELETE CASCADE).
    await db.execute(delete(FieldReport).where(FieldReport.report_id == report_id))
    db.add(AuditLog(actor=user.username, actor_role=user.role, action="field_report.delete",
                    entity_type="field_report", entity_id=report_id,
                    detail={"region_id": report.region_id, "title": report.title}))
    await db.commit()
    await invalidate(f"{OFFICER_PREFIX}{user.id}:")
    for bucket, paths in ((None, photos), (settings.FIELD_DOCUMENT_BUCKET, documents)):
        for path in paths:
            try:
                await field_photos.delete(path, bucket=bucket)
            except field_photos.PhotoStorageUnavailable as exc:
                # The report is gone either way; the file left behind is unreachable.
                logger.warning("file %s of deleted report %s not removed: %s", path, report_id, exc)
    return {"report_id": report_id, "deleted": True}


async def _readable_report(db: AsyncSession, user: User, report_id: str) -> FieldReport:
    """The report, if this caller may see it: its author, or a reviewer role."""
    report = await db.scalar(select(FieldReport).where(FieldReport.report_id == report_id))
    if report is None:
        raise HTTPException(status_code=404, detail="no such report")
    if user.role in REVIEWER_ROLES:
        # Operators review only their own district's reports (and photos).
        if user.role == district_scope.OPERATOR and report.region_id not in await assigned_region_ids(db, user):
            raise HTTPException(status_code=404, detail="no such report")
        return report
    if user.role == FIELD_OFFICER and report.reporter_user_id == user.id:
        return report
    # 404 rather than 403: an officer learns nothing about other officers' reports.
    raise HTTPException(status_code=404, detail="no such report")


def _photo_json(p: FieldReportPhoto, signed_url: Optional[str] = None) -> dict[str, Any]:
    # url: the authenticated proxy (always works, needs the bearer token).
    # signed_url: a short-lived direct Storage link, faster; may be null.
    return {"id": p.id, "content_type": p.content_type, "size_bytes": p.size_bytes,
            "uploaded_by": p.uploaded_by, "uploaded_at": _iso(p.uploaded_at),
            "url": f"/officer/reports/{p.report_id}/photos/{p.id}",
            "signed_url": signed_url, "analysis": p.analysis}


@router.get("/reports/{report_id}")
async def report_detail(report_id: str, db: AsyncSession = Depends(get_db),
                        user: User = Depends(get_current_user)):
    report = await _readable_report(db, user, report_id)
    photos = (await db.execute(
        select(FieldReportPhoto).where(FieldReportPhoto.report_id == report_id).order_by(FieldReportPhoto.id)
    )).scalars().all()
    # Signed only now, after _readable_report has allowed this caller.
    signed = await field_photos.signed_urls([p.storage_path for p in photos])
    documents = (await db.execute(
        select(FieldReportDocument).where(FieldReportDocument.report_id == report_id).order_by(FieldReportDocument.id)
    )).scalars().all()
    return {"report": {**_report_json(report),
                       "photos": [_photo_json(p, signed.get(p.storage_path)) for p in photos],
                       "documents": await _documents_json(documents),
                       "history": await report_history(db, report_id)}}


async def report_history(db: AsyncSession, report_id: str) -> list[dict[str, Any]]:
    """The report's audit trail, oldest first."""
    rows = (await db.execute(
        select(AuditLog)
        .where(AuditLog.entity_type == "field_report", AuditLog.entity_id == report_id)
        .order_by(AuditLog.occurred_at)
    )).scalars().all()
    return [
        {
            "at": _iso(r.occurred_at),
            "actor": r.actor,
            "actor_role": r.actor_role,
            "action": r.action,
            "from": (r.detail or {}).get("from"),
            "to": (r.detail or {}).get("to"),
            "note": (r.detail or {}).get("note"),
        }
        for r in rows
    ]


async def _documents_json(documents: Iterable[FieldReportDocument]) -> list[dict[str, Any]]:
    documents = list(documents)
    signed = await field_photos.signed_urls([d.storage_path for d in documents], bucket=settings.FIELD_DOCUMENT_BUCKET)
    return [{"id": d.id, "report_id": d.report_id, "filename": d.filename, "content_type": d.content_type,
             "size_bytes": d.size_bytes, "uploaded_by": d.uploaded_by, "uploaded_at": _iso(d.uploaded_at),
             "url": f"/officer/reports/{d.report_id}/documents/{d.id}",
             "signed_url": signed.get(d.storage_path)} for d in documents]


@router.get("/documents")
async def my_documents(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    """Every document on the officer's own reports, newest first."""
    rows = (await db.execute(
        select(FieldReportDocument, FieldReport.title)
        .join(FieldReport, FieldReport.report_id == FieldReportDocument.report_id)
        .where(FieldReport.reporter_user_id == user.id)
        .order_by(desc(FieldReportDocument.id)).limit(500)
    )).all()
    items = await _documents_json(d for d, _ in rows)
    return {"count": len(items), "documents": [{**item, "report_title": title} for item, (_, title) in zip(items, rows)]}


@router.post("/reports/{report_id}/documents", status_code=201)
async def upload_document(report_id: str, file: UploadFile = File(...), db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_field_officer)):
    report = await _readable_report(db, user, report_id)
    if report_workflow.normalise(report.verification_status) != report_workflow.PENDING_OPERATOR:
        raise HTTPException(status_code=409, detail="documents can only be added while the report is pending review")
    existing = await db.scalar(select(func.count()).select_from(FieldReportDocument)
                               .where(FieldReportDocument.report_id == report_id)) or 0
    if existing >= field_documents.MAX_DOCUMENTS_PER_REPORT:
        raise HTTPException(status_code=409, detail=f"a report can carry at most "
                                                    f"{field_documents.MAX_DOCUMENTS_PER_REPORT} documents")
    data = await file.read(field_documents.MAX_DOCUMENT_BYTES + 1)
    try:
        stored = await field_documents.upload(report_id, data)
    except field_documents.InvalidDocument as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    document = FieldReportDocument(
        report_id=report_id, storage_path=stored.storage_path, content_type=stored.content_type,
        size_bytes=stored.size_bytes, uploaded_by=user.username, uploaded_at=utcnow(),
        filename=field_documents.clean_filename(file.filename, stored.content_type))
    db.add(document)
    await db.commit()
    return {"document": (await _documents_json([document]))[0]}


@router.get("/reports/{report_id}/documents/{doc_id}")
async def get_document(report_id: str, doc_id: int, db: AsyncSession = Depends(get_db),
                       user: User = Depends(get_current_user)):
    """The file itself: for its author, the district's operator and administrators."""
    await _readable_report(db, user, report_id)
    document = await db.scalar(select(FieldReportDocument).where(FieldReportDocument.id == doc_id,
                                                                FieldReportDocument.report_id == report_id))
    if document is None:
        raise HTTPException(status_code=404, detail="no such document")
    try:
        data = await field_photos.download(document.storage_path, bucket=settings.FIELD_DOCUMENT_BUCKET)
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return Response(content=data, media_type=document.content_type,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(document.filename)}",
                             "Cache-Control": "private, max-age=3600",
                             "X-Content-Type-Options": "nosniff"})


@router.delete("/reports/{report_id}/documents/{doc_id}")
async def delete_document(report_id: str, doc_id: int, db: AsyncSession = Depends(get_db),
                          user: User = Depends(require_field_officer)):
    """Remove a document from the officer's own report while it is still pending."""
    await _own_pending_report(db, user, report_id)
    document = await db.scalar(select(FieldReportDocument).where(FieldReportDocument.id == doc_id,
                                                                FieldReportDocument.report_id == report_id))
    if document is None:
        raise HTTPException(status_code=404, detail="no such document")
    path = document.storage_path
    await db.execute(delete(FieldReportDocument).where(FieldReportDocument.id == doc_id))
    db.add(AuditLog(actor=user.username, actor_role=user.role, action="field_report.document_delete",
                    entity_type="field_report", entity_id=report_id, detail={"note": document.filename}))
    await db.commit()
    try:
        await field_photos.delete(path, bucket=settings.FIELD_DOCUMENT_BUCKET)
    except field_photos.PhotoStorageUnavailable as exc:
        logger.warning("file %s of report %s not removed: %s", path, report_id, exc)
    return {"id": doc_id, "deleted": True}


# ---------------------------------------------------------------- notifications
#: What each reviewer action means to the officer who filed the report.
STATUS_MESSAGE = {
    "start_review": "is being reviewed by an operator",
    "escalate": "was sent to an administrator",
    "resolve": "was closed by the operator",
    "confirm": "was confirmed",
    "reject": "was rejected",
    "return": "was returned for more information",
}


def _own_moved_reports(user: User) -> Any:
    return ((FieldReport.reporter_user_id == user.id) & FieldReport.last_action.in_(STATUS_MESSAGE))


async def mark_reports_read(db: AsyncSession, user: User, report_ids: list[str]) -> int:
    """This user has seen these reports as they are now; a later move makes them unread again."""
    if not report_ids:
        return 0
    existing = {
        r.report_id: r for r in (await db.execute(
            select(FieldReportRead).where(
                FieldReportRead.user_id == user.id, FieldReportRead.report_id.in_(report_ids)
            )
        )).scalars().all()
    }
    now = utcnow()
    for report_id in report_ids:
        row = existing.get(report_id)
        if row is None:
            db.add(FieldReportRead(user_id=user.id, report_id=report_id, read_at=now))
        else:
            row.read_at = now
    await db.commit()
    return len(report_ids)


@router.get("/notifications")
async def officer_notifications(db: AsyncSession = Depends(get_db), user: User = Depends(require_field_officer)):
    """What reviewers did with the officer's reports, newest first. Alerts have their own /alerts."""
    rows = (await db.execute(
        select(FieldReport, FieldReportRead.read_at)
        .outerjoin(FieldReportRead, (FieldReportRead.report_id == FieldReport.report_id)
                   & (FieldReportRead.user_id == user.id))
        .where(_own_moved_reports(user)).order_by(desc(FieldReport.updated_at)).limit(50)
    )).all()
    items = [{
        "report_id": r.report_id, "title": r.title or r.observation[:80],
        "message": f"{r.title or r.report_id} {STATUS_MESSAGE[r.last_action]}",
        "note": r.review_notes if r.last_action in ("confirm", "reject", "return") else r.triage_notes,
        "status": report_workflow.normalise(r.verification_status),
        "updated_at": _iso(r.updated_at),
        "read": read_at is not None and (r.updated_at is None or read_at >= r.updated_at),
    } for r, read_at in rows]
    return {"count": len(items), "unread": sum(not i["read"] for i in items), "items": items}


@router.post("/notifications/read-all")
async def officer_notifications_read_all(db: AsyncSession = Depends(get_db),
                                         user: User = Depends(require_field_officer)):
    ids = list((await db.execute(select(FieldReport.report_id).where(_own_moved_reports(user)))).scalars().all())
    return {"marked": await mark_reports_read(db, user, ids)}


@router.post("/notifications/{report_id}/read")
async def officer_notification_read(report_id: str, db: AsyncSession = Depends(get_db),
                                    user: User = Depends(require_field_officer)):
    await _readable_report(db, user, report_id)
    await mark_reports_read(db, user, [report_id])
    return {"report_id": report_id, "read": True}


async def _attach_photo(db: AsyncSession, user: User, report_id: str, file: UploadFile,
                        *, analyse: bool) -> FieldReportPhoto:
    report = await _readable_report(db, user, report_id)
    if report_workflow.normalise(report.verification_status) != report_workflow.PENDING_OPERATOR:
        raise HTTPException(status_code=409, detail="photos can only be added while the report is pending review")
    existing = await db.scalar(select(func.count()).select_from(FieldReportPhoto)
                               .where(FieldReportPhoto.report_id == report_id)) or 0
    if existing >= field_photos.MAX_PHOTOS_PER_REPORT:
        raise HTTPException(status_code=409,
                            detail=f"a report can carry at most {field_photos.MAX_PHOTOS_PER_REPORT} photos")
    data = await file.read(field_photos.MAX_PHOTO_BYTES + 1)
    try:
        stored = await field_photos.upload(report_id, data)
    except field_photos.InvalidPhoto as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    analysis = None
    if analyse:
        try:
            analysis = await run_in_threadpool(photo_analysis.analyse, data)
        except photo_analysis.PhotoNotAnalysable as exc:
            # The photo is evidence either way; it is kept, just not analysed.
            logger.warning("photo %s not analysed: %s", stored.storage_path, exc)
    photo = FieldReportPhoto(report_id=report_id, storage_path=stored.storage_path, analysis=analysis,
                             content_type=stored.content_type, size_bytes=stored.size_bytes,
                             uploaded_by=user.username, uploaded_at=utcnow())
    db.add(photo)
    report.photo_reference = report.photo_reference or stored.storage_path
    await db.commit()
    logger.info("photo %s stored for report %s by %s", stored.storage_path, report_id, user.username)
    return photo


@router.post("/reports/{report_id}/photos", status_code=201)
async def upload_photo(report_id: str, file: UploadFile = File(...), db: AsyncSession = Depends(get_db),
                       user: User = Depends(require_field_officer)):
    return {"photo": _photo_json(await _attach_photo(db, user, report_id, file, analyse=False))}


@router.post("/reports/{report_id}/analyze-photo", status_code=201)
async def analyze_photo(report_id: str, file: UploadFile = File(...), db: AsyncSession = Depends(get_db),
                        user: User = Depends(require_field_officer)):
    """Attach a photo (same rules as /photos) and analyse its colours for flood or drought.

    The shares and label are null when the photo was stored but could not be
    analysed. Also mounted at /field/reports/{id}/analyze-photo.
    """
    photo = await _attach_photo(db, user, report_id, file, analyse=True)
    result = photo.analysis or {}
    return {"water_share": result.get("water_share"), "drought_share": result.get("drought_share"),
            "label": result.get("label"), "photo": _photo_json(photo)}


@router.get("/reports/{report_id}/photos/{photo_id}")
async def get_photo(report_id: str, photo_id: int, db: AsyncSession = Depends(get_db),
                    user: User = Depends(get_current_user)):
    await _readable_report(db, user, report_id)
    photo = await db.scalar(select(FieldReportPhoto).where(FieldReportPhoto.id == photo_id,
                                                          FieldReportPhoto.report_id == report_id))
    if photo is None:
        raise HTTPException(status_code=404, detail="no such photo")
    try:
        data = await field_photos.download(photo.storage_path)
    except field_photos.PhotoStorageUnavailable as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from None
    return Response(content=data, media_type=photo.content_type,
                    headers={"Cache-Control": "private, max-age=3600",
                             "X-Content-Type-Options": "nosniff"})


# ---------------------------------------------------------------- administration
@router.get("/admin/officers")
async def list_officers(db: AsyncSession = Depends(get_db), _admin: User = Depends(require_admin)):
    """Every district-bound account (field officers and operators) and its districts."""
    officers = (await db.execute(
        select(User).where(User.role.in_(tuple(district_scope.DISTRICT_SCOPED_ROLES)), User.deleted_at.is_(None))
        .order_by(User.role, User.username)
    )).scalars().all()
    rows = (await db.execute(select(OfficerDistrict))).scalars().all()
    by_user: dict[str, list[str]] = {}
    for r in rows:
        by_user.setdefault(r.user_id, []).append(r.region_id)
    geography = await _geography(db, sorted({r.region_id for r in rows}))
    return {"officers": [
        {"id": u.id, "username": u.username, "full_name": u.full_name, "email": u.email,
         "is_active": u.is_active, "role": u.role,
         "max_districts": district_scope.MAX_DISTRICTS[u.role],
         "districts": [geography.get(r, {"region_id": r}) for r in sorted(by_user.get(u.id, []))]}
        for u in officers
    ]}


class AssignmentRequest(BaseModel):
    # At least one: an officer account always has a district, the same rule
    # account creation (POST /auth/users) enforces. To take an account off
    # district duty, change its role instead, which clears its assignments.
    region_ids: list[str] = Field(min_length=1, max_length=20)


@router.put("/admin/assignments/{user_id}")
async def set_assignments(user_id: str, payload: AssignmentRequest, db: AsyncSession = Depends(get_db),
                          admin: User = Depends(require_admin)):
    """Replace a field officer's or operator's district assignment. Administrators only; audited."""
    target = await db.scalar(select(User).where(User.id == user_id))
    if target is None:
        raise HTTPException(status_code=404, detail="no such user")
    if target.role not in district_scope.DISTRICT_SCOPED_ROLES:
        raise HTTPException(status_code=409,
                            detail="districts can only be assigned to field officer and operator accounts")
    wanted = sorted(set(payload.region_ids))
    limit = district_scope.MAX_DISTRICTS[target.role]
    if len(wanted) > limit:
        raise HTTPException(status_code=422, detail="an operator covers exactly one district"
                            if target.role == district_scope.OPERATOR else f"at most {limit} districts")
    if wanted:
        known = set((await db.execute(
            select(RegionGeometryStats.region_id).where(RegionGeometryStats.region_id.in_(wanted))
        )).scalars().all())
        unknown = [r for r in wanted if r not in known]
        if unknown:
            raise HTTPException(status_code=422, detail=f"unknown district(s): {', '.join(unknown)}")
    before = sorted((await db.execute(
        select(OfficerDistrict.region_id).where(OfficerDistrict.user_id == user_id)
    )).scalars().all())
    await db.execute(delete(OfficerDistrict).where(OfficerDistrict.user_id == user_id,
                                                  OfficerDistrict.region_id.notin_(wanted or [""])))
    for region_id in wanted:
        if region_id not in before:
            db.add(OfficerDistrict(user_id=user_id, region_id=region_id, assigned_by=admin.username,
                                   assigned_at=utcnow()))
    db.add(AuditLog(actor=admin.username, actor_role=admin.role, action="officer.assign_districts",
                    entity_type="user", entity_id=user_id, detail={"from": before, "to": wanted}))
    await db.commit()
    return {"user_id": user_id, "region_ids": wanted}


@router.get("/admin/districts")
async def all_districts(db: AsyncSession = Depends(get_db), _admin: User = Depends(require_admin)):
    """The district list an administrator picks assignments from."""
    rows = (await db.execute(
        select(RegionGeometryStats.region_id, RegionGeometryStats.district, RegionGeometryStats.province)
        .order_by(RegionGeometryStats.province, RegionGeometryStats.district)
    )).all()
    return {"districts": [{"region_id": r, "district": d, "province": p} for r, d, p in rows]}
