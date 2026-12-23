"""Daily IMERG rain over all of Pakistan, as a small raster (0.1 deg).

Flood nowcasting needs rain for the last 1, 3 and 7 days, and the live job
can only use rain that Earth Engine has within hours to a couple of days.
IMERG fits both, and its pixels are ~10 km, so one raster per day is far
cheaper than sampling every 1 km square (squares are matched to pixels
locally later). Training and the live job read the same files.

Output: <DATA>/rain_daily/imerg_<year>.npz with
  rain_mm  float32 (days, rows, cols), mm per UTC day; NaN where missing
  dates    str (days,) YYYY-MM-DD
  x0, y1, res  grid origin (west edge, north edge) and pixel size in degrees

The current year is always refetched (new days arrive); past years are skipped.

    python -m landgrid.rain_daily [--years 2000 2001 ...] [--force]
"""
from __future__ import annotations

import argparse
import calendar
import datetime as dt
import logging
import time
from pathlib import Path

import numpy as np

from . import config
from .earth import ee

# Covers every district in the grid, with a margin.
X0, X1, Y0, Y1, RES = 60.5, 78.0, 23.5, 37.2, 0.1
W, H = round((X1 - X0) / RES), round((Y1 - Y0) / RES)
FIRST_DAY = dt.date(2000, 6, 1)  # IMERG starts June 2000

log = logging.getLogger("rain_daily")


def out_dir() -> Path:
    d = Path(config.DATA_DIR) / "rain_daily"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _month(year: int, month: int, last_day: dt.date) -> tuple[list[str], np.ndarray]:
    e = ee()
    first = max(dt.date(year, month, 1), FIRST_DAY)
    end = min(dt.date(year, month, calendar.monthrange(year, month)[1]), last_day)
    if first > end:
        return [], np.empty((0, H, W), np.float32)
    n = (end - first).days + 1
    col = e.ImageCollection("NASA/GPM_L3/IMERG_V07").select("precipitation")
    start = e.Date(first.isoformat())

    def day(i):
        i = e.Number(i)
        c = col.filterDate(start.advance(i, "day"), start.advance(i.add(1), "day"))
        # mm/hr per half hour -> mm; mask days with fewer than 40 of 48 slots.
        total = c.sum().multiply(0.5).updateMask(c.count().gte(40))
        empty = e.Image.constant(0).toFloat().updateMask(0).rename("precipitation")
        return e.Image(e.Algorithms.If(c.size().gte(40), total, empty))

    names = [f"d{i:02d}" for i in range(n)]
    img = e.ImageCollection.fromImages(e.List.sequence(0, n - 1).map(day)).toBands().rename(names)
    req = {"expression": img, "fileFormat": "NUMPY_NDARRAY",
           "grid": {"dimensions": {"width": W, "height": H},
                    "affineTransform": {"scaleX": RES, "shearX": 0, "translateX": X0,
                                        "shearY": 0, "scaleY": -RES, "translateY": Y1},
                    "crsCode": "EPSG:4326"}}
    for attempt in range(5):
        try:
            a = e.data.computePixels(req)
            break
        except Exception as exc:  # quota / transient
            if attempt == 4:
                raise
            log.warning("%d-%02d retry %d: %s", year, month, attempt + 1, str(exc)[:120])
            time.sleep(20 * (attempt + 1))
    arr = np.stack([np.ma.filled(np.ma.asarray(a[k]).astype(np.float32), np.nan) for k in names])
    arr[(arr < 0) | (arr > 2000)] = np.nan  # Earth Engine's no-data filler (-3.4e38)
    dates = [(first + dt.timedelta(days=i)).isoformat() for i in range(n)]
    return dates, arr


def fetch_year(year: int, force: bool = False) -> Path | None:
    path = out_dir() / f"imerg_{year}.npz"
    today = dt.date.today()
    if path.exists() and not force and year < today.year:
        return path
    # IMERG on Earth Engine lags ~2 days; ask up to yesterday, empty days are masked.
    last = min(dt.date(year, 12, 31), today - dt.timedelta(days=1))
    dates, parts = [], []
    for m in range(1, 13):
        d, a = _month(year, m, last)
        if d:
            dates += d
            parts.append(a)
    if not dates:
        return None
    rain = np.concatenate(parts)
    tmp = path.with_suffix(".tmp.npz")
    np.savez_compressed(tmp, rain_mm=rain, dates=np.array(dates), x0=X0, y1=Y1, res=RES)
    tmp.replace(path)
    log.info("imerg %d: %d days, %.0f%% filled", year, len(dates), 100 * np.isfinite(rain).mean())
    return path


def load(years) -> tuple[np.ndarray, np.ndarray]:
    """Return (dates as datetime64[D], rain (days, rows, cols)) for the given years."""
    ds, rs = [], []
    for y in years:
        p = out_dir() / f"imerg_{y}.npz"
        if p.exists():
            z = np.load(p)
            ds.append(z["dates"].astype("datetime64[D]"))
            a = z["rain_mm"]
            a[(a < 0) | (a > 2000)] = np.nan
            rs.append(a)
    return np.concatenate(ds), np.concatenate(rs)


def pixel_of(lon, lat) -> tuple[np.ndarray, np.ndarray]:
    """Row/col of the IMERG pixel containing each lon/lat."""
    r = np.floor((Y1 - np.asarray(lat)) / RES).astype(int).clip(0, H - 1)
    c = np.floor((np.asarray(lon) - X0) / RES).astype(int).clip(0, W - 1)
    return r, c


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    p = argparse.ArgumentParser()
    p.add_argument("--years", nargs="*", type=int,
                   default=list(range(2000, dt.date.today().year + 1)))
    p.add_argument("--force", action="store_true")
    a = p.parse_args()
    for y in a.years:
        t = time.time()
        fetch_year(y, a.force)
        log.info("year %d done in %.0fs", y, time.time() - t)


if __name__ == "__main__":
    main()
