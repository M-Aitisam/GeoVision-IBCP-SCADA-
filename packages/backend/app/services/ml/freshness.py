# packages/backend/app/services/ml/freshness.py
"""How fresh the data and forecasts are: one answer for monitoring and the dashboard.

Brings together what the three automated jobs leave in Supabase:

* ingestion  (gee_ingestion_runs, gee_satellite_observations): when the last
  successful run finished, and the newest observation day per dataset;
* forecast   (gv_model_versions, gv_predictions, gv_pipeline_stage_runs
  stage "ml_forecast"): the active model, how many districts have a forecast,
  how old the inputs behind them are, and how the last run ended;
* retraining (gv_pipeline_stage_runs stage "ml_retrain", gv_model_versions):
  the last run and the recent candidates and what was decided.

`assess` turns those facts into a list of problems. Forecasts whose newest
input is older than FORECAST_MAX_INPUT_AGE_DAYS are reported as not current
(the alert stage already refuses to alert on them); nothing here marks an old
forecast as current.
"""
from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any, Optional

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.intelligence import ModelVersion, PipelineStageRun, Prediction
from app.databases.timestampdb.models import IngestionRun, SatelliteObservation
from app.ingestion.registry import enabled_datasets
from app.services.ml.forecast import FORECAST_MAX_INPUT_AGE_DAYS
from app.services.ml.forecast_model import TARGET

STAGE_FORECAST = "ml_forecast"
STAGE_RETRAIN = "ml_retrain"
#: Ingestion runs daily; more than this without a successful run is a problem.
INGESTION_MAX_HOURS = 36
#: The forecast job runs daily too.
FORECAST_RUN_MAX_HOURS = 36
INGESTION_OK = ("success", "partial_success")


def _iso(value: Any) -> Optional[str]:
    return value.isoformat() if value is not None else None


def _hours(since: Optional[datetime], now: datetime) -> Optional[float]:
    if since is None:
        return None
    if since.tzinfo is None:
        since = since.replace(tzinfo=timezone.utc)
    return round((now - since).total_seconds() / 3600, 1)


def _stage_row(row: Optional[PipelineStageRun]) -> Optional[dict]:
    if row is None:
        return None
    details = row.details or {}
    return {"run_id": row.run_id, "status": row.status, "result": details.get("result"),
            "started_at": _iso(row.started_at), "finished_at": _iso(row.finished_at),
            "error": row.error, "details": details}


def assess(facts: dict, now: datetime) -> dict:
    """Problems and an overall status from the gathered facts (pure; tested)."""
    problems: list[str] = []
    ing, fc, rt = facts["ingestion"], facts["forecast"], facts["retraining"]
    today = now.date()

    success = ing.get("last_success")
    hours = _hours(datetime.fromisoformat(success["finished_at"]) if success and success.get("finished_at")
                   else None, now)
    ing["hours_since_success"] = hours
    if hours is None:
        problems.append("no successful ingestion run is recorded")
    elif hours > INGESTION_MAX_HOURS:
        problems.append(f"no successful ingestion for {hours:.0f} h (expected daily)")
    for name, d in ing["datasets"].items():
        latest = d.get("latest_observation")
        d["age_days"] = (today - date.fromisoformat(latest)).days if latest else None

    newest = fc.get("reference_date_newest")
    age = (today - date.fromisoformat(newest)).days if newest else None
    fc["input_age_days"] = age
    fc["max_input_age_days"] = FORECAST_MAX_INPUT_AGE_DAYS
    fc["current"] = age is not None and age <= FORECAST_MAX_INPUT_AGE_DAYS
    if fc.get("model_version") is None:
        problems.append("no active forecast model is registered")
    elif not fc["districts"]:
        problems.append("the active model has no stored forecasts")
    else:
        if not fc["current"]:
            problems.append(f"forecast inputs are {age} days old (limit {FORECAST_MAX_INPUT_AGE_DAYS}); "
                            "forecasts describe an old state and are not used for alerts")
        if fc["districts"] < fc["expected_districts"]:
            problems.append(f"{fc['expected_districts'] - fc['districts']} district(s) have no forecast "
                            "from the active model")
    last = fc.get("last_run")
    if last is None:
        problems.append("no daily forecast run is recorded in Supabase yet")
    else:
        if last["status"] == "failed":
            problems.append(f"the last daily forecast run failed: {last.get('error') or 'see its details'}")
        run_hours = _hours(datetime.fromisoformat(last["started_at"]), now) if last.get("started_at") else None
        if run_hours is not None and run_hours > FORECAST_RUN_MAX_HOURS:
            problems.append(f"the daily forecast has not run for {run_hours:.0f} h")
    if rt.get("last_run") and rt["last_run"]["status"] == "failed":
        problems.append(f"the last retraining run failed: {rt['last_run'].get('error') or 'see its details'}")

    return {"checked_at": now.isoformat(), "status": "ok" if not problems else "degraded",
            "problems": problems, **facts}


async def gather(db: AsyncSession) -> dict:
    """The facts, read from Supabase."""
    last_success = await db.scalar(
        select(IngestionRun).where(IngestionRun.status.in_(INGESTION_OK), IngestionRun.dry_run.is_(False))
        .order_by(desc(IngestionRun.finished_at)).limit(1))
    last_run = await db.scalar(
        select(IngestionRun).where(IngestionRun.dry_run.is_(False))
        .order_by(desc(IngestionRun.started_at)).limit(1))
    datasets = {}
    for config in enabled_datasets():
        latest = await db.scalar(select(func.max(SatelliteObservation.observation_timestamp))
                                 .where(SatelliteObservation.dataset == config.name))
        datasets[config.name] = {"latest_observation": latest.date().isoformat() if latest else None}

    def run_dict(r: Optional[IngestionRun]) -> Optional[dict]:
        if r is None:
            return None
        return {"run_id": r.run_id, "mode": r.mode, "status": r.status, "started_at": _iso(r.started_at),
                "finished_at": _iso(r.finished_at), "records_inserted": r.records_inserted,
                "records_updated": r.records_updated, "datasets_failed": r.datasets_failed}

    version = await db.scalar(
        select(ModelVersion.model_version).where(ModelVersion.target == TARGET, ModelVersion.status == "active")
        .order_by(desc(ModelVersion.trained_at)).limit(1))
    stats = None
    if version is not None:
        latest_per_region = (
            select(Prediction.region_id, func.max(Prediction.reference_date).label("ref"),
                   func.max(Prediction.generated_at).label("gen"))
            .where(Prediction.target == TARGET, Prediction.model_version == version)
            .group_by(Prediction.region_id).subquery())
        stats = (await db.execute(select(func.count(), func.max(latest_per_region.c.ref),
                                         func.min(latest_per_region.c.ref),
                                         func.max(latest_per_region.c.gen)))).one()
    expected = await db.scalar(select(func.count(func.distinct(Prediction.region_id)))
                               .where(Prediction.target == TARGET)) or 0

    async def last_stage(stage: str) -> Optional[PipelineStageRun]:
        return await db.scalar(select(PipelineStageRun).where(PipelineStageRun.stage == stage)
                               .order_by(desc(PipelineStageRun.started_at)).limit(1))

    candidates = (await db.execute(
        select(ModelVersion).where(ModelVersion.target == TARGET)
        .order_by(desc(ModelVersion.created_at)).limit(5))).scalars().all()

    return {
        "ingestion": {"last_success": run_dict(last_success), "last_run": run_dict(last_run),
                      "datasets": datasets},
        "forecast": {
            "model_version": version,
            "districts": int(stats[0]) if stats else 0,
            "expected_districts": int(expected),
            "reference_date_newest": _iso(stats[1]) if stats else None,
            "reference_date_oldest": _iso(stats[2]) if stats else None,
            "generated_at": _iso(stats[3]) if stats else None,
            "last_run": _stage_row(await last_stage(STAGE_FORECAST)),
        },
        "retraining": {
            "last_run": _stage_row(await last_stage(STAGE_RETRAIN)),
            "recent_models": [{"model_version": m.model_version, "status": m.status,
                               "created_at": _iso(m.created_at), "f1_score": m.f1_score}
                              for m in candidates],
        },
    }


async def pipeline_freshness(db: AsyncSession, now: Optional[datetime] = None) -> dict:
    return assess(await gather(db), now or datetime.now(timezone.utc))
