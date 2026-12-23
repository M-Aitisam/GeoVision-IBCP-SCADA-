# Land-level data (1 km farmland grid)

Moves drought (and later flood) work from one value per district to one value
per 1 km square of farmland. Pilot: Naushahro Feroze, Jaffarabad, Okara (why:
see `config.py`).

## Run

All 119 districts, required data only, in order (resumable; ~2 weeks on one
Earth Engine worker in restricted mode):

```bash
cd packages/ml-pipeline
bash landgrid/run_all.sh
```

Naushahro Feroze, Jaffarabad and Okara (`config.TEST_DISTRICTS`) are held out
to test accuracy. Step by step:

Uses its own environment on D: (`D:/IBCP-SCADA-data/.venv`: earthengine-api,
pandas, pyarrow, python-dotenv) and the backend's Earth Engine key from
`packages/backend/.env`.

```bash
cd packages/ml-pipeline
PY=D:/IBCP-SCADA-data/.venv/Scripts/python.exe
$PY -m landgrid.grid     # 1. farmland squares + fixed features (once)
$PY -m landgrid.land     # 2. soil, rivers, flood history/hazard (once)
$PY -m landgrid.fetch    # 3. all datasets, 2017 -> today, 8-day steps
$PY -m landgrid.check    # 4. completeness report
$PY -m landgrid.inspect_cell --lat 28.37 --lon 68.30 --year 2022   # one square
```

If the laptop turns off, run `landgrid.fetch` again: finished pieces are
skipped and only the interrupted one is redone. Files are written under a
temporary name and renamed when complete, so a half-written file never counts.
Pieces ending in the last 45 days are saved as `.partial` and fetched again
on the next run, because sources fill recent dates in late.

## Output (`D:/IBCP-SCADA-data/landgrid`)

- `grid/cells_<code>.parquet` - one row per square: centre, land-cover shares
  (ESA WorldCover 2021), elevation, slope (Copernicus DEM), height above
  nearest drainage (MERIT Hydro), long-term water occurrence (JRC), `farmland`.
- `grid/land_<code>.parquet` - one row per square: soil sand/clay/field
  capacity (OpenLandMap), distance to rivers (HydroSHEDS), upstream area
  (MERIT), flood history 2000-2018 (Global Flood Database), GloFAS 1-in-10
  and 1-in-100 year flood depth, JRC water seasonality/recurrence. Column
  meanings in `land.py`. GloFAS maps assume no embankments, so they mark most
  of the Indus plain as floodable: treat them as background hazard only.
- `raw/<dataset>/<code>/<year>-sNN-NN.parquet` - one row per square per 8-day
  step. Each dataset also has `<dataset>_n`: how many source images fell in
  the step, so a gap is visible rather than looking like zero.

| dataset | measurements | source detail |
|---|---|---|
| chirps | rain_chirps_mm (sum) | 5.5 km |
| imerg | rain_imerg_mm (sum) | 11 km |
| era5 | air_tmax_c, air_tmin_c, dewpoint_c, soil_water (0-7, 7-28, 28-100 cm), evaporation_mm, potential_evaporation_mm, rain_era5_mm | 11 km |
| smap | soil_moisture_surface, soil_moisture_rootzone | 9 km |
| modis_et | et_mm, pet_mm | 500 m, farmland only |
| modis_veg | modis_ndvi, modis_evi (16-day: every other step) | 250 m, farmland only |
| modis_lst | lst_day_c, lst_night_c | 1 km |
| sentinel2 | s2_ndvi, s2_evi, s2_ndmi, s2_ndwi, s2_clear_obs | 20 m, farmland only, cloud-masked |
| sentinel1 | s1_vv_db, s1_vh_db, s1_vh_vv_db | 20 m, farmland only |
| rain_extremes | rain_max_1day_mm, heavy_rain_days (>= 25 mm), wet_days (>= 1 mm) | CHIRPS 5.5 km |
| era5_runoff | runoff_surface_mm, runoff_subsurface_mm, rain_max_1day_era5_mm | 11 km |
| s1_water | s1_flood_share_any / _avg: share of farmland under water (radar, sees through cloud) | 20 m, farmland only |
| s2_detail | s2_water_share, s2_green_share (NDVI > 0.4), s2_bare_share (NDVI < 0.2) of clear farmland pixels | 20 m, farmland only |

`s1_water` counts a pixel as water when VV < -18 dB and at least 3 dB darker
than its own March-May median of the same year; permanent water (JRC >= 90%)
is excluded. Checked 2026-12-09 on Aug-Sep: Jaffarabad 2022 43-48% of
farmland, Naushahro Feroze 2022 20-22%, Okara 2022 0.3%, Jaffarabad 2021 0.5%.

Weather grids coarser than a square give every square the value of the grid
cell it lies in; differences between neighbouring squares come from the
vegetation, temperature and radar data.

## Known Earth Engine pitfalls (found 2026-12-09)

- `ee.data.computeFeatures` silently returned 928 of 2,449 features.
- Paging a `coveringGrid` collection with `toList(n, offset)` returns short
  pages. Squares are therefore rebuilt from their ids (`"<x>,<y>"` = km
  position in EPSG:32642) and every fetch checks its row count.
