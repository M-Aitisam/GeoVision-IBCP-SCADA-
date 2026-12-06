"""Turn real satellite/AI detections into inspection candidates and tasks.

Sources, both produced by the existing analytics cycle and nothing else:

* gv_flood_extent — Sentinel-1 radar change detection (flood_extent.py). Its
  stored FeatureCollection holds the actual inundation polygons with their
  area. The largest patches per run (settings: ai_max_flood_patches_per_district,
  ai_min_flood_patch_km2) become polygon-precision candidates: the polygon the
  detector produced, unchanged, with its centroid-on-surface as the location.
* gv_hazard_events — drought / crop-stress / flood events (events.py). These
  are district-level by construction (scores are district means), so the
  candidate says so (precision 'district'): it carries no invented polygon,
  and the officer establishes the exact land in the field.

Nothing here fabricates a detection: when neither table holds anything recent,
a scan creates nothing and says why. A candidate is a *suspected* condition;
only an administrator verifying a field report marks anything verified.

Duplicates: every candidate has a dedupe_key built from its source row (and
patch id), unique in the table, so re-running a scan is a no-op for anything
already seen; a partial unique index on gv_inspections.detection_id ensures one
live task per candidate.
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.fieldops import repo

logger = logging.getLogger(__name__)

ACTOR = "system:ai-detection"
EVENT_HAZARDS = ("drought", "crop_stress", "flood")
EVENT_OPEN = ("DETECTED", "CONFIRMED", "ESCALATING", "PEAK", "DECLINING")
HAZARD_LABEL = {"flood": "Flood", "drought": "Drought", "crop_stress": "Agricultural stress"}

#: District-mean metrics shown with a candidate. NDWI is not in the list
#: because the pipeline does not compute it (see lib/hazardLayers.ts).
ENV_METRICS = (
    ("mod13q1", "ndvi"), ("mod13q1", "evi"), ("sentinel2", "ndvi"),
    ("chirps", "rainfall_mm"), ("mod11a2", "lst_day_c"), ("sentinel1", "water_fraction"),
)
NDWI_NOTE = ("NDWI is not computed by the ingestion pipeline (no Sentinel-2 green/SWIR water index is stored); "
             "surface water is mapped from Sentinel-1 radar instead.")


@dataclass
class ScanResult:
    scanned_flood_runs: int = 0
    scanned_events: int = 0
    candidates_created: int = 0
    duplicates_skipped: int = 0
    tasks_created: int = 0
    tasks_pending_approval: int = 0
    tasks_unassigned: int = 0
    rejected_by_validation: list[dict[str, Any]] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    candidates: list[str] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        return self.__dict__.copy()


async def environment_snapshot(db: AsyncSession, region_id: str) -> dict[str, Any]:
    """Latest stored district-level indicators and hazard levels, with their dates."""
    rows = (await db.execute(
        text("""SELECT DISTINCT ON (dataset, metric) dataset, metric, observation_date, value, unit
                  FROM gee_satellite_observations
                 WHERE region_id = :r AND (dataset, metric) IN (SELECT * FROM unnest(CAST(:ds AS text[]), CAST(:ms AS text[])))
                   AND value IS NOT NULL
                 ORDER BY dataset, metric, observation_date DESC"""),
        {"r": region_id, "ds": [d for d, _ in ENV_METRICS], "ms": [m for _, m in ENV_METRICS]},
    )).mappings().all()
    hazards = (await db.execute(
        text("""SELECT DISTINCT ON (hazard) hazard, reference_date, score, level, confidence, reason
                  FROM gv_hazard_scores WHERE region_id = :r ORDER BY hazard, reference_date DESC"""),
        {"r": region_id},
    )).mappings().all()
    return {
        "scope": "district mean (not a point measurement)",
        "indicators": [
            {"dataset": r["dataset"], "metric": r["metric"], "value": r["value"], "unit": r["unit"],
             "observation_date": r["observation_date"].isoformat()}
            for r in rows
        ],
        "hazards": [
            {k: (v.isoformat() if hasattr(v, "isoformat") else v) for k, v in h.items()} for h in hazards
        ],
        "ndwi": {"available": False, "note": NDWI_NOTE},
    }


async def _flood_patches(db: AsyncSession, since: date, min_km2: float, per_run: int) -> list[dict[str, Any]]:
    rows = (await db.execute(
        text("""
        WITH runs AS (
          SELECT id, region_id, observation_date, calculation_version, source, geometry, status,
                 inundation_area_km2
            FROM gv_flood_extent
           WHERE status = 'ok' AND observation_date >= :since
             AND jsonb_typeof(geometry->'features') = 'array'
        ), patches AS (
          SELECT r.id AS run_id, r.region_id, r.observation_date, r.calculation_version, r.source,
                 r.inundation_area_km2, r.geometry->'summary' AS summary,
                 f.ord, coalesce(f.feat->>'id', f.ord::text) AS patch_id,
                 (f.feat->'properties'->>'area_km2')::double precision AS area_km2,
                 f.feat->'geometry' AS geom,
                 row_number() OVER (PARTITION BY r.id ORDER BY (f.feat->'properties'->>'area_km2')::double precision DESC NULLS LAST) AS rnk
            FROM runs r, jsonb_array_elements(r.geometry->'features') WITH ORDINALITY AS f(feat, ord)
           WHERE f.feat->'geometry'->>'type' IN ('Polygon','MultiPolygon')
        )
        SELECT run_id, region_id, observation_date, calculation_version, source, inundation_area_km2,
               summary, patch_id, area_km2, geom::text AS geom
          FROM patches WHERE rnk <= :per AND area_km2 >= :min
         ORDER BY run_id, area_km2 DESC
        """),
        {"since": since, "per": per_run, "min": min_km2},
    )).mappings().all()
    return [dict(r) for r in rows]


async def _open_events(db: AsyncSession, since: date) -> list[dict[str, Any]]:
    rows = (await db.execute(
        text("""SELECT event_id, hazard_type, region_id, status, severity, current_score, peak_score,
                       affected_area_km2, first_detected_at, last_updated_at, calculation_version,
                       source_datasets, reason, data_quality, verification_status
                  FROM gv_hazard_events
                 WHERE hazard_type = ANY(:hz) AND status = ANY(:open) AND last_updated_at >= :since
                   AND coalesce(verification_status, 'UNVERIFIED') NOT IN ('VERIFIED','CONFIRMED','REJECTED')"""),
        {"hz": list(EVENT_HAZARDS), "open": list(EVENT_OPEN), "since": since},
    )).mappings().all()
    return [dict(r) for r in rows]


async def _insert_candidate(db: AsyncSession, values: dict[str, Any], geom_text: Optional[str]) -> Optional[str]:
    """Insert unless its dedupe_key exists. Returns the id when new."""
    detection_id = repo.new_id("DET")
    geom_sql = ("ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326)), 3))"
                if geom_text else "NULL")
    loc_sql = f"ST_PointOnSurface({geom_sql})" if geom_text else "NULL"
    params = {**values, "id": detection_id, "g": geom_text,
              "environment": json.dumps(values["environment"], default=str),
              "evidence": json.dumps(values["evidence"], default=str)}
    new = await db.scalar(
        text(f"""
        INSERT INTO gv_inspection_detections
          (detection_id, hazard, region_id, source_table, source_id, source_dataset, model_version, observed_on,
           severity, score, confidence, affected_area_km2, precision, geom, location, environment, evidence, dedupe_key)
        VALUES (:id, :hazard, :region_id, :source_table, :source_id, :source_dataset, :model_version, :observed_on,
                :severity, :score, :confidence, :affected_area_km2, :precision, {geom_sql}, {loc_sql},
                CAST(:environment AS jsonb), CAST(:evidence AS jsonb), :dedupe_key)
        ON CONFLICT (dedupe_key) DO NOTHING
        RETURNING detection_id
        """),
        params,
    )
    return new


def _priority(hazard: str, severity: Optional[str], area_km2: Optional[float]) -> str:
    sev = (severity or "").upper()
    if sev in ("EXTREME", "CRITICAL", "SEVERE") or (area_km2 or 0) >= 50:
        return "high"
    if sev in ("MODERATE", "WARNING") or (area_km2 or 0) >= 5:
        return "normal"
    return "low"


async def create_task_for_detection(
    db: AsyncSession, detection: dict[str, Any], *, policy: str, actor: str, actor_role: Optional[str],
    officer_id: Optional[str] = None, priority: Optional[str] = None, due_at: Optional[datetime] = None,
    instructions: Optional[str] = None, remarks: Optional[str] = None,
) -> dict[str, Any]:
    """Create the inspection task for one candidate according to the policy.

    require_approval -> pending_approval (officer proposed when one exists);
    auto_assign      -> assigned to the district officer;
    no officer       -> created, unassigned, administrators notified.
    An explicit officer_id (administrator action) assigns directly.
    """
    region_id = detection["region_id"]
    officer = None
    if officer_id:
        officer = {"id": officer_id}
    else:
        officer = await repo.pick_officer(db, region_id)
    if officer_id:
        status = "assigned"
    elif officer is None:
        status = "created"
    elif policy == "auto_assign":
        status = "assigned"
    else:
        status = "pending_approval"
    hz = detection["hazard"]
    area = detection.get("affected_area_km2")
    precision = "polygon" if detection["precision"] == "polygon" else "district"
    title = (f"{HAZARD_LABEL.get(hz, hz)}: {'inundation patch' if precision == 'polygon' else 'district-level detection'}"
             f" observed {detection['observed_on']}")
    default_instr = (
        "Visit the mapped polygon and confirm whether agricultural land is affected. "
        "Radar can confuse irrigated paddy with flooding in June-August; record what is actually on the ground."
        if precision == "polygon" else
        "This detection is a district average; no sub-district polygon exists. Find affected agricultural land "
        "in the district, record its GPS position and boundary, and report what you observe."
    )
    values: dict[str, Any] = {
        "source": "ai", "status": status, "hazard": hz, "title": title[:200],
        "instructions": instructions or default_instr,
        "priority": priority or _priority(hz, detection.get("severity"), area),
        "due_at": due_at, "region_id": region_id, "precision": precision,
        "position_source": "ai_polygon" if precision == "polygon" else None,
        "detection_id": detection["detection_id"],
        "assigned_to": officer["id"] if officer and status != "created" else None,
        "assigned_by": actor if officer and status != "created" else None,
        "assigned_at": datetime.now(timezone.utc) if status == "assigned" else None,
        "created_by": actor, "created_by_user_id": None,
    }
    if precision == "polygon":
        # The detector's own polygon, copied in the database (never round-tripped
        # through Python); CAST keeps asyncpg's type inference consistent with
        # the detection_id column value bound above.
        values["boundary_sql"] = ("(SELECT geom FROM gv_inspection_detections "
                                  "WHERE detection_id = CAST(:detection_id AS varchar(48)))")
    await repo.set_actor(db, actor=actor, role=actor_role, action="create_from_detection",
                         remarks=remarks or f"from {detection['source_table']} {detection['source_id']}")
    inspection_id = await repo.insert_inspection(db, values)
    await db.execute(
        text("UPDATE gv_inspection_detections SET status = 'tasked', decided_by = :a, decided_at = now() "
             "WHERE detection_id = :d"),
        {"a": actor, "d": detection["detection_id"]},
    )
    if status == "assigned":
        await repo.notify(db, [values["assigned_to"]], kind="assigned", inspection_id=inspection_id,
                          message=f"New AI-detected inspection assigned to you: {title}")
    return {"inspection_id": inspection_id, "status": status,
            "assigned_to": values["assigned_to"]}


async def scan(db: AsyncSession, *, today: Optional[date] = None, create_tasks: bool = True,
               actor: str = ACTOR, actor_role: Optional[str] = None) -> ScanResult:
    """Find new candidates and create their tasks. Commits per candidate."""
    settings = await repo.get_settings(db)
    today = today or datetime.now(timezone.utc).date()
    since = today - timedelta(days=int(settings["ai_max_age_days"]))
    result = ScanResult()
    policy = settings["ai_task_policy"] if settings["ai_task_policy"] in repo.POLICIES else "require_approval"
    env_cache: dict[str, dict[str, Any]] = {}

    async def env(region_id: str) -> dict[str, Any]:
        if region_id not in env_cache:
            env_cache[region_id] = await environment_snapshot(db, region_id)
        return env_cache[region_id]

    pending: list[tuple[str, dict[str, Any]]] = []

    patches = await _flood_patches(db, since, float(settings["ai_min_flood_patch_km2"]),
                                   int(settings["ai_max_flood_patches_per_district"]))
    result.scanned_flood_runs = len({p["run_id"] for p in patches})
    flood_regions = {p["region_id"] for p in patches}
    for p in patches:
        values = {
            "hazard": "flood", "region_id": p["region_id"], "source_table": "gv_flood_extent",
            "source_id": f"{p['run_id']}:{p['patch_id']}", "source_dataset": p["source"],
            "model_version": p["calculation_version"], "observed_on": p["observation_date"],
            "severity": None, "score": None, "confidence": None, "affected_area_km2": p["area_km2"],
            "precision": "polygon", "environment": await env(p["region_id"]),
            "evidence": {"detector": "Sentinel-1 backscatter change detection",
                         "run_inundation_area_km2": p["inundation_area_km2"],
                         "method": (p["summary"] or {}).get("method") if isinstance(p["summary"], dict) else None,
                         "cropland_source": (p["summary"] or {}).get("cropland_source") if isinstance(p["summary"], dict) else None,
                         "caveat": "On cropland in June-August, paddy irrigation can look like flooding to radar."},
            "dedupe_key": f"flood_extent:{p['region_id']}:{p['observation_date']}:{p['patch_id']}"[:200],
        }
        pending.append((p["geom"], values))

    events = await _open_events(db, since)
    result.scanned_events = len(events)
    for e in events:
        hz = e["hazard_type"]
        if hz == "flood" and e["region_id"] in flood_regions:
            # The radar polygons already cover this district's flood event.
            continue
        values = {
            "hazard": hz, "region_id": e["region_id"], "source_table": "gv_hazard_events",
            "source_id": e["event_id"], "source_dataset": ",".join(e["source_datasets"] or []) if isinstance(e["source_datasets"], list) else None,
            "model_version": e["calculation_version"], "observed_on": e["last_updated_at"],
            "severity": e["severity"], "score": e["current_score"], "confidence": e["data_quality"],
            "affected_area_km2": e["affected_area_km2"], "precision": "district",
            "environment": await env(e["region_id"]),
            "evidence": {"event_status": e["status"], "first_detected": e["first_detected_at"],
                         "peak_score": e["peak_score"], "reason": e["reason"],
                         "scope": "district-level score; no sub-district polygon is produced for this hazard"},
            "dedupe_key": f"hazard_event:{e['event_id']}"[:200],
        }
        pending.append((None, values))

    if not pending:
        result.notes.append(
            f"No flood-extent patch (>= {settings['ai_min_flood_patch_km2']} km²) or open drought/crop-stress/flood "
            f"event was observed since {since.isoformat()}; no candidates created."
        )

    for geom_text, values in pending:
        try:
            async with db.begin_nested():
                detection_id = await _insert_candidate(db, values, geom_text)
                if detection_id is None:
                    result.duplicates_skipped += 1
                    continue
                if create_tasks:
                    det = await repo.detection(db, detection_id)
                    task = await create_task_for_detection(db, det, policy=policy, actor=actor, actor_role=actor_role)
                    if task["status"] == "assigned":
                        result.tasks_created += 1
                    elif task["status"] == "pending_approval":
                        result.tasks_pending_approval += 1
                    else:
                        result.tasks_unassigned += 1
            result.candidates_created += 1
            result.candidates.append(detection_id)
        except DBAPIError as exc:
            msg = repo.db_rule_message(exc) or type(exc).__name__
            logger.warning("candidate %s not tasked: %s", values["dedupe_key"], msg)
            result.rejected_by_validation.append({"dedupe_key": values["dedupe_key"], "reason": msg})
            # Keep the genuine detection even when its task could not be made.
            try:
                async with db.begin_nested():
                    kept = await _insert_candidate(db, values, geom_text)
                if kept:
                    result.candidates_created += 1
                    result.candidates.append(kept)
            except DBAPIError:
                logger.exception("candidate %s could not be stored", values["dedupe_key"])
    if result.candidates_created:
        admins = await repo.admin_user_ids(db)
        await repo.notify(
            db, admins, kind="ai_candidates",
            message=(f"AI detection scan: {result.candidates_created} new candidate(s); "
                     f"{result.tasks_pending_approval} awaiting approval, {result.tasks_created} assigned, "
                     f"{result.tasks_unassigned} with no district officer."),
        )
    await db.commit()
    return result
