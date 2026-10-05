"""Planning helpers and policy for the unattended GEE backfill queue."""
from __future__ import annotations

from datetime import date, timedelta

from app.ingestion.registry import DATASETS
from app.ingestion.windows import DateWindow, chunked

# Sentinel2 is intentionally excluded — its 10-year history was already
# backfilled and its rows are backed up locally. Re-including it would
# re-ingest hundreds of MB of optical data we don't need.
BACKFILL_DATASETS = ("chirps", "mod13q1", "mod11a2", "sentinel1")

BACKFILL_CHUNK_DAYS = {
    "chirps": 30,      # daily data — 30-day chunks are safe
    "mod13q1": 60,     # 16-day composites — 60-day chunks fine
    "mod11a2": 30,     # 8-day composites — 30-day chunks fine
    "sentinel1": 15,   # SAR is heavy; 15-day chunks keep GEE happy at 30m scale
}

MAX_ATTEMPTS = 3


def validate_datasets(datasets: list[str] | None) -> list[str]:
    selected = datasets or list(BACKFILL_DATASETS)
    unknown = sorted(set(selected) - set(DATASETS))
    if unknown:
        raise ValueError(f"unknown backfill dataset(s): {', '.join(unknown)}")
    # A known dataset with no chunk size (sentinel2, excluded above) used to
    # pass here and then fail in planned_rows with a bare KeyError.
    unplannable = sorted(set(selected) - set(BACKFILL_CHUNK_DAYS))
    if unplannable:
        raise ValueError(
            f"not part of the automated backfill: {', '.join(unplannable)} "
            f"(plannable: {', '.join(BACKFILL_DATASETS)})"
        )
    return selected


def planned_rows(
    start: date, end: date, datasets: list[str] | None = None
) -> list[dict[str, object]]:
    if end < start:
        raise ValueError("backfill end must not precede start")
    rows: list[dict[str, object]] = []
    for dataset in validate_datasets(datasets):
        window = DateWindow(start, end + timedelta(days=1))
        for chunk in chunked(window, BACKFILL_CHUNK_DAYS[dataset]):
            rows.append(
                {
                    "dataset": dataset,
                    "chunk_start": chunk.start,
                    "chunk_end": chunk.end - timedelta(days=1),
                    "status": "pending",
                    "records_inserted": 0,
                    "attempts": 0,
                }
            )
    return rows