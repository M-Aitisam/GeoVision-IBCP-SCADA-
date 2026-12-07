# packages/backend/app/services/ml/forecast.py
"""Section 9.7: turn the served drought forecasts into predictive alerts.

One cascade stage. It reads the forecasts the daily forecast job already
wrote to `gv_predictions` with the active model (`gv_model_versions.status =
'active'`, the CatBoost model in artifacts/drought_catboost_v2.json) and hands
each district's forecast to the alert engine's forecast rule. It does not
predict anything itself, so alerts, the forecast page and the registry all
describe the same model. (It used to call the legacy XGBoost predictor, whose
artifact no deployment had, so the stage never raised an alert.)

**Stale forecasts do not alert.** A forecast whose input data is older than
`FORECAST_MAX_INPUT_AGE_DAYS` describes an old state of the district; the
stage reports how many it skipped instead of raising alerts from them.

**No forecasts is reported, not hidden.** With no active model or no stored
forecasts the stage ends `partial` with the reason.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timezone
from typing import Optional

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.intelligence import Alert, HazardScore, ModelVersion, Prediction
from app.intelligence import alerts as alert_rules
from app.intelligence import hazards as hazard_engine
from app.intelligence.analytics_service import StageResult, apply_decision, day_start, expire_alerts
from app.intelligence.event_service import _region_geography
from app.services.ml.forecast_model import TARGET

logger = logging.getLogger(__name__)

STAGE = "forecast_alerts"

#: Forecasts built from inputs older than this are not turned into alerts.
FORECAST_MAX_INPUT_AGE_DAYS = 21


async def active_forecasts(
    db: AsyncSession, *, as_of: Optional[date] = None
) -> tuple[Optional[str], dict[str, Prediction]]:
    """The active model version and its newest stored forecast per district.

    With `as_of`, only forecasts made from inputs on or before that date: a
    cycle run for a past date must not see forecasts made after it.
    """
    version = await db.scalar(
        select(ModelVersion.model_version)
        .where(ModelVersion.target == TARGET, ModelVersion.status == "active")
        .order_by(desc(ModelVersion.trained_at))
        .limit(1)
    )
    if version is None:
        return None, {}
    stmt = select(Prediction).where(Prediction.target == TARGET, Prediction.model_version == version)
    if as_of is not None:
        stmt = stmt.where(Prediction.reference_date <= as_of)
    rows = (
        await db.execute(
            stmt
            .distinct(Prediction.region_id)
            .order_by(Prediction.region_id, desc(Prediction.reference_date), desc(Prediction.generated_at))
        )
    ).scalars().all()
    return version, {p.region_id: p for p in rows}


async def _latest_drought_scores(
    db: AsyncSession, *, as_of: Optional[date] = None
) -> dict[str, HazardScore]:
    """Latest drought hazard score per region, on or before `as_of` when given.

    Without the bound, a cycle run for a past date compared each forecast with
    a score computed for a later date (for example today's INSUFFICIENT_DATA),
    so every forecast read as an escalation.
    """
    conditions = [
        HazardScore.hazard == hazard_engine.HAZARD_DROUGHT,
        HazardScore.calculation_version == hazard_engine.HAZARD_VERSION,
    ]
    if as_of is not None:
        conditions.append(HazardScore.reference_date <= as_of)
    ranked = (
        select(
            HazardScore.id,
            func.row_number()
            .over(
                partition_by=HazardScore.region_id,
                order_by=(desc(HazardScore.reference_date), desc(HazardScore.computed_at)),
            )
            .label("rn"),
        )
        .where(*conditions)
        .subquery()
    )
    rows = (
        await db.execute(
            select(HazardScore)
            .join(ranked, HazardScore.id == ranked.c.id)
            .where(ranked.c.rn == 1)
        )
    ).scalars().all()
    return {h.region_id: h for h in rows}


async def evaluate_forecast_alerts(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Raise predictive drought alerts where the served model forecasts an escalation."""
    result = StageResult(stage=STAGE)
    reference_date = reference_date or datetime.now(timezone.utc).date()

    version, forecasts = await active_forecasts(db, as_of=reference_date)
    if not forecasts:
        result.status = "partial"
        result.details = {
            "note": (
                "no active forecast model in gv_model_versions" if version is None
                else f"no stored forecasts for the active model {version}; run the daily forecast job"
            ),
            "raised": 0,
        }
        logger.info("forecast alerts skipped: %s", result.details["note"])
        return result

    # Expire past-window forecast alerts before deciding, so one is not
    # refreshed as if live (this stage can run without the alerts stage).
    expired = await expire_alerts(db, as_of=day_start(reference_date))
    droughts = await _latest_drought_scores(db, as_of=reference_date)
    geography = await _region_geography(db)

    hazard = alert_rules.HAZARD_DROUGHT_FORECAST
    open_alerts = {
        a.region_id: a
        for a in (
            await db.execute(
                select(Alert).where(Alert.hazard == hazard, Alert.status == alert_rules.STATUS_ACTIVE)
            )
        ).scalars().all()
    }
    resolved = {
        a.region_id: a.resolved_at
        for a in (
            await db.execute(
                select(Alert).where(Alert.hazard == hazard, Alert.status == alert_rules.STATUS_RESOLVED)
            )
        ).scalars().all()
        if a.resolved_at
    }

    result.records_in = len(forecasts)
    raised = escalated = updated = closed = suppressed = stale = 0
    newest_input = max(p.reference_date for p in forecasts.values())

    for region_id, forecast in sorted(forecasts.items()):
        if (reference_date - forecast.reference_date).days > FORECAST_MAX_INPUT_AGE_DAYS:
            stale += 1
            continue
        drought = droughts.get(region_id)
        lead_weeks = max(1, round((forecast.horizon_days or 7) / 7))
        existing = open_alerts.get(region_id)
        decision = alert_rules.evaluate_forecast(
            region_id=region_id,
            reference_date=reference_date,
            predicted_level=str(forecast.predicted_class or "").upper(),
            current_level=drought.level if drought is not None else None,
            confidence=forecast.confidence,
            lead_time_weeks=lead_weeks,
            forecast_target_date=forecast.forecast_target_date,
            model_version=version,
            contributing_factors=None,
            existing_severity=existing.severity if existing else None,
            existing_status=existing.status if existing else None,
            last_resolved_on=(resolved[region_id].date() if region_id in resolved else None),
        )

        if not decision.should_write:
            if decision.suppressed_by:
                suppressed += 1
            continue

        province, district = geography.get(region_id, (None, None))
        action = apply_decision(
            db,
            decision,
            existing=existing,
            reference_date=reference_date,
            province=province,
            district=district,
            region_name=district or region_id,
        )
        if action == "raise":
            raised += 1
        elif action == "escalate":
            escalated += 1
        elif action == "update":
            updated += 1
        else:
            closed += 1

    await db.commit()

    result.records_out = raised + escalated + updated
    result.details = {
        "candidates": len(forecasts),
        "raised": raised,
        "escalated": escalated,
        "updated": updated,
        "resolved": closed,
        "suppressed": suppressed,
        "stale_forecasts": stale,
        "expired": expired,
        "newest_forecast_input": newest_input.isoformat(),
        "model_version": version,
    }
    if stale == len(forecasts):
        # Every forecast describes an old state: say so rather than look healthy.
        result.status = "partial"
        result.details["note"] = (
            f"all {stale} stored forecasts are built from inputs older than "
            f"{FORECAST_MAX_INPUT_AGE_DAYS} days (newest {newest_input}); satellite ingestion is behind"
        )
    logger.info("forecast alerts: %s", result.details)
    return result
