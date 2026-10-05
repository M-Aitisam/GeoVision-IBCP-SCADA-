# packages/ml-pipeline/serving/import_observations.py
"""Restore recent satellite observations into gee_satellite_observations (Supabase).

    python -m serving.import_observations --dry-run          # count and estimate, write nothing
    python -m serving.import_observations                    # 2024-01-01 onward, rows with a value
    python -m serving.import_observations --since 2025-01-01
    python -m serving.import_observations --include-null     # also the no-value placeholder rows

Why: the dashboard's GeoVision pages (/geovision/*: coverage, freshness,
charts, region list) all read gee_satellite_observations. That table was
emptied to free space, so every panel reports NO DATA. Derived tables
(hazard scores, baselines, predictions) were kept.

What it does:
* streams the export (combined_exports_v5/gee_satellite_observations.csv.gz,
  read-only) in chunks, so memory stays at one chunk;
* keeps rows observed on or after --since (default 2024-01-01). By default
  only rows that carry a value: from 2024 that is about 190k of 541k rows.
  The rest are mostly cloud-masked Sentinel-2 placeholders that no chart can
  draw, and they would take ~250 MB of the 500 MB free tier;
* inserts in batches of 5,000 with ON CONFLICT (observation_timestamp,
  observation_key) DO NOTHING, the table's primary key, so it can be re-run
  safely and never overwrites a row the ingestion pipeline wrote;
* checks the database size before and after, and refuses to start if the
  estimated result would exceed --max-db-mb (default 450).

Empty CSV fields are imported as NULL (that is how the export wrote NULLs).
"""
from __future__ import annotations

import argparse
import ast
import json
import time
from functools import lru_cache
from pathlib import Path

import pandas as pd

from preprocess.config import REPO_ROOT

DEFAULT_INPUT = REPO_ROOT / "combined_exports_v5" / "gee_satellite_observations.csv.gz"
TABLE = "gee_satellite_observations"
PK = ("observation_timestamp", "observation_key")
# Measured on this table: ~305 characters of CSV per valued row; Postgres row
# plus six indexes comes to roughly 2.3x that. Used only for the size guard.
EST_BYTES_PER_ROW = 700


def table_columns(conn) -> list[str]:
    from sqlalchemy import text

    return list(conn.execute(text(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND table_name = :t ORDER BY ordinal_position"), {"t": TABLE}).scalars())


def db_size_mb(conn) -> float:
    from sqlalchemy import text

    return conn.execute(text("SELECT pg_database_size(current_database())")).scalar() / 1e6


JSON_COLUMNS = ("acquisition_metadata", "quality_flags")


@lru_cache(maxsize=200_000)
def to_json(text: str) -> str:
    """The export wrote the JSONB columns as Python dict literals
    ({'MGRS_TILE': '42RWU', 'has_value': True}), which Postgres rejects as JSON.
    Valid JSON passes through; a Python literal is parsed safely (no code is
    executed) and re-serialised as JSON."""
    try:
        json.loads(text)
        return text
    except ValueError:
        pass
    try:
        return json.dumps(ast.literal_eval(text), default=str)
    except (ValueError, SyntaxError) as exc:
        raise ValueError(f"cannot convert to JSON: {text[:120]!r}") from exc


def iter_rows(path: Path, since: str, include_null: bool, chunksize: int = 100_000):
    """Yield DataFrames of rows to import (all columns as strings, '' -> None)."""
    for chunk in pd.read_csv(path, dtype=str, keep_default_na=False, chunksize=chunksize):
        keep = chunk["observation_date"] >= since
        if not include_null:
            keep &= chunk["value"] != ""
        out = chunk[keep].copy()
        if len(out):
            for col in JSON_COLUMNS:
                if col in out:
                    out[col] = out[col].map(lambda v: to_json(v) if v else v)
            yield out.replace({"": None})


def count_rows(path: Path, since: str, include_null: bool) -> dict[str, int]:
    counts: dict[str, int] = {}
    for df in iter_rows(path, since, include_null):
        for k, v in df["dataset"].value_counts().items():
            counts[k] = counts.get(k, 0) + int(v)
    return counts


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--since", default="2024-01-01", help="Earliest observation_date to import (YYYY-MM-DD)")
    parser.add_argument("--include-null", action="store_true", help="Also import rows without a value")
    parser.add_argument("--batch-size", type=int, default=5_000)
    parser.add_argument("--max-db-mb", type=float, default=450.0, help="Refuse to start above this estimate")
    parser.add_argument("--dry-run", action="store_true", help="Count and estimate only")
    args = parser.parse_args(argv)
    if not args.input.exists():
        raise SystemExit(f"{args.input} not found")

    print(f"scanning {args.input.name} (since {args.since}, "
          f"{'all rows' if args.include_null else 'rows with a value'}) ...", flush=True)
    counts = count_rows(args.input, args.since, args.include_null)
    total = sum(counts.values())
    est_mb = total * EST_BYTES_PER_ROW / 1e6
    print(f"  {total:,} rows to import: " + ", ".join(f"{k} {v:,}" for k, v in sorted(counts.items())))
    print(f"  estimated size in Postgres: ~{est_mb:.0f} MB (rows + indexes)")

    from psycopg2.extras import execute_values
    from sqlalchemy import create_engine, text

    from db_utils import load_settings, sync_engine_url

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    with engine.connect() as conn:
        cols = table_columns(conn)
        before_mb = db_size_mb(conn)
        existing = conn.execute(text(f"SELECT count(*) FROM {TABLE}")).scalar()
    print(f"database now {before_mb:.0f} MB; {TABLE} has {existing:,} rows")
    if before_mb + est_mb > args.max_db_mb:
        raise SystemExit(f"refusing: {before_mb:.0f} + ~{est_mb:.0f} MB exceeds --max-db-mb {args.max_db_mb:.0f}. "
                         "Use a later --since, or raise the limit deliberately.")
    if args.dry_run:
        print("dry run: nothing written")
        return

    sql = (f"INSERT INTO {TABLE} ({', '.join(cols)}) VALUES %s "
           f"ON CONFLICT ({', '.join(PK)}) DO NOTHING")
    started = time.perf_counter()
    sent = inserted = 0
    next_report = 50_000
    raw = engine.raw_connection()
    try:
        cur = raw.cursor()
        for df in iter_rows(args.input, args.since, args.include_null):
            records = list(df[cols].itertuples(index=False, name=None))
            for i in range(0, len(records), args.batch_size):
                batch = records[i:i + args.batch_size]
                execute_values(cur, sql, batch, page_size=len(batch))
                inserted += cur.rowcount if cur.rowcount and cur.rowcount > 0 else 0
                raw.commit()
                sent += len(batch)
                if sent >= next_report or sent == total:
                    rate = sent / max(time.perf_counter() - started, 1e-9)
                    print(f"  {sent:,} / {total:,} rows sent, {inserted:,} new ({rate:,.0f} rows/s)", flush=True)
                    next_report += 50_000
    finally:
        raw.close()

    with engine.connect() as conn:
        after_mb = db_size_mb(conn)
        rows = conn.execute(text(
            f"SELECT dataset, count(*), min(observation_date), max(observation_date) FROM {TABLE} "
            "GROUP BY dataset ORDER BY dataset")).all()
    print(f"\ndone in {time.perf_counter() - started:.0f}s: {inserted:,} new rows "
          f"({sent - inserted:,} already present); database {before_mb:.0f} -> {after_mb:.0f} MB")
    for ds, n, lo, hi in rows:
        print(f"  {ds:<10} {n:>9,} rows  {lo} .. {hi}")


if __name__ == "__main__":
    main()
