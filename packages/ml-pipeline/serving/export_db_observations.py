"""Export stored observations to the long-format CSV the preprocessing reads.

    python -m serving.export_db_observations [--output PATH]

The preprocessing pipeline (preprocess/load.py) reads the export format
`gee_satellite_observations.csv.gz`. When that export is not on hand, this
writes the same columns straight from the database, so training uses the
observations actually stored — nothing synthesised. Only the columns the loader
reads are written.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import pandas as pd
from sqlalchemy import create_engine, text

from db_utils import load_settings, sync_engine_url

PACKAGE_DIR = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = PACKAGE_DIR.parents[1] / "exports" / "db_observations.csv.gz"
COLUMNS = ["region_id", "province", "district", "observation_date", "dataset", "metric", "value", "quality_status"]


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args(argv)

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    query = text(
        f"select {', '.join(COLUMNS)} from gee_satellite_observations "
        "where value is not null order by region_id, observation_date"
    )
    with engine.connect() as conn:
        frame = pd.read_sql(query, conn)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    frame.to_csv(args.output, index=False, compression="gzip")
    span = f"{frame['observation_date'].min()} .. {frame['observation_date'].max()}" if len(frame) else "empty"
    print(
        f"wrote {len(frame):,} rows, {frame['region_id'].nunique()} districts, {span} -> {args.output.name}",
        file=sys.stdout,
    )


if __name__ == "__main__":
    main()
