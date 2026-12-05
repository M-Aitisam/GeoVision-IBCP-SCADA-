# Historical Data Coverage (GIS Command)

Measured on 2026-12-06 directly from the Supabase database (`gv_all_observations` = live table `gee_satellite_observations` from 2024-01-01 + archive `gv_history_observations` 2016-2023). Pakistan has 119 districts in the boundary set. Each cell is **districts with at least one observation that year** (out of 119); `-` means none.

| Layer | 2016 | 2017 | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
|---|---|---|---|---|---|---|---|---|---|---|---|
| NDVI (MODIS 16-day) | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 |
| EVI (MODIS 16-day) | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 |
| Rainfall (CHIRPS daily) | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 |
| Land surface temp. day (MODIS 8-day) | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 |
| Land surface temp. night (MODIS 8-day) | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 | 119 |
| Flood / surface water (Sentinel-1) | 119 | 107 | - | - | - | - | - | - | - | - | 3 |
| Radar backscatter VV (Sentinel-1) | 119 | 107 | - | - | - | - | - | - | - | - | 5 |
| NDVI (Sentinel-2, 10 m) | 119 | - | - | - | - | - | - | - | 113 | - | 4 |

2026 is partial: CHIRPS rainfall to 2026-09-30, MODIS NDVI to 2026-11-01, MODIS LST to 2026-11-17.

## By province (NDVI, rainfall, LST, surface water; all years)

| Province | Layer | Districts | First | Last | Years with data |
|---|---|---|---|---|---|
| Balochistan (26 districts) | chirps rainfall_mm | 26 | 2016-01-01 | 2026-09-30 | 11 |
| Balochistan (26 districts) | mod11a2 lst_day_c | 26 | 2016-01-01 | 2026-11-17 | 11 |
| Balochistan (26 districts) | mod13q1 ndvi | 26 | 2016-01-01 | 2026-11-01 | 11 |
| Balochistan (26 districts) | sentinel1 water_fraction | 26 | 2016-01-05 | 2026-08-16 | 3 |
| Balochistan (26 districts) | sentinel2 ndvi | 26 | 2016-01-07 | 2026-08-18 | 3 |
| Federally Administered Tribal Areas (13 districts) | chirps rainfall_mm | 13 | 2016-01-01 | 2026-09-30 | 11 |
| Federally Administered Tribal Areas (13 districts) | mod11a2 lst_day_c | 13 | 2016-01-01 | 2026-11-17 | 11 |
| Federally Administered Tribal Areas (13 districts) | mod13q1 ndvi | 13 | 2016-01-01 | 2026-11-01 | 11 |
| Federally Administered Tribal Areas (13 districts) | sentinel1 water_fraction | 13 | 2016-01-04 | 2017-01-04 | 2 |
| Federally Administered Tribal Areas (13 districts) | sentinel2 ndvi | 13 | 2016-01-15 | 2024-01-23 | 2 |
| Islamabad (1 districts) | chirps rainfall_mm | 1 | 2016-01-01 | 2026-09-30 | 11 |
| Islamabad (1 districts) | mod11a2 lst_day_c | 1 | 2016-01-01 | 2026-11-17 | 11 |
| Islamabad (1 districts) | mod13q1 ndvi | 1 | 2016-01-01 | 2026-11-01 | 11 |
| Islamabad (1 districts) | sentinel1 water_fraction | 1 | 2016-01-04 | 2017-01-06 | 2 |
| Islamabad (1 districts) | sentinel2 ndvi | 1 | 2016-02-01 | 2024-01-20 | 2 |
| North-West Frontier (24 districts) | chirps rainfall_mm | 24 | 2016-01-01 | 2026-09-30 | 11 |
| North-West Frontier (24 districts) | mod11a2 lst_day_c | 24 | 2016-01-01 | 2026-11-17 | 11 |
| North-West Frontier (24 districts) | mod13q1 ndvi | 24 | 2016-01-01 | 2026-11-01 | 11 |
| North-West Frontier (24 districts) | sentinel1 water_fraction | 24 | 2016-01-04 | 2017-01-12 | 2 |
| North-West Frontier (24 districts) | sentinel2 ndvi | 24 | 2016-01-02 | 2024-01-28 | 2 |
| Punjab (34 districts) | chirps rainfall_mm | 34 | 2016-01-01 | 2026-09-30 | 11 |
| Punjab (34 districts) | mod11a2 lst_day_c | 34 | 2016-01-01 | 2026-11-17 | 11 |
| Punjab (34 districts) | mod13q1 ndvi | 34 | 2016-01-01 | 2026-11-01 | 11 |
| Punjab (34 districts) | sentinel1 water_fraction | 34 | 2016-01-04 | 2017-01-06 | 2 |
| Punjab (34 districts) | sentinel2 ndvi | 34 | 2016-01-02 | 2024-01-30 | 2 |
| Sindh (21 districts) | chirps rainfall_mm | 21 | 2016-01-01 | 2026-09-30 | 11 |
| Sindh (21 districts) | mod11a2 lst_day_c | 21 | 2016-01-01 | 2026-11-17 | 11 |
| Sindh (21 districts) | mod13q1 ndvi | 21 | 2016-01-01 | 2026-11-01 | 11 |
| Sindh (21 districts) | sentinel1 water_fraction | 21 | 2016-01-05 | 2017-01-09 | 2 |
| Sindh (21 districts) | sentinel2 ndvi | 21 | 2016-01-02 | 2026-08-18 | 3 |

## What this means for the 5-year and 10-year views

- **5 years (2021-12 to today):** complete monthly series for NDVI, EVI, rainfall and LST in all 119 districts (60 monthly points; rainfall 58 because CHIRPS ends 2026-09-30). Anomalies compare against 2016-2021 (6 baseline years).
- **10 years (2016-12 to today):** complete monthly series for the same four layers (120 monthly points). The anomaly/condition colouring cannot be computed: it needs 3 earlier years of the same season and the archive starts in January 2016, so only 2016 precedes the window. This is shown as *insufficient data* with that reason; it is a limit of the stored record, not a query fault.
- **NDWI:** not stored anywhere in the database (0 rows). There is no NDWI history to show; producing it needs an ingestion of Sentinel-2/MODIS green and NIR bands.
- **Flood / surface water (Sentinel-1):** 2016 (119 districts), a sparse 2017, then nothing until 2026-07 (3-5 districts). A 5- or 10-year flood history cannot be shown for most districts.
- **Sentinel-2 NDVI:** 2016 and 2024 only (plus 4 districts in 2026). MODIS NDVI is the continuous 10-year vegetation record and is what the 5/10-year views use by default.
- **Derived scores:** `drought_scores` holds one scoring date (2026-09-27); `gv_hazard_scores` (drought, flood, agricultural stress, combined risk) runs 2026-08-12 to 2026-12-03. These are computed by the nightly analytics, not archived for past years, so a 5/10-year *drought score* or *combined risk* history does not exist yet. The underlying indicators (NDVI, rainfall, LST) do have the full history, and back-scoring past years would be a separate batch job.
