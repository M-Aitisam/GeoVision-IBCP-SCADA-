# packages/ml-pipeline/history/expand.py
"""Fill gv_history_observations (migration 0023) from the observation archive.

    python -m history.expand                 # every current archive year
    python -m history.expand --years 2016-2019
    python -m history.expand --check         # compare the table with the archive, write nothing

gv_history_archive keeps each year before the live table as one compressed
Parquet file, which SQL cannot aggregate. The backend's baselines and SPI are
SQL, so this writes the same observations as one row per district, dataset,
metric and day: the day's mean and how many archive rows it came from (only
scene products, Sentinel-1/2, ever have more than one).

Nothing is invented or filled: a day with no archive row has no table row.
Every archive copy is checksum-verified before it is read. Writes are upserts
on the primary key in batches, one transaction per year, then the year is read
back and its row count compared with what was computed. Rows are never
deleted.
"""
from __future__ import annotations

import argparse
import sys
from typing import Optional

import pandas as pd

from preprocess.config import METRICS

BATCH = 5_000

UPSERT = """
    INSERT INTO gv_history_observations
        (dataset, metric, region_id, observation_date, value, source_rows, archive_year)
    VALUES %s
    ON CONFLICT (dataset, metric, region_id, observation_date) DO UPDATE SET
        value = EXCLUDED.value, source_rows = EXCLUDED.source_rows, archive_year = EXCLUDED.archive_year
    WHERE (gv_history_observations.value, gv_history_observations.source_rows,
           gv_history_observations.archive_year)
          IS DISTINCT FROM (EXCLUDED.value, EXCLUDED.source_rows, EXCLUDED.archive_year)
"""


def daily_rows(frame: pd.DataFrame, year: int) -> pd.DataFrame:
    """One row per (dataset, metric, district, day): the mean and the row count."""
    unknown = sorted(set(frame["column"].astype(str)) - set(METRICS))
    if unknown:
        raise ValueError(f"{year}: archive columns with no dataset mapping: {unknown}")
    frame = frame.assign(
        dataset=frame["column"].astype(str).map(lambda c: METRICS[c].dataset),
        metric=frame["column"].astype(str).map(lambda c: METRICS[c].metric),
        region_id=frame["region_id"].astype(str),
        observation_date=pd.to_datetime(frame["observation_date"]).dt.date,
    )
    out = (frame.groupby(["dataset", "metric", "region_id", "observation_date"], observed=True)["value"]
           .agg(value="mean", source_rows="size").reset_index())
    out["archive_year"] = year
    return out


def _years(text: Optional[str]) -> Optional[set[int]]:
    if not text:
        return None
    from history.archive import parse_years

    return set(parse_years(text))


def stored_counts(conn) -> dict[int, int]:
    from sqlalchemy import text

    rows = conn.execute(text(
        "SELECT archive_year, count(*) FROM gv_history_observations GROUP BY archive_year"))
    return {int(y): int(n) for y, n in rows}


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--years", help="e.g. 2016-2023 or 2016,2018 (default: every current archive year)")
    parser.add_argument("--check", action="store_true", help="compare only; write nothing")
    args = parser.parse_args(argv)

    from psycopg2.extras import execute_values
    from sqlalchemy import create_engine

    from db_utils import load_settings, sync_engine_url
    from history.archive import current_rows, verify_row

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    wanted = _years(args.years)
    archive = [r for r in current_rows(engine, with_payload=True) if wanted is None or r.year in wanted]
    if not archive:
        print("ERROR: no matching current year in gv_history_archive", file=sys.stderr)
        return 1

    with engine.connect() as conn:
        before = stored_counts(conn)
    failed = []
    for row in archive:
        daily = daily_rows(verify_row(row), row.year)
        expected = len(daily)
        if args.check:
            have = before.get(row.year, 0)
            state = "ok" if have == expected else "DIFFERS"
            print(f"{row.year}: archive {row.rows:,} rows -> {expected:,} days; table {have:,}  {state}")
            failed += [row.year] if have != expected else []
            continue

        records = list(daily[["dataset", "metric", "region_id", "observation_date", "value",
                              "source_rows", "archive_year"]].itertuples(index=False, name=None))
        raw = engine.raw_connection()
        try:
            with raw.cursor() as cur:
                for i in range(0, len(records), BATCH):
                    execute_values(cur, UPSERT, records[i:i + BATCH], page_size=BATCH)
            raw.commit()
        except Exception:
            raw.rollback()
            raise
        finally:
            raw.close()
        with engine.connect() as conn:
            have = stored_counts(conn).get(row.year, 0)
        state = "ok" if have == expected else "MISMATCH"
        print(f"{row.year}: {row.rows:,} archive rows -> {expected:,} days written; read back {have:,}  {state}",
              flush=True)
        failed += [row.year] if have != expected else []

    if failed:
        print(f"ERROR: year(s) {failed} do not match the archive", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
