# packages/ml-pipeline/history/archive.py
"""The 2016-onward observation history, stored in the project's Supabase database.

The live gee_satellite_observations table keeps 2024 onward (free-tier size).
Training needs the earlier years too, and until now they existed only as a
CSV export on one laptop. This module keeps them in gv_history_archive
(migration 0020): one row per calendar year with that year's model-ready
observations as zstd Parquet, a SHA-256 of the file, and per-dataset coverage.

    python -m history.archive upload --input <gee_satellite_observations.csv.gz> --years 2016-2023
    python -m history.archive verify          # checksums + row counts of every current year
    python -m history.archive coverage        # what each year holds, per dataset

Rows kept are exactly the ones preprocess/load.py keeps from the export
(mapped metric, non-null value, quality not UNUSABLE), with exact duplicates
dropped, so a model trained from the archive sees the same inputs as one
trained from the CSV. Uploading is idempotent: a year whose content is
unchanged is skipped; a changed year is inserted and the old copy is marked
superseded (never deleted), in one transaction, then read back and checked.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import sys
from pathlib import Path
from typing import Iterable, Optional

import pandas as pd

COLUMNS = ["region_id", "province", "district", "observation_date", "column", "value"]
SCHEMA_VERSION = 1
FORMAT = "parquet-zstd"
#: Postgres bytea and one transaction comfortably hold this; a year is ~1-5 MB.
MAX_BYTES = 200 * 1024 * 1024


class ArchiveError(RuntimeError):
    pass


# ------------------------------------------------------------ pure helpers
def normalise(frame: pd.DataFrame) -> pd.DataFrame:
    """The archive's canonical form: fixed columns, types, order, no exact duplicates."""
    out = pd.DataFrame({
        "region_id": frame["region_id"].astype(str),
        "province": frame["province"].astype(str),
        "district": frame["district"].astype(str),
        "observation_date": pd.to_datetime(frame["observation_date"]).dt.normalize(),
        "column": frame["column"].astype(str),
        "value": frame["value"].astype("float64"),
    })
    out = out.drop_duplicates()
    return out.sort_values(["observation_date", "region_id", "column", "value"], kind="stable").reset_index(drop=True)


def to_parquet(frame: pd.DataFrame) -> bytes:
    buf = io.BytesIO()
    frame.to_parquet(buf, engine="pyarrow", compression="zstd", index=False)
    return buf.getvalue()


def from_parquet(payload: bytes) -> pd.DataFrame:
    frame = pd.read_parquet(io.BytesIO(payload), engine="pyarrow")
    missing = set(COLUMNS) - set(frame.columns)
    if missing:
        raise ArchiveError(f"archive file lacks columns {sorted(missing)}")
    return frame[COLUMNS]


def sha256(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def coverage(frame: pd.DataFrame) -> dict:
    """Per input column: rows, districts, distinct days, first and last date."""
    out = {}
    for column, g in frame.groupby("column", observed=True):
        out[str(column)] = {
            "rows": int(len(g)),
            "regions": int(g["region_id"].nunique()),
            "days": int(g["observation_date"].nunique()),
            "first": g["observation_date"].min().date().isoformat(),
            "last": g["observation_date"].max().date().isoformat(),
        }
    return out


def year_records(frame: pd.DataFrame, years: Iterable[int], source: str) -> list[dict]:
    """One archive record per requested year present in `frame`."""
    frame = normalise(frame)
    records = []
    for year in sorted(set(years)):
        part = frame[frame["observation_date"].dt.year == year].reset_index(drop=True)
        if part.empty:
            continue
        payload = to_parquet(part)
        if len(payload) > MAX_BYTES:
            raise ArchiveError(f"{year}: {len(payload):,} bytes exceeds {MAX_BYTES:,}")
        records.append({
            "year": int(year),
            "format": FORMAT,
            "schema_version": SCHEMA_VERSION,
            "source": source,
            "rows": int(len(part)),
            "regions": int(part["region_id"].nunique()),
            "date_min": part["observation_date"].min().date(),
            "date_max": part["observation_date"].max().date(),
            "coverage": coverage(part),
            "content_sha256": sha256(payload),
            "bytes": len(payload),
            "payload": payload,
        })
    return records


def parse_years(text: str) -> list[int]:
    years: list[int] = []
    for part in text.split(","):
        part = part.strip()
        if "-" in part:
            lo, hi = (int(x) for x in part.split("-", 1))
            years.extend(range(lo, hi + 1))
        elif part:
            years.append(int(part))
    return sorted(set(years))


# ------------------------------------------------------------ database
def _engine(url: Optional[str] = None):
    from sqlalchemy import create_engine

    from db_utils import load_settings, sync_engine_url

    return create_engine(sync_engine_url(url or load_settings()["DATABASE_URL"]), pool_pre_ping=True)


def store(engine, record: dict) -> str:
    """Insert a year unless an identical current copy exists. Returns what happened."""
    from sqlalchemy import text

    with engine.begin() as conn:
        current = conn.execute(
            text("SELECT id, content_sha256 FROM gv_history_archive "
                 "WHERE year = :y AND superseded_at IS NULL FOR UPDATE"),
            {"y": record["year"]},
        ).first()
        if current is not None and current.content_sha256 == record["content_sha256"]:
            return "unchanged"
        if current is not None:
            conn.execute(text("UPDATE gv_history_archive SET superseded_at = now() WHERE id = :id"),
                         {"id": current.id})
        conn.execute(
            text("INSERT INTO gv_history_archive (year, format, schema_version, source, rows, regions, "
                 "date_min, date_max, coverage, content_sha256, bytes, payload) VALUES (:year, :format, "
                 ":schema_version, :source, :rows, :regions, :date_min, :date_max, CAST(:coverage AS jsonb), "
                 ":content_sha256, :bytes, :payload)"),
            {**record, "coverage": json.dumps(record["coverage"])},
        )
    return "replaced" if current is not None else "inserted"


def current_rows(engine, *, with_payload: bool, before_year: Optional[int] = None) -> list:
    from sqlalchemy import text

    cols = "year, rows, regions, date_min, date_max, coverage, content_sha256, bytes, source, created_at"
    if with_payload:
        cols += ", payload"
    sql = f"SELECT {cols} FROM gv_history_archive WHERE superseded_at IS NULL"
    params = {}
    if before_year is not None:
        sql += " AND year < :b"
        params["b"] = before_year
    with engine.connect() as conn:
        return list(conn.execute(text(sql + " ORDER BY year"), params))


def verify_row(row) -> pd.DataFrame:
    """Decode one stored year and check its checksum and row count."""
    payload = bytes(row.payload)
    if sha256(payload) != row.content_sha256:
        raise ArchiveError(f"{row.year}: checksum mismatch; the stored file is corrupt")
    frame = from_parquet(payload)
    if len(frame) != row.rows:
        raise ArchiveError(f"{row.year}: {len(frame)} rows decoded, {row.rows} recorded")
    return frame


def load_history(engine, before: str) -> pd.DataFrame:
    """Every archived observation before `before` (YYYY-MM-DD), checksums verified.

    Same columns as preprocess.load.load_observations returns.
    """
    cutoff = pd.Timestamp(before)
    rows = current_rows(engine, with_payload=True, before_year=cutoff.year + 1)
    if not rows:
        raise ArchiveError(
            "gv_history_archive holds no history. Upload it once with: python -m history.archive "
            "upload --input <gee_satellite_observations.csv.gz> --years 2016-2023")
    frames = [verify_row(r) for r in rows]
    years = [r.year for r in rows]
    gaps = sorted(set(range(min(years), cutoff.year)) - set(years))
    if gaps:
        raise ArchiveError(f"gv_history_archive is missing year(s) {gaps}; training would silently lack them")
    history = pd.concat(frames, ignore_index=True)
    history["observation_date"] = pd.to_datetime(history["observation_date"])
    history = history[history["observation_date"] < cutoff].reset_index(drop=True)
    for name in ("province", "district", "column"):
        history[name] = history[name].astype("category")
    return history


# ------------------------------------------------------------ CLI
def _upload(args) -> int:
    from preprocess.load import load_observations

    print(f"reading {args.input} ...", flush=True)
    obs, report = load_observations(args.input, log=lambda _m: None)
    print(report.render())
    records = year_records(obs, parse_years(args.years), source=f"csv:{Path(args.input).name}")
    if not records:
        print("no rows for the requested years")
        return 1
    engine = _engine()
    for rec in records:
        outcome = "dry-run" if args.dry_run else store(engine, rec)
        print(f"{rec['year']}: {rec['rows']:>9,} rows {rec['regions']:>3} districts "
              f"{rec['bytes'] / 1e6:6.2f} MB sha {rec['content_sha256'][:12]} -> {outcome}", flush=True)
    if args.dry_run:
        return 0
    stored = {r.year: r for r in current_rows(engine, with_payload=True)}
    for rec in records:
        row = stored.get(rec["year"])
        if row is None or row.content_sha256 != rec["content_sha256"]:
            raise ArchiveError(f"{rec['year']}: not found after upload")
        verify_row(row)
    print(f"verified {len(records)} year(s) read back from the database")
    return 0


def _verify(_args) -> int:
    rows = current_rows(_engine(), with_payload=True)
    for row in rows:
        verify_row(row)
        print(f"{row.year}: ok {row.rows:,} rows sha {row.content_sha256[:12]}")
    print(f"{len(rows)} year(s) verified")
    return 0 if rows else 1


def _coverage(_args) -> int:
    rows = current_rows(_engine(), with_payload=False)
    for row in rows:
        print(f"{row.year} [{row.date_min} .. {row.date_max}] {row.rows:,} rows, {row.regions} districts "
              f"({row.bytes / 1e6:.2f} MB, {row.source}, {row.created_at:%Y-%m-%d})")
        for column, c in sorted(row.coverage.items()):
            print(f"    {column:<16} {c['rows']:>9,} rows {c['regions']:>3} districts {c['days']:>4} days "
                  f"{c['first']} .. {c['last']}")
    return 0 if rows else 1


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = parser.add_subparsers(dest="command", required=True)
    up = sub.add_parser("upload", help="archive years from the CSV export")
    up.add_argument("--input", type=Path, required=True)
    up.add_argument("--years", default="2016-2023")
    up.add_argument("--dry-run", action="store_true")
    sub.add_parser("verify", help="check every current year's checksum and row count")
    sub.add_parser("coverage", help="print what each archived year holds")
    args = parser.parse_args(argv)
    try:
        return {"upload": _upload, "verify": _verify, "coverage": _coverage}[args.command](args)
    except ArchiveError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
