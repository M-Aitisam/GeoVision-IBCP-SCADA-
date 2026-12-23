"""Download every dataset for every farmland square, safely resumable.

    python -m landgrid.fetch                       # everything
    python -m landgrid.fetch --datasets chirps era5 --years 2024 2025

Work is split into pieces (dataset x district x year x group of steps). Each
finished piece is one file; a piece that already exists is skipped, so after
a shutdown just run the same command again. Pieces that end within
RECENT_DAYS of today are saved as `.partial` and fetched again next run,
because sources fill in recent dates late.
"""
from __future__ import annotations

import argparse
import logging
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta

import numpy as np
import pandas as pd

from . import config, store
from .datasets import DATASETS, Dataset, source, step_image, steps
from .earth import cells_from_ids, ee, to_frame

log = logging.getLogger("landgrid.fetch")

# Squares per request: keeps each reply small and every count checkable.
BATCH = 1000


def pieces(ds: Dataset, year: int):
    all_steps = steps(year)
    for i in range(0, 46, ds.chunk_steps):
        idx = list(range(i, min(i + ds.chunk_steps, 46)))
        yield f"{year}-s{idx[0]:02d}-{idx[-1]:02d}", [(j, *all_steps[j]) for j in idx]


def fetch_piece(ds: Dataset, code: int, ids: list[str], group) -> pd.DataFrame:
    e = ee()
    col = source(ds)
    frames = []
    for b in range(0, len(ids), BATCH):
        batch = ids[b:b + BATCH]
        cells = cells_from_ids(batch)
        region = cells.geometry(100).bounds(100)
        img = e.Image.cat([step_image(ds, col, s, t, j, region) for j, s, t in group])
        stats = img.reduceRegions(collection=cells, reducer=e.Reducer.mean(),
                                  scale=ds.scale, tileScale=8 if ds.scale < 100 else 2)
        frames.append(to_frame(stats, expected=len(batch)))
    wide = pd.concat(frames, ignore_index=True)
    if wide["cell_id"].nunique() != len(ids):
        raise RuntimeError(f"expected {len(ids)} squares, got {wide['cell_id'].nunique()}")
    rows = []
    for j, s, _t in group:
        part = pd.DataFrame({"cell_id": wide["cell_id"].astype(str), "step_start": pd.Timestamp(s)})
        for m in (*ds.metrics, f"{ds.name}_n"):
            col_name = f"{m}__{j}"
            part[m] = pd.to_numeric(wide[col_name], errors="coerce") if col_name in wide else np.nan
        rows.append(part)
    out = pd.concat(rows, ignore_index=True)
    out.insert(0, "district_code", code)
    return out


PARTIAL_FRESH_S = 3 * 24 * 3600


def run_piece(ds, code, ids, label, group, today):
    last_end = group[-1][2]
    partial = last_end > today - timedelta(days=config.RECENT_DAYS)
    final = store.piece_path(ds.name, code, label, partial=False)
    if final.exists():
        return "skip"
    # A recent piece refreshed in the last 3 days is current enough: refetching
    # it on every restart cost about an hour before any new work began.
    fresh = store.piece_path(ds.name, code, label, partial=True)
    if partial and fresh.exists() and time.time() - fresh.stat().st_mtime < PARTIAL_FRESH_S:
        return "skip"
    if group[0][1] > today:
        return "future"
    for attempt in range(5):
        try:
            df = fetch_piece(ds, code, ids, group)
            store.write_atomic(df, store.piece_path(ds.name, code, label, partial=partial))
            if not partial:
                store.piece_path(ds.name, code, label, partial=True).unlink(missing_ok=True)
            return "partial" if partial else "done"
        except Exception as exc:  # noqa: BLE001 - retried, then reported
            msg = str(exc)[:200]
            wait = 15 * (attempt + 1)
            log.warning("%s %s %s attempt %d failed: %s; retry in %ds",
                        ds.name, code, label, attempt + 1, msg, wait)
            time.sleep(wait)
    return "failed"


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument("--datasets", nargs="*", default=list(DATASETS))
    p.add_argument("--years", nargs="*", type=int, default=list(config.YEARS))
    p.add_argument("--districts", nargs="*", type=int, default=list(config.DISTRICTS))
    p.add_argument("--workers", type=int, default=config.WORKERS)
    args = p.parse_args(argv)

    ee()
    today = date.today()
    # Only districts whose grid is built, and that have farmland at all
    # (mountain and desert districts can have none).
    ids = {c: store.farmland_ids(c) for c in args.districts if store.grid_path(c).exists()}
    skipped = [c for c in args.districts if not ids.get(c)]
    if skipped:
        log.info("%d districts skipped (no grid yet or no farmland)", len(skipped))
    args.districts = [c for c in args.districts if ids.get(c)]
    jobs = []
    for name in args.datasets:
        ds = DATASETS[name]
        for year in args.years:
            if year < ds.first_year:
                continue
            for code in args.districts:
                for label, group in pieces(ds, year):
                    jobs.append((ds, code, label, group))
    # Most useful first: every dataset except Sentinel-2 for 2017 onward, then
    # their 2000-2016 history (more drought and flood events to learn from),
    # then Sentinel-2, the sharpest but least essential layer. Within each
    # group, the dataset order given on the command line.
    jobs.sort(key=lambda j: (j[0].name == "sentinel2", j[3][0][1].year < 2017))
    log.info("%d pieces to check", len(jobs))

    counts: dict[str, int] = {}
    failed = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        futs = {pool.submit(run_piece, ds, code, ids[code], label, group, today): (ds.name, code, label)
                for ds, code, label, group in jobs}
        for n, fut in enumerate(as_completed(futs), 1):
            status = fut.result()
            counts[status] = counts.get(status, 0) + 1
            if status == "failed":
                failed.append(futs[fut])
            if status in ("done", "partial", "failed"):
                log.info("[%d/%d] %s %s %s -> %s", n, len(jobs), *futs[fut], status)
    log.info("finished: %s", counts)
    if failed:
        log.error("failed pieces (run again to retry): %s", failed)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    logging.getLogger("googleapiclient").setLevel(logging.ERROR)
    main()
