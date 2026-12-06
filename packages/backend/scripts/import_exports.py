"""Bulk-import a local table export (export_supabase.py output) into the database.

    python scripts/import_exports.py                         # all data tables, from combined_exports_v5
    python scripts/import_exports.py --dry-run               # read and convert only, write nothing
    python scripts/import_exports.py --table gee_satellite_observations
    python scripts/import_exports.py --source ../../exports
    python scripts/import_exports.py --table gee_satellite_observations --since 2025-01-01

Restores the satellite observations and the tables derived from them after a
schema reset, without re-downloading anything from Earth Engine.

Safe to re-run: every row goes through a staging table and
`INSERT ... ON CONFLICT DO NOTHING` on the table's primary/unique key, so rows
already present are skipped, never duplicated, and a partial import can simply
be run again.

What it deliberately does NOT import: users, sessions, OAuth state, audit logs,
field reports, alerts and notifications. Those are operational records of the
live system, not data, and replaying an old snapshot of them would resurrect
deleted accounts or re-send old alerts. Analytics regenerates alerts.

Format notes for export_supabase.py's CSVs:
  * a NULL and an empty string were both written as an empty cell, so an
    empty cell becomes NULL, except in a NOT NULL text column (empty string);
  * json/jsonb values were written with Python's str(), e.g. {'a': None}, so
    they are parsed with ast.literal_eval and re-serialised as real JSON.
"""
from __future__ import annotations

import argparse
import ast
import asyncio
import csv
import gzip
import io
import json
import sys
import time
from pathlib import Path

import asyncpg

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import settings  # noqa: E402

csv.field_size_limit(2**31 - 1)

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_SOURCE = REPO_ROOT / "combined_exports_v5"

# Order is for readability of the log only; there are no foreign keys between them.
DATA_TABLES = [
    "gv_dataset_registry",
    "gee_region_geometry",
    "gv_region_geometry_stats",
    "gee_ingestion_checkpoints",
    "gee_satellite_observations",
    "gv_metric_baselines",
    "gv_derived_features",
    "gv_hazard_scores",
    "gv_hazard_hotspots",
    "drought_scores",
    "gv_model_versions",
    "gv_predictions",
]

BATCH_ROWS = 25_000
NULL = "\\N"
TEXT_TYPES = {"text", "varchar", "bpchar"}


def _to_json(raw: str) -> str:
    """str(dict) -> JSON text. Real JSON is passed through unchanged."""
    try:
        return json.dumps(ast.literal_eval(raw))
    except (ValueError, SyntaxError):
        json.loads(raw)  # raises if it is neither
        return raw


class Column:
    def __init__(self, name: str, udt: str, data_type: str, nullable: bool):
        self.name, self.udt, self.nullable = name, udt, nullable
        self.is_json = udt in ("json", "jsonb")
        self.is_text = udt in TEXT_TYPES
        if data_type == "ARRAY":
            raise SystemExit(f"column {name}: array columns are not supported by this importer")

    def convert(self, raw: str) -> str:
        if raw == "":
            return "" if (self.is_text and not self.nullable) else NULL
        return _to_json(raw) if self.is_json else raw


async def _columns(conn: asyncpg.Connection, table: str) -> dict[str, Column]:
    rows = await conn.fetch(
        """select column_name, udt_name, data_type, is_nullable
           from information_schema.columns
           where table_schema = 'public' and table_name = $1""",
        table,
    )
    return {r["column_name"]: Column(r["column_name"], r["udt_name"], r["data_type"], r["is_nullable"] == "YES") for r in rows}


# The date column a table can be filtered on with --since/--until.
DATE_COLUMNS = ("observation_date", "reference_date", "score_date", "forecast_date")


def _batches(
    path: Path, columns: list[Column], since: str | None = None, until: str | None = None,
    datasets: list[str] | None = None,
):
    """Yield (csv_bytes, row_count) chunks, already converted. Rows outside
    [since, until] (ISO dates, inclusive) are skipped when the table has a
    date column."""
    names = [c.name for c in columns]
    date_at = next((names.index(c) for c in DATE_COLUMNS if c in names), None)
    if date_at is None:
        since = until = None
    dataset_at = names.index("dataset") if datasets and "dataset" in names else None
    with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
        reader = csv.reader(f)
        next(reader)  # header, already read by the caller
        buf, writer, n = io.StringIO(), None, 0
        writer = csv.writer(buf, lineterminator="\n")
        for row in reader:
            day = row[date_at][:10] if date_at is not None else ""
            if (since and day < since) or (until and day > until):
                continue
            if dataset_at is not None and row[dataset_at] not in datasets:
                continue
            writer.writerow([col.convert(v) for col, v in zip(columns, row)])
            n += 1
            if n == BATCH_ROWS:
                yield buf.getvalue().encode("utf-8"), n
                buf = io.StringIO()
                writer = csv.writer(buf, lineterminator="\n")
                n = 0
        if n:
            yield buf.getvalue().encode("utf-8"), n


async def import_table(
    conn: asyncpg.Connection | None, source: Path, table: str, dry_run: bool,
    since: str | None = None, until: str | None = None, datasets: list[str] | None = None,
) -> tuple[int, int]:
    path = source / f"{table}.csv.gz"
    if not path.exists():
        print(f"  {table}: no export file, skipped")
        return 0, 0
    with gzip.open(path, "rt", encoding="utf-8", newline="") as f:
        header = next(csv.reader(f), [])
    if not header:
        print(f"  {table}: empty file, skipped")
        return 0, 0

    if conn is None:
        # Dry run without a database: treat every column as nullable text,
        # except that values which look like a Python dict are checked as JSON.
        columns = [Column(h, "text", "text", True) for h in header]
    else:
        db_cols = await _columns(conn, table)
        if not db_cols:
            print(f"  {table}: table does not exist in the database, skipped")
            return 0, 0
        missing = [h for h in header if h not in db_cols]
        if missing:
            raise SystemExit(f"{table}: columns in the file but not in the database: {missing}")
        columns = [db_cols[h] for h in header]

    quoted = ", ".join(f'"{h}"' for h in header)
    read = inserted = 0
    started = time.monotonic()
    for payload, n in _batches(path, columns, since, until, datasets):
        read += n
        if not dry_run:
            async with conn.transaction():
                # LOCAL: also correct behind a transaction pooler, where a
                # session-level SET would not stick to this transaction.
                await conn.execute("set local statement_timeout = '15min'")
                await conn.execute(
                    f'create temp table _stage (like "{table}" including defaults) on commit drop'
                )
                await conn.copy_to_table(
                    "_stage", source=io.BytesIO(payload), columns=header, format="csv", null=NULL
                )
                status = await conn.execute(
                    f'insert into "{table}" ({quoted}) overriding system value '
                    f"select {quoted} from _stage on conflict do nothing"
                )
                inserted += int(status.split()[-1])
        rate = read / max(time.monotonic() - started, 1e-6)
        print(f"\r  {table}: {read:,} rows read, {inserted:,} inserted ({rate:,.0f} rows/s)", end="", flush=True)
    print()

    if not dry_run and read:
        # Explicit ids were inserted, so move each sequence past them; otherwise
        # the next row the application writes would collide with an imported id.
        for col in [c for c in columns if c.udt in ("int4", "int8")]:
            seq = await conn.fetchval("select pg_get_serial_sequence($1, $2)", f"public.{table}", col.name)
            if seq:
                await conn.execute(
                    f'select setval($1, greatest(coalesce((select max("{col.name}") from "{table}"), 0), 1))',
                    seq,
                )
        # The pooler's default statement timeout is shorter than ANALYZE of a
        # large table; give it its own limit for this one statement.
        async with conn.transaction():
            await conn.execute("set local statement_timeout = '15min'")
            await conn.execute(f'analyze "{table}"')
    return read, inserted


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE, help="folder of <table>.csv.gz files")
    parser.add_argument("--table", action="append", choices=DATA_TABLES, help="limit to one table (repeatable)")
    parser.add_argument("--dry-run", action="store_true", help="read and convert every row, write nothing")
    parser.add_argument("--since", help="only rows dated on/after this day (YYYY-MM-DD)")
    parser.add_argument("--until", help="only rows dated on/before this day (YYYY-MM-DD)")
    parser.add_argument(
        "--transaction-pooler", action="store_true",
        help="connect through the transaction pooler (port 6543) instead of the session pooler",
    )
    parser.add_argument("--dataset", action="append", help="only rows of this dataset, e.g. chirps (repeatable)")
    args = parser.parse_args()

    source = args.source.resolve()
    if not source.is_dir():
        raise SystemExit(f"no such folder: {source}")
    tables = args.table or DATA_TABLES
    print(f"Source: {source}")
    print(f"Mode:   {'DRY RUN (nothing written)' if args.dry_run else 'import'}")

    dsn = settings.DATABASE_URL.replace("postgresql+asyncpg://", "postgresql://", 1)
    if args.transaction_pooler:
        # Supabase's transaction pooler: its own client limit, so an import
        # can run while the app holds the session pooler's 14 slots.
        dsn = dsn.replace(":5432/", ":6543/")
    conn = await asyncpg.connect(dsn, statement_cache_size=0)
    try:
        totals = {}
        for table in tables:
            totals[table] = await import_table(conn, source, table, args.dry_run, args.since, args.until, args.dataset)
    finally:
        await conn.close()

    print("\nSummary")
    for table, (read, inserted) in totals.items():
        print(f"  {table:28} read {read:>10,}   inserted {inserted:>10,}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
