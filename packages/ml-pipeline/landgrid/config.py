"""Settings for the land-level (1 km farmland grid) data collection.

Pilot districts were chosen from data, not by hand (2026-12-09):
  * Naushahro Feroze (Sindh)   - most drought years: annual CHIRPS rain below
                                  75% of its 2001-2025 mean in 11 of 25 years;
                                  79% farmland.
  * Jaffarabad (Balochistan)   - 13.4% of the district newly under water in the
                                  2022 flood (Sentinel-1 change detection), 9/25
                                  drought years, 88% farmland: both hazards.
  * Okara (Punjab)             - 92% farmland, only 3/25 drought years: the
                                  well-irrigated comparison district.
Codes are FAO GAUL 2015 level-2 ADM2_CODE, the same boundaries the backend uses.
"""
from __future__ import annotations

import json
import os
from datetime import date
from pathlib import Path

DATA_DIR = Path(os.environ.get("LANDGRID_DATA", "D:/IBCP-SCADA-data/landgrid"))

# Held out to test accuracy: the model is trained on the other districts.
TEST_DISTRICTS: dict[int, str] = {
    40400: "Naushahro Feroze",
    40295: "Jaffarabad",
    23671: "Okara",
}

# All districts of Pakistan in BOUNDARIES, listed by `landgrid.grid` into
# DATA_DIR/grid/districts.json (code -> name). Until that exists, only the
# test districts.
DISTRICTS_FILE = DATA_DIR / "grid" / "districts.json"


def _load_districts() -> dict[int, str]:
    if DISTRICTS_FILE.exists():
        return {int(k): v for k, v in json.loads(DISTRICTS_FILE.read_text(encoding="utf-8")).items()}
    return dict(TEST_DISTRICTS)


DISTRICTS: dict[int, str] = _load_districts()

BOUNDARIES = "FAO/GAUL/2015/level2"
# 2000 onward for the long datasets (rain, ERA5, MODIS): 26 years give stable
# "normal for this time of year" baselines and include the 2000-2002 drought
# and the 2010 flood. Sentinel / SMAP start later (see datasets.first_year).
YEARS = range(2000, date.today().year + 1)  # through the current year

# 1 km squares in UTM 42N. Pakistan spans zones 41-43; one projection keeps
# cell ids stable everywhere, at a shape distortion well under 1%.
GRID_CRS = "EPSG:32642"
CELL_M = 1000
# A square counts as farmland when at least this share of it is cropland
# in ESA WorldCover 2021 (class 40).
MIN_CROP_SHARE = 0.25

# Data newer than this many days is re-fetched on every run, because the
# sources publish late and fill recent periods in afterwards.
RECENT_DAYS = 45

WORKERS = 6
