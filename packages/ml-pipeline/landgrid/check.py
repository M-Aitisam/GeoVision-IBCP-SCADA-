"""Completeness report for the downloaded land-level data.

    python -m landgrid.check

For every dataset x district: pieces finished / still recent (partial) /
missing, the share of square-steps that have a value for each measurement,
and the latest step with any value. Written to DATA_DIR/coverage_report.csv.
"""
from __future__ import annotations

from datetime import date

import pandas as pd

from . import config, store
from .datasets import DATASETS
from .fetch import pieces


def main():
    today = date.today()
    rows = []
    for name, ds in DATASETS.items():
        for code, dname in config.DISTRICTS.items():
            if not store.grid_path(code).exists() or not store.farmland_ids(code):
                continue
            expected = done = partial = 0
            frames = []
            for year in config.YEARS:
                if year < ds.first_year:
                    continue
                for label, group in pieces(ds, year):
                    if group[0][1] > today:
                        continue
                    expected += 1
                    final = store.piece_path(name, code, label, partial=False)
                    part = store.piece_path(name, code, label, partial=True)
                    if final.exists():
                        done += 1
                        frames.append(pd.read_parquet(final))
                    elif part.exists():
                        partial += 1
                        frames.append(pd.read_parquet(part))
            row = {"dataset": name, "district": dname, "pieces_expected": expected,
                   "finished": done, "recent_partial": partial,
                   "missing": expected - done - partial}
            if frames:
                df = pd.concat(frames, ignore_index=True)
                for m in ds.metrics:
                    row[f"{m}_filled_%"] = round(100 * df[m].notna().mean(), 1)
                has = df.dropna(subset=list(ds.metrics), how="all")
                row["latest_step_with_data"] = has["step_start"].max().date() if len(has) else None
                row["squares"] = df["cell_id"].nunique()
            rows.append(row)
    rep = pd.DataFrame(rows)
    out = config.DATA_DIR / "coverage_report.csv"
    rep.to_csv(out, index=False)
    core = ["dataset", "district", "pieces_expected", "finished", "recent_partial",
            "missing", "squares", "latest_step_with_data"]
    print(rep[[c for c in core if c in rep]].to_string(index=False))
    fill = rep[["dataset", "district", *[c for c in rep.columns if c.endswith("_filled_%")]]]
    print("\nShare of square-steps with a value (%):")
    print(fill.melt(["dataset", "district"]).dropna().pivot_table(
        index=["dataset", "variable"], columns="district", values="value").to_string())
    print(f"\nSaved {out}")


if __name__ == "__main__":
    main()
