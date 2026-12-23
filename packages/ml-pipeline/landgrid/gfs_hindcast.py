"""GFS rain forecasts as they were issued, for every 8-day flood step.

The flood model's "next days" rain (rain_next_*) was trained on observed IMERG
rain: a perfect forecast. Live, only the GFS forecast exists, so the model must
be trained and tested on real forecasts to give honest scores.

For an issue time T (a step's start) the window is T-1 .. T+7 (9 days: the day
IMERG has not delivered yet, plus the 8 days the label covers). The GFS run of
00 UTC on T-1 covers exactly that window with forecast hours 6..216 and is
published hours before T, so a live job would have had it. If that run is
missing, the 00 UTC run of T-2 is used (hours 30..240).

GFS on Earth Engine (NOAA/GFS0P25) stores rain as 6-hour amounts at every
hour that is a multiple of 6, so summing those gives the forecast total.

Output: <DATA>/gfs/gfs_<year>.npz, on the same 0.1 deg grid as rain_daily:
  steps            str (n,) step start dates YYYY-MM-DD
  next_total_mm    float32 (n, rows, cols)  forecast rain T-1 .. T+7
  next_max1d_mm    float32 (n, rows, cols)  wettest forecast day in that window
  run              str (n,) the GFS run used (date of its 00 UTC start)

    python -m landgrid.gfs_hindcast [--years 2017 ...] [--force]
"""
from __future__ import annotations

import argparse
import datetime as dt
import logging
import time
from pathlib import Path

import numpy as np

from . import config, rain_daily
from .earth import ee

DAYS = 9                 # T-1 .. T+7
FIRST_YEAR = 2017        # radar label years
STEP_DAYS = 8

log = logging.getLogger("gfs_hindcast")


def out_dir() -> Path:
    d = Path(config.DATA_DIR) / "gfs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def steps_of(year: int) -> list[dt.date]:
    start = dt.date(year, 1, 1)
    last = min(dt.date(year, 12, 31), dt.date.today())
    out, d = [], start
    while d <= last and d.year == year:
        out.append(d)
        d += dt.timedelta(days=STEP_DAYS)
    return out


def _grid() -> dict:
    return {"dimensions": {"width": rain_daily.W, "height": rain_daily.H},
            "affineTransform": {"scaleX": rain_daily.RES, "shearX": 0,
                                "translateX": rain_daily.X0, "shearY": 0,
                                "scaleY": -rain_daily.RES, "translateY": rain_daily.Y1},
            "crsCode": "EPSG:4326"}


def _run_collection(run_day: dt.date):
    e = ee()
    ms = e.Date(f"{run_day.isoformat()}T00:00:00").millis()
    return (e.ImageCollection("NOAA/GFS0P25")
            .filter(e.Filter.eq("creation_time", ms))
            .select("total_precipitation_surface"))


def _daily_image(run_day: dt.date, first_hour: int):
    """9 bands: forecast rain per day, days starting at first_hour."""
    e = ee()
    col = _run_collection(run_day)
    bands = []
    for d in range(DAYS):
        hrs = [first_hour + 24 * d + 6 * k for k in range(4)]   # 4 six-hour buckets
        c = col.filter(e.Filter.inList("forecast_hours", hrs))
        bands.append(c.sum().rename(f"d{d}"))
    return e.Image.cat(bands), col.filter(
        e.Filter.inList("forecast_hours", [first_hour + 6 * k for k in range(4 * DAYS)])).size()


def fetch_step(t: dt.date) -> tuple[np.ndarray, np.ndarray, str] | None:
    e = ee()
    for back in (1, 2):                       # run of T-1, else T-2
        run_day = t - dt.timedelta(days=back)
        first_hour = 6 + 24 * (back - 1)      # first bucket ending inside day T-1
        img, n = _daily_image(run_day, first_hour)
        if n.getInfo() < 4 * DAYS:
            continue
        req = {"expression": img, "fileFormat": "NUMPY_NDARRAY", "grid": _grid()}
        for attempt in range(5):
            try:
                a = e.data.computePixels(req)
                break
            except Exception as exc:  # quota / transient
                if attempt == 4:
                    raise
                log.warning("%s retry %d: %s", t, attempt + 1, str(exc)[:120])
                time.sleep(20 * (attempt + 1))
        arr = np.stack([np.ma.filled(np.ma.asarray(a[f"d{d}"]).astype(np.float32), np.nan)
                        for d in range(DAYS)])
        arr[(arr < 0) | (arr > 2000)] = np.nan
        return arr.sum(axis=0), arr.max(axis=0), run_day.isoformat()
    log.warning("%s: no complete GFS run on T-1 or T-2", t)
    return None


def fetch_year(year: int, force: bool = False) -> Path | None:
    path = out_dir() / f"gfs_{year}.npz"
    if path.exists() and not force and year < dt.date.today().year:
        return path
    steps, tot, mx, runs = [], [], [], []
    for t in steps_of(year):
        r = fetch_step(t)
        if r is None:
            continue
        steps.append(t.isoformat())
        tot.append(r[0])
        mx.append(r[1])
        runs.append(r[2])
    if not steps:
        return None
    tmp = path.with_suffix(".tmp.npz")
    np.savez_compressed(tmp, steps=np.array(steps), next_total_mm=np.stack(tot),
                        next_max1d_mm=np.stack(mx), run=np.array(runs))
    tmp.replace(path)
    log.info("gfs %d: %d of %d steps", year, len(steps), len(steps_of(year)))
    return path


def load() -> dict:
    """step date (YYYY-MM-DD) -> (next_total_mm, next_max1d_mm) rasters."""
    out = {}
    for p in sorted(out_dir().glob("gfs_*.npz")):
        if ".tmp" in p.name:
            continue
        with np.load(p) as z:  # read each array once (npz decompresses per access)
            steps, tot, mx = z["steps"], z["next_total_mm"], z["next_max1d_mm"]
        for i, st in enumerate(steps):
            out[str(st)] = (tot[i], mx[i])
    return out


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--years", nargs="*", type=int,
                   default=list(range(FIRST_YEAR, dt.date.today().year + 1)))
    p.add_argument("--force", action="store_true")
    a = p.parse_args()
    for y in a.years:
        t0 = time.time()
        fetch_year(y, a.force)
        log.info("year %d done in %.0fs", y, time.time() - t0)


if __name__ == "__main__":
    main()
