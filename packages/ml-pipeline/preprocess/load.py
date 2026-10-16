# packages/ml-pipeline/preprocess/load.py
"""Stage 1-2: read the observation export and keep only usable, mapped rows.

The export is ~1.7M rows and ~150 MB gzipped, most of it columns this stage
never needs (JSON metadata, provenance). It is read in chunks with `usecols`
and filtered per chunk, so peak memory is one chunk plus the kept rows.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Iterable, Optional

import pandas as pd

from preprocess.config import SOURCE_TO_COLUMN

USECOLS = [
    "region_id",
    "province",
    "district",
    "observation_date",
    "dataset",
    "metric",
    "value",
    "quality_status",
]

# Rows the ingestion quality stage marked unusable are dropped. Unscored rows
# (quality_status null) are kept: most of the table predates quality scoring.
REJECTED_QUALITY = {"UNUSABLE"}


@dataclass
class LoadReport:
    rows_read: int = 0
    dropped_unmapped: int = 0
    dropped_null_value: int = 0
    dropped_unusable: int = 0
    kept: int = 0
    kept_per_column: Counter = field(default_factory=Counter)

    def render(self) -> str:
        lines = [
            f"  rows read            {self.rows_read:>10,}",
            f"  unmapped metric (QA, reflectance) {self.dropped_unmapped:>10,}",
            f"  null value           {self.dropped_null_value:>10,}",
            f"  quality UNUSABLE     {self.dropped_unusable:>10,}",
            f"  kept                 {self.kept:>10,}",
        ]
        for column, count in sorted(self.kept_per_column.items()):
            lines.append(f"    {column:<16} {count:>10,}")
        return "\n".join(lines)


def filter_observations(
    raw: pd.DataFrame,
    report: Optional[LoadReport] = None,
    regions: Optional[Iterable[str]] = None,
) -> pd.DataFrame:
    """Map (dataset, metric) to a wide column name and drop unusable rows.

    Returns columns: region_id, province, district, observation_date (datetime),
    column (the wide metric name), value.
    """
    report = report if report is not None else LoadReport()
    report.rows_read += len(raw)

    df = raw
    if regions is not None:
        df = df[df["region_id"].isin(set(regions))]

    keys = pd.Series(list(zip(df["dataset"], df["metric"])), index=df.index)
    column = keys.map(SOURCE_TO_COLUMN)
    mapped = column.notna()
    report.dropped_unmapped += int((~mapped).sum())
    df = df[mapped].assign(column=column[mapped])

    has_value = df["value"].notna()
    report.dropped_null_value += int((~has_value).sum())
    df = df[has_value]

    usable = ~df["quality_status"].isin(REJECTED_QUALITY)
    report.dropped_unusable += int((~usable).sum())
    df = df[usable]

    out = pd.DataFrame(
        {
            "region_id": df["region_id"].astype(str),
            "province": df["province"],
            "district": df["district"],
            "observation_date": pd.to_datetime(df["observation_date"], format="%Y-%m-%d"),
            "column": df["column"],
            "value": df["value"].astype("float64"),
        }
    )
    report.kept += len(out)
    report.kept_per_column.update(out["column"].value_counts().to_dict())
    return out


def load_observations(
    path: Path,
    *,
    region_limit: Optional[int] = None,
    chunksize: int = 250_000,
    log: Callable[[str], None] = print,
) -> tuple[pd.DataFrame, LoadReport]:
    """Read the export in chunks and return the filtered long table."""
    if not Path(path).exists():
        raise FileNotFoundError(
            f"{path} not found. Export it first (export_supabase.py + "
            "combine_exports.py at the repo root) or pass --input."
        )

    regions: Optional[list[str]] = None
    if region_limit:
        # One cheap pass over a single column to pick a stable region subset.
        ids = pd.read_csv(path, usecols=["region_id"], dtype={"region_id": str})["region_id"]
        regions = sorted(ids.unique())[:region_limit]
        log(f"  limiting to {len(regions)} region(s): {', '.join(regions)}")

    report = LoadReport()
    frames = []
    reader = pd.read_csv(
        path,
        usecols=USECOLS,
        dtype={
            "region_id": str,
            "province": str,
            "district": str,
            "observation_date": str,
            "dataset": str,
            "metric": str,
            "value": "float64",
            "quality_status": str,
        },
        chunksize=chunksize,
    )
    for i, chunk in enumerate(reader, start=1):
        frames.append(filter_observations(chunk, report, regions))
        log(f"  chunk {i}: {report.rows_read:,} read, {report.kept:,} kept")

    observations = pd.concat(frames, ignore_index=True)
    for name in ("province", "district", "column"):
        observations[name] = observations[name].astype("category")

    missing = sorted(set(SOURCE_TO_COLUMN.values()) - set(report.kept_per_column))
    if missing:
        log(f"  WARNING: no usable rows for {missing}; those columns will be empty")
    return observations, report
