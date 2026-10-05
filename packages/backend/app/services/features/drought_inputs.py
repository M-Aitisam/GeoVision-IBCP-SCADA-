# packages/backend/app/services/features/drought_inputs.py
"""Fetch only the observations the Drought Score needs, score, then prune.

Why this exists
---------------
The full 2016–present archive of CHIRPS, MOD13Q1 and MOD11A2 is ~690k rows
(~630 MB with indexes), more than the Supabase free tier holds next to the
Sentinel archive. The Drought Score does not need it:

- NDVI: each district's newest composite in the 32 days before the score date.
- LST:  each district's newest composite in the 16 days before the score date
        (the anomaly reference is the stored monthly climatology in
        gv_metric_baselines, which is kept).
- SPI:  the 30-day rainfall total ending on the score date, in the current
        year AND in the same calendar window of every earlier year
        (DroughtService.compute_spi needs >= DROUGHT_SPI_MIN_YEARS of them).

So for a trend of W weekly scores ending at D, this fetches, per year, only
the window [D_first - 29 d, D], plus ~7 weeks of MODIS: about 1/60th of the
archive. After scoring, every input that matters is stored on the
drought_scores row itself (ndvi_value, spi_value, lst_anomaly_c, the scaled
components and the dates), so the past-year rainfall rows are deleted again.
What stays is the current-year windows: under ~10 MB.

Nothing here is a second pipeline. Every fetch goes through the existing
IngestionPipeline (same extractor, ROI, validation and upsert), in "test" mode
so the backfill cursors and the automated backfill queue are never touched,
and every score comes from the existing drought job.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import and_, delete, func, or_, select

from app.core.config import settings as app_settings
from app.databases.timestampdb.models import SatelliteObservation as Observation
from app.ingestion.windows import DateWindow
from app.services.features.drought_job import (
    LST_MAX_AGE_DAYS,
    LST_SOURCE,
    NDVI_MAX_AGE_DAYS,
    NDVI_SOURCE,
    RAIN_SOURCE,
    calendar_window,
    run_drought_computation,
    week_ending,
)

logger = logging.getLogger("app.features.drought")

DEFAULT_TREND_WEEKS = 4
# Measured on the live table (heap + indexes / rows); used only for estimates.
BYTES_PER_ROW = 920
DROUGHT_DATASETS = (NDVI_SOURCE[0], RAIN_SOURCE[0], LST_SOURCE[0])


@dataclass
class InputPlan:
    """Exactly which windows to fetch for scores at `score_dates`.

    Windows are half-open [start, end), as DateWindow is everywhere else.
    `rain_reference` are the past-year windows that exist only to fit SPI and
    are pruned after scoring; `rain_current` is kept.
    """

    score_dates: list[date]
    ndvi: DateWindow
    lst: DateWindow
    rain_current: DateWindow
    rain_reference: list[DateWindow] = field(default_factory=list)
    # Whole calendar months the LST window touches, in every prior year: just
    # enough raw history to rebuild those months' LST climatology (the anomaly
    # reference) when it has been degraded. Pruned after the rebuild.
    lst_reference: list[DateWindow] = field(default_factory=list)

    @property
    def reference(self) -> list[DateWindow]:
        return [*self.rain_reference, *self.lst_reference]

    def windows(self) -> dict[str, list[DateWindow]]:
        # Oldest first, so the newest run is the last to touch each checkpoint.
        return {
            NDVI_SOURCE[0]: [self.ndvi],
            LST_SOURCE[0]: [*self.lst_reference, self.lst],
            RAIN_SOURCE[0]: [*self.rain_reference, self.rain_current],
        }

    def estimate(self, regions: int = 119) -> dict[str, Any]:
        """Rows and MB, peak (during the run) and kept (after pruning)."""
        def rows_for(window: DateWindow, cadence_days: int) -> int:
            return regions * max(1, -(-window.days // cadence_days))

        ndvi = rows_for(self.ndvi, 16)
        lst = rows_for(self.lst, 8)
        current = rows_for(self.rain_current, 1)
        reference = sum(rows_for(w, 1) for w in self.rain_reference) + sum(
            rows_for(w, 8) for w in self.lst_reference
        )
        peak = ndvi + lst + current + reference
        kept = ndvi + lst + current
        mb = lambda rows: round(rows * BYTES_PER_ROW / 1_000_000, 1)  # noqa: E731
        return {
            "rows_peak": peak,
            "rows_kept": kept,
            "mb_peak": mb(peak),
            "mb_kept": mb(kept),
        }


def plan_inputs(
    latest_score_date: date,
    weeks: int = DEFAULT_TREND_WEEKS,
    history_start: Optional[date] = None,
    spi_days: Optional[int] = None,
) -> InputPlan:
    """Windows for `weeks` weekly scores ending at `latest_score_date`.

    Pure, so the arithmetic is unit-tested without Earth Engine or a database.
    """
    if weeks < 1:
        raise ValueError("weeks must be at least 1")
    history_start = history_start or date(2016, 1, 1)
    spi_days = spi_days or app_settings.DROUGHT_SPI_WINDOW_DAYS

    last = week_ending(latest_score_date)
    first = last - timedelta(days=7 * (weeks - 1))
    score_dates = [first + timedelta(days=7 * i) for i in range(weeks)]
    one_day = timedelta(days=1)

    ndvi = DateWindow(first - timedelta(days=NDVI_MAX_AGE_DAYS), last + one_day)
    lst = DateWindow(first - timedelta(days=LST_MAX_AGE_DAYS), last + one_day)

    def rain_window(years_back: int) -> DateWindow:
        # Shift the whole span back by whole years, each end on its own year,
        # so a trend that crosses 1 January (first in December, last in
        # January) stays one contiguous window instead of an inverted one.
        # This mirrors drought_job._rainfall_windows, which places every
        # score date's 30-day window by calendar_window in each year.
        start, _ = calendar_window(first, first.year - years_back, spi_days)
        _, end = calendar_window(last, last.year - years_back, spi_days)
        return DateWindow(start, end + one_day)

    reference = []
    for years_back in range(1, last.year - history_start.year + 1):
        window = rain_window(years_back)
        # A window reaching before the archive start could never be complete,
        # and the SPI fit counts complete years only.
        if window.start >= history_start:
            reference.append(window)
    reference.reverse()  # oldest first

    lst_first_month = date(lst.start.year, lst.start.month, 1)
    lst_last_day = lst.end - one_day

    def lst_month_window(years_back: int) -> DateWindow:
        start = date(lst_first_month.year - years_back, lst_first_month.month, 1)
        last_month = date(lst_last_day.year - years_back, lst_last_day.month, 1)
        next_month = date(last_month.year + last_month.month // 12, last_month.month % 12 + 1, 1)
        return DateWindow(start, next_month)

    lst_reference = [
        lst_month_window(k)
        for k in range(last.year - history_start.year, 0, -1)
        if lst_month_window(k).start >= history_start
    ]
    return InputPlan(
        score_dates=score_dates,
        ndvi=ndvi,
        lst=lst,
        rain_current=rain_window(0),
        rain_reference=reference,
        lst_reference=lst_reference,
    )


# ---------------------------------------------------------------------------
# Execution
# ---------------------------------------------------------------------------


_CHECKPOINT_FIELDS = (
    "last_successful_observation_date",
    "requested_until",
    "latest_available_at_source",
    "availability_status",
    "last_status",
    "last_error",
)


async def _snapshot_checkpoints(store: Any) -> dict[str, dict[str, Any]]:
    snap: dict[str, dict[str, Any]] = {}
    for name in DROUGHT_DATASETS:
        row = await store.get_checkpoint(name)
        snap[name] = {f: getattr(row, f, None) for f in _CHECKPOINT_FIELDS} if row else {}
    return snap


async def _restore_checkpoints(
    store: Any, snapshot: dict[str, dict[str, Any]], newest: dict[str, Optional[date]]
) -> None:
    """Put the daily job's resume point back where it was.

    Fetching a 2016 window moves `last_successful_observation_date` to 2016,
    and the next daily run would then re-fetch a decade. The watermark is set
    to the later of its original value and what this run actually stored.
    """
    for name, fields in snapshot.items():
        if not fields:
            continue
        restored = dict(fields)
        original = fields.get("last_successful_observation_date")
        fetched = newest.get(name)
        if fetched and (original is None or fetched > original):
            restored["last_successful_observation_date"] = fetched
        await store.save_checkpoint(name, **restored)


def _rows_in(dataset: str, window: DateWindow):
    return and_(
        Observation.dataset == dataset,
        Observation.observation_date >= window.start,
        Observation.observation_date < window.end,
    )


async def _empty_windows(
    session: Any, dataset: str, windows: list[DateWindow]
) -> list[tuple[str, DateWindow]]:
    """The windows holding no rows of `dataset` yet.

    Only these are pruned afterwards, so this command can never delete
    archive data that was already stored (for example after a full backfill
    is restored on a larger plan).
    """
    empty = []
    for window in windows:
        found = await session.scalar(
            select(func.count()).select_from(Observation).where(_rows_in(dataset, window))
        )
        if not found:
            empty.append((dataset, window))
    return empty


async def _prune(session: Any, targets: list[tuple[str, DateWindow]]) -> int:
    if not targets:
        return 0
    result = await session.execute(
        delete(Observation).where(or_(*(_rows_in(d, w) for d, w in targets)))
    )
    await session.commit()
    return result.rowcount or 0


async def _rebuild_lst_baselines(session: Any, up_to: date) -> dict[str, int]:
    """Recompute the MOD11A2 monthly climatologies from what is now stored.

    Same function and parameters as the analytics cascade's baselines stage,
    so the result is identical to what the nightly run would produce over the
    same rows. persist_baselines refuses to replace a richer baseline, so
    months without reference history this run are left as they were.
    """
    from app.intelligence.baselines import compute_monthly_baselines, persist_baselines

    sufficient = 0
    computed = 0
    for metric in ("lst_day_c", "lst_night_c"):
        rows = await compute_monthly_baselines(
            session, metric=metric, dataset=LST_SOURCE[0], aggregation="mean", up_to=up_to
        )
        written = await persist_baselines(session, rows)
        computed += written.computed
        sufficient += written.sufficient
    return {"computed": computed, "sufficient": sufficient}


async def refresh_drought_inputs(
    pipeline: Any,
    store: Any,
    session: Any,
    *,
    weeks: int = DEFAULT_TREND_WEEKS,
    until: Optional[date] = None,
    prune: bool = True,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Fetch the planned windows, score every week oldest first, prune.

    `pipeline` is an IngestionPipeline built on `store` whose settings carry
    GEE_TARGET_END = `until`; `session` is the AsyncSession behind `store`,
    used for scoring and pruning.
    """
    from app.ingestion.registry import DATASETS

    until = until or datetime.now(timezone.utc).date()
    pipeline.prepare()

    # Score up to the newest week every source has actually published.
    available: dict[str, Optional[date]] = {
        name: pipeline.extractor.latest_available(DATASETS[name], until)
        for name in DROUGHT_DATASETS
    }
    missing = [name for name, day in available.items() if day is None]
    if missing:
        raise RuntimeError(f"no observations at source for: {', '.join(missing)}")
    latest = min(day for day in available.values() if day is not None)

    plan = plan_inputs(
        latest,
        weeks,
        history_start=pipeline.settings.GEE_HISTORICAL_START,
    )
    summary: dict[str, Any] = {
        "source_latest": {k: v.isoformat() for k, v in available.items() if v},
        "score_dates": [d.isoformat() for d in plan.score_dates],
        "estimate": plan.estimate(),
        "dry_run": dry_run,
        "fetched": {},
        "scores": [],
    }

    prunable: list[tuple[str, DateWindow]] = []
    if prune:
        prunable += await _empty_windows(session, RAIN_SOURCE[0], plan.rain_reference)
        prunable += await _empty_windows(session, LST_SOURCE[0], plan.lst_reference)
    snapshot = await _snapshot_checkpoints(store)
    newest: dict[str, Optional[date]] = {}
    try:
        for dataset, windows in plan.windows().items():
            inserted = updated = 0
            for window in windows:
                result = await pipeline.run(
                    mode="test", dry_run=dry_run, only=[dataset], window_override=window
                )
                for outcome in result.outcomes:
                    if outcome.error:
                        raise RuntimeError(f"{dataset} {window}: {outcome.error}")
                    inserted += outcome.records_inserted
                    updated += outcome.records_updated
                    if outcome.latest_observation and (
                        newest.get(dataset) is None
                        or outcome.latest_observation > newest[dataset]
                    ):
                        newest[dataset] = outcome.latest_observation
            summary["fetched"][dataset] = {
                "windows": len(windows),
                "inserted": inserted,
                "updated": updated,
            }
    finally:
        if not dry_run:
            await _restore_checkpoints(store, snapshot, newest)

    if dry_run:
        summary["note"] = "dry run: nothing written, nothing scored"
        return summary

    # The LST anomaly is measured against these, so rebuild before scoring.
    summary["lst_baselines"] = await _rebuild_lst_baselines(session, up_to=until)

    # Oldest week first: hysteresis reads the previous week's stored row.
    for score_date in plan.score_dates:
        result = await run_drought_computation(score_date, db=session)
        summary["scores"].append(
            {
                "score_date": result["score_date"],
                "scored": result["regions_processed"],
                "skipped": result["regions_skipped"],
                "skipped_reasons": result["skipped_reasons"],
                "severity_counts": result["severity_counts"],
            }
        )

    summary["pruned_reference_rows"] = await _prune(session, prunable)
    summary["kept_preexisting_windows"] = len(plan.reference) - len(prunable) if prune else None
    return summary
