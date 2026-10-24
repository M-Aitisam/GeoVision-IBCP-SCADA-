# packages/ml-pipeline/preprocess/config.py
"""Everything the preprocessing stages share: paths, metric map, split dates.

Kept in one place so a reviewer can see every tunable number without reading
the stages themselves.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Optional

PACKAGE_DIR = Path(__file__).resolve().parents[1]  # packages/ml-pipeline
REPO_ROOT = PACKAGE_DIR.parents[1]

DEFAULT_INPUT = REPO_ROOT / "combined_exports_v5" / "gee_satellite_observations.csv.gz"
# "Data" with a capital D is the directory the existing scripts already use.
# A lowercase "data/" beside it would be the same folder on Windows and a
# different one on Linux CI, which is a bug waiting to happen.
DEFAULT_OUTPUT_DIR = PACKAGE_DIR / "Data" / "processed"


@dataclass(frozen=True)
class MetricSpec:
    """How one (dataset, metric) pair from the observation table becomes a column."""

    dataset: str
    metric: str
    # Longest gap (days) a value is carried forward over on the daily grid.
    # Matches the product's revisit/composite cadence: a 16-day composite IS
    # the current reading for 16 days, but not for 30.
    ffill_days: int
    # MODIS composites are dated by the FIRST day of their window, but the
    # value is only knowable once the window closes. Shifting to the last day
    # stops a forecast model from seeing up to 15 days into the future.
    available_after_days: int
    # Whether 1st/99th-percentile clipping applies. Rainfall is excluded on
    # purpose: its extremes are the flood/monsoon signal, not noise.
    clip: bool


METRICS: dict[str, MetricSpec] = {
    # Vegetation. MOD13Q1 is the canonical NDVI/EVI series: consistent since
    # 2016 and the product the backend drought job already uses.
    "ndvi": MetricSpec("mod13q1", "ndvi", 16, 15, True),
    "evi": MetricSpec("mod13q1", "evi", 16, 15, True),
    # Sentinel-2 kept as separate columns: different sensor, different
    # resolution, and far sparser after cloud masking.
    "s2_ndvi": MetricSpec("sentinel2", "ndvi", 10, 0, True),
    "s2_evi": MetricSpec("sentinel2", "evi", 10, 0, True),
    # Temperature (MOD11A2, 8-day composite).
    "lst_day_c": MetricSpec("mod11a2", "lst_day_c", 8, 7, True),
    "lst_night_c": MetricSpec("mod11a2", "lst_night_c", 8, 7, True),
    # Rainfall (CHIRPS daily). Never forward-filled: a missing day of rain is
    # not the same amount of rain as yesterday.
    "rainfall_mm": MetricSpec("chirps", "rainfall_mm", 0, 0, False),
    # SAR (Sentinel-1, 6-12 day revisit).
    "backscatter_vv": MetricSpec("sentinel1", "backscatter_vv", 12, 0, True),
    "backscatter_vh": MetricSpec("sentinel1", "backscatter_vh", 12, 0, True),
    "water_fraction": MetricSpec("sentinel1", "water_fraction", 12, 0, False),
}

METRIC_COLUMNS: tuple[str, ...] = tuple(METRICS)

# (dataset, metric) -> wide column, for the loader.
SOURCE_TO_COLUMN: dict[tuple[str, str], str] = {
    (spec.dataset, spec.metric): column for column, spec in METRICS.items()
}

ID_COLUMNS: tuple[str, ...] = ("region_id", "observation_date")
META_COLUMNS: tuple[str, ...] = ("province", "district")
TARGET_COLUMN = "target_drought_class"

# Default for PipelineConfig.use_vci_for_ndvi.
USE_VCI_FOR_NDVI = False


@dataclass(frozen=True)
class PipelineConfig:
    input_path: Path = DEFAULT_INPUT
    output_dir: Path = DEFAULT_OUTPUT_DIR
    # Split boundaries (inclusive ends). Train 2016-2022, val 2023, test 2024+.
    train_end: date = date(2022, 12, 31)
    val_end: date = date(2023, 12, 31)
    # Forecast lead time. 7 days = 1 week ahead (was 14; the deployed artifact
    # still records its own horizon_days, which serving reads).
    horizon_days: int = 7
    clip_quantiles: tuple[float, float] = (0.01, 0.99)
    # SPI-3: 90-day accumulation.
    spi_window_days: int = 90
    # Limit to the first N region ids (sorted) for a quick run. None = all.
    region_limit: Optional[int] = None
    # NDVI component of the drought score. True: Vegetation Condition Index
    # (Kogan 1995; WMO drought-monitoring standard), NDVI rescaled between that
    # district's training-period min and max for the same calendar month.
    # False: the backend's fixed [-1, 1] scaling (see target.py for why that
    # yields no Extreme class). Off by default; enable with `--vci`.
    use_vci_for_ndvi: bool = USE_VCI_FOR_NDVI
    # Training rows read seasonal climatologies (horizon.py) fitted without
    # their own year, so a row's future score can't leak into its features.
    # False = one climatology over all training years (the earlier behaviour).
    loyo_climatology: bool = True
    # SPI gamma-fit reference end. None = fit_end (training years only, the
    # leakage-free default). A later date lets SPI's per-month rainfall
    # distribution include validation/test rainfall — never their labels —
    # for records too short to give SPI_MIN_YEARS inside training. Opt-in
    # (`--spi-fit-end`) and recorded in metadata.json.
    spi_fit_end: Optional[date] = None
    # Trailing window (days) of the country-wide LST drift removed from the
    # anomaly the drought label uses (features.lst_shared_drift). 0 = off,
    # the behaviour before the MOD11A2 drift was found.
    lst_drift_window_days: int = 365

    @property
    def fit_end(self) -> date:
        """Every fitted statistic (clip bounds, SPI gamma, LST climatology)
        uses only data up to here, so validation/test never leak into them."""
        return self.train_end
