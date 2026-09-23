# packages/backend/app/services/ml/forecast.py
"""Section 9.7 — turn the existing drought model's output into predictive alerts.

One cascade stage. It reads the trained model that `predictor.py` already loads,
asks it for a two-week-ahead severity per district, and hands each answer to the
alert engine's forecast rule. It does not train, re-weight, re-feature or
second-guess the model: `severity_name`, `confidence` and `lead_time_weeks` come
back from `DroughtPredictor.predict` exactly as the on-demand
`POST /ml/predict/drought` endpoint receives them.

Two deliberate choices:

**Bulk feature loading.** `endpoints/ml.py:build_live_features` assembles one
region's feature row in four queries, which is right for a single on-demand
prediction and wrong here: 119 districts would be ~480 round trips, and the
cascade also runs over HTTP where that is a timeout rather than a slow night.
The same inputs are loaded here in three queries. The severity encoding is not
restated independently — `_score_to_severity` is imported from the endpoint
module so it cannot drift — and every row is validated against
`predictor.features` before use, so a divergence surfaces as a recorded stage
error instead of a confident wrong prediction.

**No model artifact is not a failure.** Most deployments have never trained one.
The stage then reports `partial` with the reason, exactly as `/ml/model/info`
does, and the rest of the cascade is unaffected.
"""
from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.databases.timestampdb.intelligence import Alert, DerivedFeature, HazardScore
from app.databases.timestampdb.models import SatelliteObservation
from app.intelligence import alerts as alert_rules
from app.intelligence import hazards as hazard_engine
from app.intelligence.analytics_service import (
    FEATURE_VERSION,
    StageResult,
    apply_decision,
)
# Reused rather than re-queried: gv_hazard_scores carries no province or
# district, and this helper already reads the 119-row region registry instead of
# a DISTINCT ON over ~1M observations (which cost ~100 s before it was fixed).
from app.intelligence.event_service import _region_geography
from app.services.ml.predictor import ModelNotAvailable, get_predictor

logger = logging.getLogger(__name__)

STAGE = "forecast_alerts"

# Lagged NDVI observations the model expects (ndvi_t1..ndvi_t8). Matches
# build_live_features' default; every row is validated against
# predictor.features before it is used, so a model trained on a different lag
# count is reported rather than silently mispredicted.
NDVI_LAGS = 8

# Cap on example errors kept in the stage details. The point is to name the
# problem, not to reproduce it 119 times.
MAX_REPORTED_ERRORS = 5


async def _ndvi_lags(db: AsyncSession, lags: int = NDVI_LAGS) -> dict[str, list[float]]:
    """The most recent `lags` NDVI values per region, newest first.

    One window-function query rather than one query per region.
    """
    ranked = (
        select(
            SatelliteObservation.region_id,
            SatelliteObservation.value,
            func.row_number()
            .over(
                partition_by=SatelliteObservation.region_id,
                order_by=desc(SatelliteObservation.observation_date),
            )
            .label("rn"),
        )
        .where(
            SatelliteObservation.metric == "ndvi",
            SatelliteObservation.value.isnot(None),
        )
        .subquery()
    )
    rows = (
        await db.execute(
            select(ranked.c.region_id, ranked.c.value)
            .where(ranked.c.rn <= lags)
            .order_by(ranked.c.region_id, ranked.c.rn)
        )
    ).all()

    out: dict[str, list[float]] = {}
    for region_id, value in rows:
        out.setdefault(region_id, []).append(float(value))
    return out


async def _latest_features(
    db: AsyncSession, metrics: tuple[str, ...]
) -> dict[tuple[str, str], DerivedFeature]:
    """Latest derived feature per (region, metric), for the metrics asked for."""
    ranked = (
        select(
            DerivedFeature.id,
            func.row_number()
            .over(
                partition_by=(DerivedFeature.region_id, DerivedFeature.metric),
                order_by=desc(DerivedFeature.reference_date),
            )
            .label("rn"),
        )
        .where(
            DerivedFeature.metric.in_(metrics),
            DerivedFeature.calculation_version == FEATURE_VERSION,
        )
        .subquery()
    )
    rows = (
        await db.execute(
            select(DerivedFeature)
            .join(ranked, DerivedFeature.id == ranked.c.id)
            .where(ranked.c.rn == 1)
        )
    ).scalars().all()
    return {(f.region_id, f.metric): f for f in rows}


async def _latest_drought_scores(db: AsyncSession) -> dict[str, HazardScore]:
    """Latest drought hazard score per region."""
    ranked = (
        select(
            HazardScore.id,
            func.row_number()
            .over(
                partition_by=HazardScore.region_id,
                order_by=desc(HazardScore.reference_date),
            )
            .label("rn"),
        )
        .where(
            HazardScore.hazard == hazard_engine.HAZARD_DROUGHT,
            HazardScore.calculation_version == hazard_engine.HAZARD_VERSION,
        )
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


def build_feature_row(
    *,
    reference_date: date,
    ndvi: list[float],
    rainfall: Optional[DerivedFeature],
    lst: Optional[DerivedFeature],
    drought: Optional[HazardScore],
    score_to_severity,
) -> tuple[dict[str, float], list[str]]:
    """Assemble one feature row. Returns (features, names that could not be filled).

    Mirrors `build_live_features` field for field. `month` comes from the cycle's
    reference date rather than today's, so re-running a dated cycle reproduces
    the same prediction; the on-demand endpoint has no reference date to use.
    """
    features: dict[str, float] = {}
    missing: list[str] = []

    for i in range(1, NDVI_LAGS + 1):
        if i <= len(ndvi):
            features[f"ndvi_t{i}"] = ndvi[i - 1]
        else:
            missing.append(f"ndvi_t{i}")

    if rainfall is not None and rainfall.z_score is not None:
        features["spi_30d"] = rainfall.z_score
    else:
        missing.append("spi_30d")

    if lst is not None and lst.seasonal_anomaly is not None:
        features["lst_anomaly"] = lst.seasonal_anomaly
    else:
        missing.append("lst_anomaly")

    if drought is not None and drought.score is not None:
        features["drought_duration"] = float(drought.consecutive_periods or 0)
        features["prev_severity"] = float(score_to_severity(drought.score))
    else:
        missing.extend(["drought_duration", "prev_severity"])

    features["month"] = float(reference_date.month)
    return features, missing


async def evaluate_forecast_alerts(
    db: AsyncSession, *, reference_date: Optional[date] = None
) -> StageResult:
    """Raise predictive drought alerts where the model forecasts an escalation."""
    result = StageResult(stage=STAGE)
    reference_date = reference_date or datetime.now(timezone.utc).date()

    try:
        predictor = get_predictor()
    except ModelNotAvailable as exc:
        # Not an error: no deployment is obliged to have trained a model. Saying
        # so is more useful than a failed stage that reads like a bug.
        result.status = "partial"
        result.details = {"note": str(exc), "raised": 0}
        logger.info("forecast alerts skipped: %s", exc)
        return result

    # Imported here, not at module level: endpoints/ml.py imports
    # analytics_service, which this module also imports, so a top-level import
    # would be circular. Reused rather than restated so the severity encoding
    # stays identical to the on-demand endpoint's.
    from app.api.v1.endpoints.ml import _score_to_severity

    ndvi = await _ndvi_lags(db)
    derived = await _latest_features(db, ("rainfall_mm", "lst_day_c"))
    droughts = await _latest_drought_scores(db)
    geography = await _region_geography(db)

    hazard = alert_rules.HAZARD_DROUGHT_FORECAST
    open_alerts = {
        a.region_id: a
        for a in (
            await db.execute(
                select(Alert).where(
                    Alert.hazard == hazard,
                    Alert.status == alert_rules.STATUS_ACTIVE,
                )
            )
        ).scalars().all()
    }
    resolved = {
        a.region_id: a.resolved_at
        for a in (
            await db.execute(
                select(Alert).where(
                    Alert.hazard == hazard,
                    Alert.status == alert_rules.STATUS_RESOLVED,
                )
            )
        ).scalars().all()
        if a.resolved_at
    }

    # Only regions the model was trained on and that have a current hazard
    # picture to escalate from. An unseen region cannot be encoded at all.
    candidates = sorted(set(droughts) & set(predictor.region_id_classes))
    result.records_in = len(candidates)

    raised = escalated = updated = closed = suppressed = incomplete = 0
    errors: list[str] = []
    required = [f for f in predictor.features if f != "region_id_enc"]

    for region_id in candidates:
        drought = droughts.get(region_id)
        row, _missing = build_feature_row(
            reference_date=reference_date,
            ndvi=ndvi.get(region_id, []),
            rainfall=derived.get((region_id, "rainfall_mm")),
            lst=derived.get((region_id, "lst_day_c")),
            drought=drought,
            score_to_severity=_score_to_severity,
        )

        if any(f not in row for f in required):
            # A prediction from substituted defaults is worse than none: it would
            # be indistinguishable from a real forecast.
            incomplete += 1
            continue

        try:
            prediction = predictor.predict(region_id, row)
        except ValueError as exc:
            # A feature the model wants that this loader does not produce, or an
            # encoding failure. Recorded, never guessed around.
            if len(errors) < MAX_REPORTED_ERRORS:
                errors.append(f"{region_id}: {exc}")
            continue

        lead_weeks = int(prediction.get("lead_time_weeks") or 0)
        existing = open_alerts.get(region_id)
        decision = alert_rules.evaluate_forecast(
            region_id=region_id,
            reference_date=reference_date,
            predicted_level=str(prediction["severity_name"]).upper(),
            current_level=drought.level if drought is not None else None,
            confidence=prediction.get("confidence"),
            lead_time_weeks=lead_weeks or None,
            forecast_target_date=(
                reference_date + timedelta(weeks=lead_weeks) if lead_weeks else None
            ),
            model_version=prediction.get("model_version"),
            contributing_factors=prediction.get("contributing_factors"),
            existing_severity=existing.severity if existing else None,
            existing_status=existing.status if existing else None,
            last_resolved_on=(
                resolved[region_id].date() if region_id in resolved else None
            ),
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
        "candidates": len(candidates),
        "raised": raised,
        "escalated": escalated,
        "updated": updated,
        "resolved": closed,
        "suppressed": suppressed,
        "incomplete_features": incomplete,
        "model_version": predictor.metadata.get("model_version"),
        "errors": errors,
    }
    if errors:
        result.status = "partial"
    logger.info("forecast alerts: %s", result.details)
    return result
