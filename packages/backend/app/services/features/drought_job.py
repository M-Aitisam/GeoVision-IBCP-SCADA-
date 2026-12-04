# packages/backend/app/services/features/drought_job.py
"""Module 9.2 — compute and persist weekly Drought Scores for every district.

    python -m app.services.features.drought_job [--date YYYY-MM-DD] [--region ID ...]

Reads stored observations only; it never contacts Earth Engine and never
changes ingestion. For each district and one week-ending date:

  NDVI    latest usable MOD13Q1 composite within NDVI_MAX_AGE_DAYS
  SPI     computed from the stored CHIRPS daily rainfall: the SPI window's
          total against the same calendar window in every prior year
  LST     latest usable MOD11A2 day composite within LST_MAX_AGE_DAYS, minus
          that district's monthly climatology (gv_metric_baselines), minus
          the country-wide drift over the trailing LST_DRIFT_WINDOW_DAYS

A district missing any of the three is SKIPPED with a recorded reason. No
input is ever zero-filled, mean-filled or carried forward.

Everything is bulk: a fixed handful of queries regardless of district count,
because the database is a round trip to another continent (see
analytics_service.py for the measured cost of N+1 here).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional, Sequence

from sqlalchemy import and_, exists, func, or_, select, union_all
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.databases.timestampdb.events import RegionGeometryStats
from app.databases.timestampdb.intelligence import MetricBaseline
from app.databases.timestampdb.models import HistoryObservation as History
from app.databases.timestampdb.models import SatelliteObservation as Observation
from app.db.database import AsyncSessionLocal
from app.db.models import DroughtScore
from app.intelligence.baselines import BASELINE_VERSION, PERIOD_MONTH, shared_drift
from app.intelligence.quality import STATUS_UNUSABLE
from app.services.features.drought_service import DroughtService

logger = logging.getLogger("app.features.drought")

# Bump when the maths changes, so old rows stay interpretable.
# d2: the LST anomaly has the country-wide sensor drift removed (_lst_drift).
CALCULATION_VERSION = "d2"

REGION_TYPE = "district"

# Sources, matching the analytics cascade's FEATURE_METRICS.
NDVI_SOURCE = ("mod13q1", "ndvi")
RAIN_SOURCE = ("chirps", "rainfall_mm")
LST_SOURCE = ("mod11a2", "lst_day_c")

# How old an input may be relative to the score date. NDVI is a 16-day
# composite whose date is the composite START, so a current one can be up to
# ~32 days old at publication; this matches analytics' CURRENT_WINDOW_DAYS.
# LST is an 8-day composite, so two periods.
NDVI_MAX_AGE_DAYS = 32
LST_MAX_AGE_DAYS = 16

# MOD11A2 day LST reads progressively colder from 2023 while night LST does
# not: the signature of Terra's drifting overpass time, not of the weather
# (packages/ml-pipeline/MODEL_IMPROVEMENT_REPORT.md). Every district shares
# it and it lasts years, so it is estimated as the mean anomaly over all
# districts across the trailing year and subtracted. A heat wave lasts weeks
# and survives the subtraction; a whole year that is genuinely hot across the
# whole country does not, which is the cost of the correction.
#
# Mirrors packages/ml-pipeline/preprocess/features.py (LST_DRIFT_WINDOW_DAYS,
# LST_DRIFT_MIN_DAYS), which applies it to the forecast model's label, so the
# stored score and the model's target mean the same thing. The baselines
# differ: here they are rebuilt from every stored year, there they are fixed
# to the training years.
LST_DRIFT_WINDOW_DAYS = 365
LST_DRIFT_MIN_DAYS = 90

# Hysteresis counts in weeks, and "consecutive" means exactly this apart.
WEEK = timedelta(days=7)

UPSERT_CHUNK = 200

# Skip reasons, surfaced in the job summary.
SKIP_NO_NDVI = "missing_ndvi"
SKIP_NO_LST = "missing_lst"
SKIP_NO_LST_BASELINE = "missing_lst_baseline"
SKIP_RAIN_WINDOW = "incomplete_rainfall_window"
SKIP_SPI_HISTORY = "insufficient_spi_history"
SKIP_SPI_UNFIT = "spi_distribution_not_fittable"
SKIP_ERROR = "computation_error"


# ---------------------------------------------------------------------------
# Pure helpers (unit-tested without a database)
# ---------------------------------------------------------------------------


def week_ending(day: date) -> date:
    """The Sunday on or before `day`.

    Scores live on a weekly grid so "the previous week" is well defined.
    Without it, a job run daily would compare today with yesterday and call
    two days "two consecutive weeks".
    """
    return day - timedelta(days=(day.weekday() + 1) % 7)


def calendar_window(end: date, year: int, days: int) -> tuple[date, date]:
    """The `days`-long window ending on `end`'s month/day in `year`.

    29 February maps to 28 February in non-leap years.
    """
    try:
        window_end = end.replace(year=year)
    except ValueError:
        window_end = date(year, 2, 28)
    return window_end - timedelta(days=days - 1), window_end


def resolve_severity(
    *,
    raw_severity: str,
    score_date: date,
    previous_severity: Optional[str],
    previous_score: Optional[int],
    previous_score_date: Optional[date],
) -> str:
    """Two-consecutive-week hysteresis.

    `previous_*` describe the most recent stored row BEFORE `score_date`.
    `previous_severity` is that row's final (post-hysteresis) tier, and its
    raw tier is rebuilt from its stored numeric score.

    The tier changes to `raw_severity` only if the previous row is exactly one
    week earlier AND its raw tier was the same `raw_severity`, i.e. the new
    tier has now held for two consecutive weeks. Otherwise the previous final
    tier is kept. A gap in the weekly series never counts as consecutive.
    """
    if previous_severity is None:
        return raw_severity
    if raw_severity == previous_severity:
        return raw_severity

    consecutive = (
        previous_score_date is not None and score_date - previous_score_date == WEEK
    )
    if consecutive and previous_score is not None:
        previous_raw = DroughtService.classify_severity(previous_score)
        if previous_raw == raw_severity:
            return raw_severity

    return DroughtService.apply_hysteresis(previous_severity, raw_severity)


# ---------------------------------------------------------------------------
# Data access (bulk)
# ---------------------------------------------------------------------------


def _usable(dataset: str, metric: str):
    return and_(
        Observation.dataset == dataset,
        Observation.metric == metric,
        Observation.value.isnot(None),
        or_(
            Observation.quality_status.is_(None),
            Observation.quality_status != STATUS_UNUSABLE,
        ),
    )


async def _default_score_date(db: AsyncSession) -> Optional[date]:
    """Newest week-ending date that every input dataset has reached.

    Using today would ask for rainfall and composites that have not been
    published yet, and every district would be skipped for that reason alone.
    """
    sources = (NDVI_SOURCE, RAIN_SOURCE, LST_SOURCE)
    rows = (
        await db.execute(
            select(Observation.dataset, func.max(Observation.observation_date))
            .where(
                or_(*(and_(Observation.dataset == d, Observation.metric == m) for d, m in sources)),
                Observation.value.isnot(None),
            )
            .group_by(Observation.dataset)
        )
    ).all()
    latest = {dataset: day for dataset, day in rows if day is not None}
    if any(d not in latest for d, _ in sources):
        return None
    today = datetime.now(timezone.utc).date()
    return week_ending(min(min(latest.values()), today))


async def _latest_per_region(
    db: AsyncSession,
    source: tuple[str, str],
    region_ids: Sequence[str],
    since: date,
    until: date,
) -> dict[str, tuple[float, date]]:
    """Each district's own newest usable value in [since, until].

    DISTINCT ON keeps this one query for all districts, and guarantees each
    district gets ITS latest observation, never a global latest.
    """
    dataset, metric = source
    rows = (
        await db.execute(
            select(Observation.region_id, Observation.value, Observation.observation_date)
            .where(
                _usable(dataset, metric),
                Observation.region_id.in_(region_ids),
                Observation.observation_date >= since,
                Observation.observation_date <= until,
            )
            .distinct(Observation.region_id)
            .order_by(
                Observation.region_id,
                Observation.observation_date.desc(),
                Observation.observation_timestamp.desc(),
            )
        )
    ).all()
    return {r.region_id: (float(r.value), r.observation_date) for r in rows}


async def _lst_composites(
    db: AsyncSession, region_ids: Sequence[str], since: date, until: date
) -> list[tuple[str, float, date]]:
    """Every usable LST composite of these districts in [since, until]: one
    query, ~46 composites per district per year."""
    dataset, metric = LST_SOURCE
    rows = (
        await db.execute(
            select(Observation.region_id, Observation.value, Observation.observation_date)
            .where(
                _usable(dataset, metric),
                Observation.region_id.in_(region_ids),
                Observation.observation_date >= since,
                Observation.observation_date <= until,
            )
        )
    ).all()
    return [(r.region_id, float(r.value), r.observation_date) for r in rows]


async def _lst_baselines(
    db: AsyncSession, region_ids: Sequence[str], months: set[int]
) -> dict[tuple[str, int], MetricBaseline]:
    if not months:
        return {}
    dataset, metric = LST_SOURCE
    rows = (
        await db.execute(
            select(MetricBaseline).where(
                MetricBaseline.metric == metric,
                MetricBaseline.dataset == dataset,
                MetricBaseline.period_type == PERIOD_MONTH,
                MetricBaseline.period_key.in_(sorted(months)),
                MetricBaseline.calculation_version == BASELINE_VERSION,
                MetricBaseline.region_id.in_(region_ids),
            )
        )
    ).scalars().all()
    return {(b.region_id, b.period_key): b for b in rows}


async def _rainfall_windows(
    db: AsyncSession, region_ids: Sequence[str], score_date: date, days: int
) -> tuple[dict[str, dict[int, tuple[int, float]]], int]:
    """Daily rainfall summed per district per year's calendar window.

    Returns ({region: {year: (days_present, total_mm)}}, current_year). One
    query covers the current window and every prior year's matching window.
    Values are first averaged per (district, day), so a duplicated source
    image could never double-count a day.

    Years before the live table come from gv_history_observations (the
    archived CHIRPS days, already quality-filtered); a day the live table
    holds is never also taken from there.
    """
    dataset, metric = RAIN_SOURCE
    live_first = await db.scalar(
        select(func.min(Observation.observation_date)).where(_usable(dataset, metric))
    )
    history_first = await db.scalar(
        select(func.min(History.observation_date)).where(
            History.dataset == dataset, History.metric == metric
        )
    )
    known = [d for d in (live_first, history_first) if d is not None]
    if not known:
        return {}, score_date.year
    first = min(known)

    windows = {
        year: calendar_window(score_date, year, days)
        for year in range(first.year, score_date.year + 1)
    }
    live = (
        select(
            Observation.region_id.label("region_id"),
            Observation.observation_date.label("day"),
            func.avg(Observation.value).label("mm"),
        )
        .where(
            _usable(dataset, metric),
            Observation.region_id.in_(region_ids),
            or_(*(Observation.observation_date.between(s, e) for s, e in windows.values())),
        )
        .group_by(Observation.region_id, Observation.observation_date)
    )
    archived = select(
        History.region_id.label("region_id"),
        History.observation_date.label("day"),
        History.value.label("mm"),
    ).where(
        History.dataset == dataset,
        History.metric == metric,
        History.region_id.in_(region_ids),
        or_(*(History.observation_date.between(s, e) for s, e in windows.values())),
        ~exists().where(
            _usable(dataset, metric),
            Observation.region_id == History.region_id,
            Observation.observation_date == History.observation_date,
        ),
    )
    rows = (await db.execute(union_all(live, archived))).all()

    per_region: dict[str, dict[int, list[float]]] = defaultdict(lambda: defaultdict(list))
    for r in rows:
        for year, (start, end) in windows.items():
            if start <= r.day <= end:
                per_region[r.region_id][year].append(float(r.mm))
                break
    return (
        {
            region: {year: (len(v), sum(v)) for year, v in years.items()}
            for region, years in per_region.items()
        },
        score_date.year,
    )


async def _previous_scores(
    db: AsyncSession, region_ids: Sequence[str], score_date: date
) -> dict[str, DroughtScore]:
    """Each district's most recent stored score strictly before `score_date`.

    Strictly before, so re-running the same week compares against last week
    rather than against itself.
    """
    rows = (
        await db.execute(
            select(DroughtScore)
            .where(DroughtScore.region_id.in_(region_ids), DroughtScore.score_date < score_date)
            .distinct(DroughtScore.region_id)
            .order_by(DroughtScore.region_id, DroughtScore.score_date.desc())
        )
    ).scalars().all()
    return {r.region_id: r for r in rows}


# ---------------------------------------------------------------------------
# Computation
# ---------------------------------------------------------------------------


@dataclass
class _Skip:
    reason: str
    detail: str


def lst_drift(
    composites: Sequence[tuple[str, float, date]],
    baselines: dict[tuple[str, int], MetricBaseline],
) -> float:
    """Mean anomaly over every district's LST composites in the drift window.

    `composites` is (region_id, value, observation_date) for the trailing
    LST_DRIFT_WINDOW_DAYS. Composites without a sufficient baseline are left
    out rather than guessed. Returns 0.0, no correction, when the window
    spans fewer than LST_DRIFT_MIN_DAYS: too short to call anything a drift.
    """
    return shared_drift(composites, baselines, min_days=LST_DRIFT_MIN_DAYS)


def _score_region(
    region_id: str,
    score_date: date,
    ndvi: Optional[tuple[float, date]],
    lst: Optional[tuple[float, date]],
    baselines: dict[tuple[str, int], MetricBaseline],
    rain: dict[int, tuple[int, float]],
    window_days: int,
    previous: Optional[DroughtScore],
    drift: float = 0.0,
) -> dict[str, Any] | _Skip:
    if ndvi is None:
        return _Skip(SKIP_NO_NDVI, f"no usable NDVI within {NDVI_MAX_AGE_DAYS} days")
    if lst is None:
        return _Skip(SKIP_NO_LST, f"no usable LST within {LST_MAX_AGE_DAYS} days")

    lst_value, lst_date = lst
    baseline = baselines.get((region_id, lst_date.month))
    if baseline is None or not baseline.is_sufficient or baseline.mean_value is None:
        return _Skip(SKIP_NO_LST_BASELINE, f"no sufficient LST climatology for month {lst_date.month}")
    lst_anomaly = lst_value - baseline.mean_value - drift

    days_now, total_now = rain.get(score_date.year, (0, 0.0))
    if days_now < window_days:
        return _Skip(
            SKIP_RAIN_WINDOW,
            f"rainfall window has {days_now}/{window_days} days",
        )
    reference = [
        total
        for year, (count, total) in rain.items()
        if year < score_date.year and count >= window_days
    ]
    if len(reference) < settings.DROUGHT_SPI_MIN_YEARS:
        return _Skip(
            SKIP_SPI_HISTORY,
            f"{len(reference)} complete reference year(s); "
            f"{settings.DROUGHT_SPI_MIN_YEARS} required",
        )
    spi = DroughtService.compute_spi(total_now, reference)
    if spi is None:
        return _Skip(SKIP_SPI_UNFIT, "reference rainfall cannot support a gamma fit")

    ndvi_value, ndvi_date = ndvi
    ndvi_scaled = DroughtService.compute_scaled_ndvi(ndvi_value)
    spi_scaled = DroughtService.compute_scaled_spi(spi)
    lst_scaled = DroughtService.compute_scaled_lst(lst_anomaly)
    score = DroughtService.combine_scaled(ndvi_scaled, spi_scaled, lst_scaled)
    raw = DroughtService.classify_severity(score)

    final = resolve_severity(
        raw_severity=raw,
        score_date=score_date,
        previous_severity=previous.severity if previous else None,
        previous_score=previous.drought_score if previous else None,
        previous_score_date=previous.score_date if previous else None,
    )
    return {
        "region_id": region_id,
        "score_date": score_date,
        "drought_score": score,
        "severity": final,
        "previous_severity": previous.severity if previous else None,
        "ndvi_scaled": round(ndvi_scaled, 3),
        "spi_scaled": round(spi_scaled, 3),
        "lst_scaled": round(lst_scaled, 3),
        "ndvi_value": round(ndvi_value, 4),
        "ndvi_observation_date": ndvi_date,
        "spi_value": round(spi, 3),
        "spi_reference_years": len(reference),
        "lst_anomaly_c": round(lst_anomaly, 3),
        "lst_observation_date": lst_date,
        "calculation_version": CALCULATION_VERSION,
    }


async def _upsert(db: AsyncSession, rows: list[dict[str, Any]]) -> int:
    """Insert or update on (region_id, score_date); the id is preserved."""
    written = 0
    now = datetime.now(timezone.utc)
    for start in range(0, len(rows), UPSERT_CHUNK):
        chunk = [r | {"updated_at": now} for r in rows[start : start + UPSERT_CHUNK]]
        stmt = pg_insert(DroughtScore).values(chunk)
        stmt = stmt.on_conflict_do_update(
            constraint="uq_drought_region_score_date",
            set_={
                col: stmt.excluded[col]
                for col in chunk[0]
                if col not in {"region_id", "score_date"}
            },
        )
        await db.execute(stmt)
        written += len(chunk)
    return written


async def evaluate_regions(
    db: AsyncSession, score_date: date, region_ids: Sequence[str]
) -> dict[str, dict[str, Any] | _Skip]:
    """Compute every district's row, or the reason it was skipped. No writes.

    `score_date` must already be on the weekly grid. Separate from the write
    path so a caller can inspect why a district has no score without
    persisting anything.
    """
    regions = list(region_ids)
    window_days = settings.DROUGHT_SPI_WINDOW_DAYS
    ndvi = await _latest_per_region(
        db, NDVI_SOURCE, regions, score_date - timedelta(days=NDVI_MAX_AGE_DAYS), score_date
    )
    lst = await _latest_per_region(
        db, LST_SOURCE, regions, score_date - timedelta(days=LST_MAX_AGE_DAYS), score_date
    )
    # Every month, not just the current composites': the drift window spans
    # a year of composites.
    baselines = await _lst_baselines(db, regions, set(range(1, 13)))
    drift = lst_drift(
        await _lst_composites(
            db, regions, score_date - timedelta(days=LST_DRIFT_WINDOW_DAYS - 1), score_date
        ),
        baselines,
    )
    rain, _ = await _rainfall_windows(db, regions, score_date, window_days)
    previous = await _previous_scores(db, regions, score_date)

    outcomes: dict[str, dict[str, Any] | _Skip] = {}
    for region_id in regions:
        try:
            outcome = _score_region(
                region_id,
                score_date,
                ndvi.get(region_id),
                lst.get(region_id),
                baselines,
                rain.get(region_id, {}),
                window_days,
                previous.get(region_id),
                drift,
            )
        except (TypeError, ValueError) as exc:
            # One malformed input must not abort the other districts.
            logger.warning("drought %s %s: %s", region_id, score_date, exc)
            outcome = _Skip(SKIP_ERROR, str(exc))
        if isinstance(outcome, _Skip):
            logger.debug("drought %s %s skipped: %s", region_id, score_date, outcome.detail)
        outcomes[region_id] = outcome
    return outcomes


async def _compute(
    db: AsyncSession,
    score_date: Optional[date],
    region_ids: Optional[Sequence[str]],
) -> dict[str, Any]:
    if score_date is None:
        score_date = await _default_score_date(db)
        if score_date is None:
            return _summary(None, 0, 0, Counter(), Counter(), note="no NDVI, rainfall or LST observations stored")
    else:
        today = datetime.now(timezone.utc).date()
        if score_date > today:
            raise ValueError(f"score_date {score_date} is in the future")
        score_date = week_ending(score_date)

    region_stmt = select(RegionGeometryStats.region_id)
    if region_ids:
        region_stmt = region_stmt.where(RegionGeometryStats.region_id.in_(list(region_ids)))
    regions = sorted((await db.execute(region_stmt)).scalars().all())
    if not regions:
        note = (
            "none of the requested regions exist"
            if region_ids
            else "gv_region_geometry_stats is empty; run the analytics cycle once to populate it"
        )
        return _summary(score_date, 0, 0, Counter(), Counter(), note=note)

    outcomes = await evaluate_regions(db, score_date, regions)
    rows = [o for o in outcomes.values() if not isinstance(o, _Skip)]
    skipped: Counter[str] = Counter(o.reason for o in outcomes.values() if isinstance(o, _Skip))

    written = await _upsert(db, rows) if rows else 0
    await db.commit()

    severities = Counter(r["severity"] for r in rows)
    logger.info(
        "drought %s: %d scored, %d skipped %s",
        score_date, written, sum(skipped.values()), dict(skipped),
    )
    return _summary(score_date, len(regions), written, skipped, severities)


def _summary(
    score_date: Optional[date],
    considered: int,
    processed: int,
    skipped: Counter,
    severities: Counter,
    note: Optional[str] = None,
) -> dict[str, Any]:
    summary: dict[str, Any] = {
        "score_date": score_date.isoformat() if score_date else None,
        "region_type": REGION_TYPE,
        "regions_considered": considered,
        "regions_processed": processed,
        "regions_skipped": sum(skipped.values()),
        "skipped_reasons": dict(skipped),
        "severity_counts": dict(severities),
        "calculation_version": CALCULATION_VERSION,
    }
    if note:
        summary["note"] = note
    return summary


async def run_drought_computation(
    score_date: Optional[date] = None,
    *,
    db: Optional[AsyncSession] = None,
    region_ids: Optional[Sequence[str]] = None,
) -> dict[str, Any]:
    """Compute, apply hysteresis to, and upsert Drought Scores.

    `score_date` is snapped to its week-ending Sunday. When omitted, it is the
    newest week every input dataset has reached. Pass `db` to reuse a
    request's session. Otherwise the shared AsyncSessionLocal is used, on the
    app's one engine. The transaction is committed on success and rolled back
    on any database error, which is re-raised rather than swallowed.
    """
    if db is not None:
        try:
            return await _compute(db, score_date, region_ids)
        except SQLAlchemyError:
            await db.rollback()
            raise

    async with AsyncSessionLocal() as session:
        try:
            return await _compute(session, score_date, region_ids)
        except SQLAlchemyError:
            await session.rollback()
            raise


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.services.features.drought_job",
        description="Compute weekly Drought Scores (Module 9.2) from stored observations.",
    )
    parser.add_argument(
        "--date",
        type=date.fromisoformat,
        help="score date (YYYY-MM-DD); snapped to its week-ending Sunday",
    )
    parser.add_argument(
        "--region", action="append", help="limit to these region ids (repeatable)"
    )
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args(argv)

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    # Per-district skip lines are INFO; keep the default output to the summary.
    if not args.verbose:
        logger.setLevel(logging.WARNING)

    try:
        summary = asyncio.run(run_drought_computation(args.date, region_ids=args.region))
    except (SQLAlchemyError, ValueError) as exc:
        logging.getLogger("app.features.drought").error("drought job failed: %s", exc)
        return 1
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
