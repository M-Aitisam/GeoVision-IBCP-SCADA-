# Module 9.3 — Flood Detection (Sentinel-1 SAR)

## Workflow

    Sentinel-1 IW GRD, VV            (existing registry entry; no second downloader)
      → speckle filter (focal median, 50 m)
      → pre-flood reference = MEDIAN of the window before the event
        during-flood         = MINIMUM of the event window
      → water = VV < −15 dB AND SRTM slope < 5°        (registry water_mask spec)
      → new inundation = water during AND NOT water in the reference
      → polygons (100 m, simplified 200 m) + areas per district
      → SRTM low-lying ground as context
      → gv_flood_extent (GeoJSON)  → API → map, panel, Flood page
      → flood stage → gv_hazard_scores → alert engine

Everything above the API runs inside Earth Engine; only small vectors cross
the wire. Code: `app/services/flood_extent.py` (fx2).

## One threshold

The documented **−15 dB** cut and the 5° slope limit live only in the
registry's `sentinel1` `water_mask` spec. The ingestion severity path, the
extent and the flood engine's provenance value
(`FloodParameters.water_threshold_db`) all read it from there.

## Two kinds of flood signal

| Path | Pre-flood reference | Resolution | Used when |
|---|---|---|---|
| Seasonal baseline (existing) | district's multi-year monthly climatology of water fraction | district number | baseline has ≥ 3 years |
| Pixel change (9.3) | Sentinel-1 composite of the 30 days before the event (or before an open event's onset) | 100 m polygons | always available; feeds the flood stage when the baseline cannot |

Both go through the same `flood.assess` engine and severity bands. A
pixel-change assessment is stored with confidence 0.5 and says so in its
reason, because one pre/during pair is not a climatology.

## Parameters (`flood_extent.py`)

| Name | Value | Purpose |
|---|---|---|
| `PRE_FLOOD_WINDOW_DAYS` | 30 | reference window length |
| `SPECKLE_RADIUS_M` | 50 | focal median before thresholding |
| `VECTOR_SCALE_M` / `SIMPLIFY_METRES` | 100 / 200 | polygon resolution and tolerance |
| `LOW_LYING_RELATIVE_M` / `LOW_LYING_RADIUS_M` | 5 / 2000 | SRTM low-lying = within 5 m of the lowest ground within 2 km |
| `MIN_INUNDATION_KM2` | 1 | below this, progression treats new water as noise |

## Honesty rules

- A district with no Sentinel-1 pass in either window is stored as
  `no_pre_reference` / `no_during_scenes` with **no geometry**. A missing
  reference is never treated as "all water is new".
- Permanent water (in the reference) is reported as an area, never drawn as
  flood. Rows from before 9.3 (`fx1`) showed all water and are labelled so.
- Low-lying ground is context only; elevation never creates a detection.
- Invalid polygons from `simplify` are dropped and counted.
- Spatial unit is the **district** (FAO GAUL level 2). There are no tehsil
  boundaries in this project; supplying `GEE_ROI_GEOJSON_PATH` would add them.

## API (`/api/v1/intelligence`)

| Method | Path | Notes |
|---|---|---|
| GET | `/flood/extent` | current picture (latest per district); `start`/`end` = history; `province`, `region_id` filters; GeoJSON + per-district areas |
| GET | `/flood/extent/{region_id}/progression` | pre-flood → initial → expanding → peak → receding, from stored observations only |
| POST | `/flood/extent` | operators; engine-flagged districts, or `region_id` (repeatable) for named ones; links open flood events |

## Running it (Earth Engine credentials required)

    python -m app.ingestion.cli flood-extent                       # engine-flagged districts
    python -m app.ingestion.cli flood-extent --date 2026-08-30 --region 40308 --region 40407

Or GitHub Actions → **GEE daily ingestion** → mode `flood-extent` (`end_date`,
`regions`). The workflow's analytics step then scores the new extents and the
alert engine raises alerts for MINOR and above.

## Frontend

- District map (`/geovision#map`), Flood layer: blue new-inundation overlay
  above the severity fill, non-interactive so clicks select the district.
- GIS Command map: "Flood extent" toggle; follows the Province/District filters.
- District panel: "Flood extent (Module 9.3)" with areas, SRTM share and
  progression.
- Flood SCADA page: satellite detection table; telemetry panel unchanged.
