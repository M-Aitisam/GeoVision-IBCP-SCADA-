"""Every dataset collected for each 1 km farmland square, in 8-day steps.

Steps follow the MODIS calendar: each year has 46 steps starting on day-of-
year 1, 9, 17, ... 361 (the last is 5-6 days long). Every dataset gets an
`<name>_n` column: how many source images fell in that step, so gaps and
incomplete recent steps are visible instead of silently looking like zeros.

`crop_mask=True` averages only the cropland pixels of the square (ESA
WorldCover 2021). Coarse weather grids (5-11 km) are larger than a square,
so masking them changes nothing and is skipped.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import date, timedelta
from typing import Callable

from .earth import ee


@dataclass(frozen=True)
class Dataset:
    name: str
    asset: str
    metrics: tuple[str, ...]
    # Reduction scale in metres. Weather grids coarser than a square are read
    # at 1 km, so each square takes the value of the grid cell it lies in
    # (at their native 5-11 km a 1 km square can miss every pixel centre).
    scale: float
    crop_mask: bool
    # How many steps to fetch per request; heavy 10-20 m data uses fewer.
    chunk_steps: int
    # Collection -> one image with `metrics` bands for one step.
    compose: Callable
    first_year: int = 2017
    prepare: Callable | None = None  # per-image cleaning before composing
    dated: bool = False  # compose(col, step_start) instead of compose(col)


def steps(year: int) -> list[tuple[date, date]]:
    out = []
    for i in range(46):
        start = date(year, 1, 1) + timedelta(days=8 * i)
        end = min(start + timedelta(days=8), date(year + 1, 1, 1))
        out.append((start, end))
    return out


# --- per-image cleaning -----------------------------------------------------

def _s2_prepare(img):
    e = ee()
    scl = img.select("SCL")
    clear = scl.eq(4).Or(scl.eq(5))  # vegetation or bare soil: no cloud, shadow, snow, water
    r = img.select(["B2", "B3", "B4", "B8", "B11"]).multiply(1e-4).updateMask(clear)
    b2, b3, b4, b8, b11 = (r.select(b) for b in ["B2", "B3", "B4", "B8", "B11"])
    return e.Image.cat([
        b8.subtract(b4).divide(b8.add(b4)).rename("s2_ndvi"),
        r.expression("2.5*(N-R)/(N+6*R-7.5*B+1)", {"N": b8, "R": b4, "B": b2}).rename("s2_evi"),
        b8.subtract(b11).divide(b8.add(b11)).rename("s2_ndmi"),
        b3.subtract(b8).divide(b3.add(b8)).rename("s2_ndwi"),
        clear.rename("s2_clear"),
    ]).copyProperties(img, ["system:time_start"])


def _s1_prepare(img):
    # dB -> linear so averaging is physically meaningful; back to dB after.
    lin = ee().Image(10).pow(img.select(["VV", "VH"]).divide(10))
    return lin.copyProperties(img, ["system:time_start"])


def _mod13_prepare(img):
    good = img.select("SummaryQA").lte(1)  # good or marginal
    return img.select(["NDVI", "EVI"]).multiply(1e-4).updateMask(good) \
        .rename(["modis_ndvi", "modis_evi"]).copyProperties(img, ["system:time_start"])


def _mod11_prepare(img):
    day = img.select("LST_Day_1km").multiply(0.02).subtract(273.15)
    night = img.select("LST_Night_1km").multiply(0.02).subtract(273.15)
    return day.rename("lst_day_c").addBands(night.rename("lst_night_c")) \
        .copyProperties(img, ["system:time_start"])


def _mod16_prepare(img):
    v = img.select(["ET", "PET"])
    return v.updateMask(v.lt(32700)).multiply(0.1).rename(["et_mm", "pet_mm"]) \
        .copyProperties(img, ["system:time_start"])


# --- step composites --------------------------------------------------------

def _sum(names):
    return lambda col: col.sum().rename(list(names))


def _mean(names):
    return lambda col: col.mean().rename(list(names))


def _era5(col):
    m = col.mean()
    s = col.sum()   
    return ee().Image.cat([
        m.select("temperature_2m_max").subtract(273.15),
        m.select("temperature_2m_min").subtract(273.15),
        m.select("dewpoint_temperature_2m").subtract(273.15),
        m.select("volumetric_soil_water_layer_1"),
        m.select("volumetric_soil_water_layer_2"),
        m.select("volumetric_soil_water_layer_3"),
        s.select("total_evaporation_sum").multiply(-1000),       # m, upward negative -> mm
        s.select("potential_evaporation_sum").multiply(-1000),
        s.select("total_precipitation_sum").multiply(1000),
    ]).rename(list(ERA5_METRICS))


def _imerg(col):
    # Half-hourly mm/hr -> mm per half hour, summed.
    return col.select("precipitation").map(lambda i: i.multiply(0.5)).sum().rename(["rain_imerg_mm"])


def _s2(col):
    med = col.select(["s2_ndvi", "s2_evi", "s2_ndmi", "s2_ndwi"]).median()
    return med.addBands(col.select("s2_clear").sum().rename("s2_clear_obs"))


def _s1(col):
    lin = col.mean()
    db = lin.log10().multiply(10)
    return db.select("VV").rename("s1_vv_db").addBands(db.select("VH").rename("s1_vh_db")) \
        .addBands(db.select("VH").subtract(db.select("VV")).rename("s1_vh_vv_db"))


def _rain_extremes(col):
    # CHIRPS daily mm: wettest day, heavy-rain days (flood trigger) and
    # wet days (few wet days = dry spell, a drought signal).
    p = col.select("precipitation")
    return ee().Image.cat([
        p.max().rename("rain_max_1day_mm"),
        p.map(lambda i: i.gte(25)).sum().rename("heavy_rain_days"),
        p.map(lambda i: i.gte(1)).sum().rename("wet_days"),
    ])


def _era5_runoff(col):
    s = col.select(["surface_runoff_sum", "sub_surface_runoff_sum"]).sum().multiply(1000)
    wettest = col.select("total_precipitation_sum").max().multiply(1000)
    return s.rename(["runoff_surface_mm", "runoff_subsurface_mm"])         .addBands(wettest.rename("rain_max_1day_era5_mm"))


S1_WATER_DB = -18   # open water is darker than this in VV
S1_DROP_DB = 3      # ...and at least this much darker than the dry season


def _s1_water_prepare(img):
    vv = img.select("VV").focalMedian(30, "circle", "meters")  # damp speckle
    return vv.rename("vv").copyProperties(img, ["system:time_start"])


def _s1_water(col, start):
    """Share of farmland under water, from Sentinel-1 radar (sees through
    cloud). A pixel is water when VV < -18 dB AND at least 3 dB darker than
    its own March-May median of the same year (dry, pre-monsoon). The drop
    test stops dark sand/smooth bare soil being counted as flood. Permanent
    water (JRC occurrence >= 90%) is excluded."""
    e = ee()
    year = start.year
    ref = (source(DATASETS["sentinel1"]).filterDate(f"{year}-03-01", f"{year}-06-01")
           .select("VV").median().focalMedian(30, "circle", "meters"))
    permanent = e.Image("JRC/GSW1_4/GlobalSurfaceWater").select("occurrence").unmask(0).gte(90)
    wet = col.map(lambda i: i.select("vv").lt(S1_WATER_DB)
                  .And(i.select("vv").lt(ref.subtract(S1_DROP_DB)))
                  .And(permanent.Not()))
    return wet.max().rename("s1_flood_share_any").addBands(wet.mean().rename("s1_flood_share_avg"))


def _s2_detail_prepare(img):
    """Per 10-20 m pixel: is it water, green crop or bare? Only clear pixels
    (SCL vegetation 4, bare 5, water 6) count; the square's share is the
    average over its farmland pixels, so it shows how much of the land is
    affected, not just its average greenness."""
    e = ee()
    scl = img.select("SCL")
    clear = scl.eq(4).Or(scl.eq(5)).Or(scl.eq(6))
    r = img.select(["B3", "B4", "B8", "B11"]).multiply(1e-4)
    ndvi = r.normalizedDifference(["B8", "B4"])
    mndwi = r.normalizedDifference(["B3", "B11"])
    water = scl.eq(6).Or(mndwi.gt(0))
    land = water.Not()
    return e.Image.cat([
        water.rename("s2_water_share"),
        ndvi.gt(0.4).And(land).rename("s2_green_share"),
        ndvi.lt(0.2).And(land).rename("s2_bare_share"),
    ]).updateMask(clear).copyProperties(img, ["system:time_start"])


ERA5_METRICS = ("air_tmax_c", "air_tmin_c", "dewpoint_c", "soil_water_0_7cm",
                "soil_water_7_28cm", "soil_water_28_100cm", "evaporation_mm",
                "potential_evaporation_mm", "rain_era5_mm")

DATASETS: dict[str, Dataset] = {d.name: d for d in [
    Dataset("chirps", "UCSB-CHG/CHIRPS/DAILY", ("rain_chirps_mm",), 1000, False, 46,
            _sum(["rain_chirps_mm"])),
    Dataset("imerg", "NASA/GPM_L3/IMERG_V07", ("rain_imerg_mm",), 1000, False, 12, _imerg),
    Dataset("era5", "ECMWF/ERA5_LAND/DAILY_AGGR", ERA5_METRICS, 1000, False, 46, _era5),
    Dataset("smap", "NASA/SMAP/SPL4SMGP/008", ("soil_moisture_surface", "soil_moisture_rootzone"),
            1000, False, 12,
            lambda col: col.select(["sm_surface", "sm_rootzone"]).mean()
            .rename(["soil_moisture_surface", "soil_moisture_rootzone"])),
    Dataset("modis_et", "MODIS/061/MOD16A2",  # + MOD16A2GF before 2026, see source()
            ("et_mm", "pet_mm"), 500, True, 46,
            _mean(["et_mm", "pet_mm"]), prepare=_mod16_prepare),
    Dataset("modis_veg", "MODIS/061/MOD13Q1", ("modis_ndvi", "modis_evi"), 250, True, 46,
            _mean(["modis_ndvi", "modis_evi"]), prepare=_mod13_prepare),
    Dataset("modis_lst", "MODIS/061/MOD11A2", ("lst_day_c", "lst_night_c"), 1000, False, 46,
            _mean(["lst_day_c", "lst_night_c"]), prepare=_mod11_prepare),
    Dataset("sentinel2", "COPERNICUS/S2_SR_HARMONIZED",
            ("s2_ndvi", "s2_evi", "s2_ndmi", "s2_ndwi", "s2_clear_obs"), 20, True, 4, _s2,
            prepare=_s2_prepare),
    Dataset("sentinel1", "COPERNICUS/S1_GRD", ("s1_vv_db", "s1_vh_db", "s1_vh_vv_db"), 20, True, 4,
            _s1, prepare=_s1_prepare),
    # --- added for flood and within-square detail -------------------------
    Dataset("rain_extremes", "UCSB-CHG/CHIRPS/DAILY", ("rain_max_1day_mm", "heavy_rain_days", "wet_days"),
            1000, False, 46, _rain_extremes),
    Dataset("era5_runoff", "ECMWF/ERA5_LAND/DAILY_AGGR",
            ("runoff_surface_mm", "runoff_subsurface_mm", "rain_max_1day_era5_mm"), 1000, False, 46,
            _era5_runoff),
    Dataset("s1_water", "COPERNICUS/S1_GRD", ("s1_flood_share_any", "s1_flood_share_avg"), 20, True, 4,
            _s1_water, prepare=_s1_water_prepare, dated=True),
    Dataset("s2_detail", "COPERNICUS/S2_SR_HARMONIZED", ("s2_water_share", "s2_green_share", "s2_bare_share"),
            20, True, 4, _mean(["s2_water_share", "s2_green_share", "s2_bare_share"]),
            prepare=_s2_detail_prepare),
]}


# Long-history datasets go back to 2000 (MODIS starts Feb-Mar 2000, IMERG
# June 2000; the `_n` count column shows the empty steps before that).
# Sentinel-1/2 stay at 2017: Sentinel-2 surface reflectance over Pakistan is
# only complete from late 2018, and SMAP starts in 2015.
LONG_HISTORY = ("chirps", "imerg", "era5", "modis_et", "modis_veg", "modis_lst",
                "rain_extremes", "era5_runoff")
DATASETS.update({n: replace(DATASETS[n], first_year=2000) for n in LONG_HISTORY})


def source(ds: Dataset):
    e = ee()
    col = e.ImageCollection(ds.asset)
    if ds.name == "modis_et":
        # MOD16A2 v061 on Earth Engine starts 2021-01-01. The gap-filled
        # v061 product (MOD16A2GF) covers 2000-2025 but is published yearly,
        # so use it up to its end and the regular product after that.
        gf = e.ImageCollection("MODIS/061/MOD16A2GF")
        gf_end = e.Date(gf.aggregate_max("system:time_start")).advance(8, "day")
        col = gf.filterDate("2000-01-01", gf_end).merge(col.filterDate(gf_end, "2100-01-01"))
    if ds.name in ("sentinel1", "s1_water"):
        col = (col.filter(e.Filter.eq("instrumentMode", "IW"))
               .filter(e.Filter.listContains("transmitterReceiverPolarisation", "VV"))
               .filter(e.Filter.listContains("transmitterReceiverPolarisation", "VH")))
    return col


def step_image(ds: Dataset, col, start: date, end: date, idx: int, region):
    """One step as an image with bands `<metric>__<idx>` plus `<name>_n__<idx>`."""
    e = ee()
    part = col.filterDate(start.isoformat(), end.isoformat()).filterBounds(region)
    if ds.prepare is not None:
        part = part.map(ds.prepare)
    names = [f"{m}__{idx}" for m in ds.metrics]
    empty = e.Image.constant([0] * len(names)).rename(names).updateMask(0)
    img = e.Image(e.Algorithms.If(part.size().gt(0), ds.compose(part, start) if ds.dated else ds.compose(part), empty)).rename(names)
    if ds.crop_mask:
        from .earth import cropland_mask
        img = img.updateMask(cropland_mask())
    count = e.Image.constant(part.size()).toFloat().rename(f"{ds.name}_n__{idx}")
    return img.addBands(count)
