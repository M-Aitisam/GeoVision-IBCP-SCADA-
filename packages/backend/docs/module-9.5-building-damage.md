# Module 9.5 — Building Damage Assessment (Sentinel-1 SAR)

## Workflow

    9.3 flood extent for a district           (gv_flood_extent; no second S1 pipeline)
      → windows: pre  = the extent's pre-flood reference window
                 post = the 24 days after the event window (clipped to today)
      → building footprints inside the inundated area (+100 m buffer)
      → Sentinel-1 IW GRD VV, MEDIAN per window, linear intensity
      → per footprint: mean pre, mean post, pixel count, post water fraction
      → change % = |σ⁰post − σ⁰pre| / σ⁰pre × 100
      → DESTROYED / PARTIAL / SAFE / INSUFFICIENT_DATA
      → gv_damage_assessments + gv_building_damage
      → API → District map layer, Flood page, reports, data quality
      → district damage index → gv_hazard_scores → alert engine (9.7)

Earth Engine does the reduction (`reduceRegions`, scale 10 m); only one row
per footprint crosses the wire. Engine: `app/intelligence/building_damage.py`
(pure, version `bd1`). Service: `app/services/building_damage.py`.

## Classification

| Change | Class |
|---|---|
| > 50 % | DESTROYED |
| 25–50 % | PARTIAL |
| < 25 % | SAFE |
| cannot be measured | INSUFFICIENT_DATA (never SAFE) |

Thresholds are configurable: `BUILDING_DAMAGE_DESTROYED_PCT`,
`BUILDING_DAMAGE_PARTIAL_PCT`. The water threshold (−15 dB) is read from the
registry `sentinel1` `water_mask` spec, the same single source 9.3 uses.

INSUFFICIENT_DATA reasons:

| Reason | Meaning |
|---|---|
| `footprint_below_min_pixels` | fewer than 3 Sentinel-1 pixels in the footprint |
| `no_pre_flood_backscatter` / `no_post_flood_backscatter` | no valid pass in that window |
| `still_inundated_post_flood` | > 50 % of the footprint is still water after the flood |
| `invalid_backscatter_value` | non-positive or non-finite intensity |

## Run statuses (`gv_damage_assessments.status`)

Every run is stored, including failures, with an audit row
(`damage.building_assessment`). Counts are `null`, not 0, unless buildings
were classified.

| Status | Meaning |
|---|---|
| `ok` | classified |
| `partial` | classified, but the `BUILDING_DAMAGE_MAX_BUILDINGS` cap (5000) was reached |
| `no_flood_extent` | no 9.3 extent for the district/date |
| `insufficient_sar` | no pre or post Sentinel-1 pass |
| `footprints_unavailable` | the footprint asset could not be read |
| `no_buildings` | no footprints in the inundated area |
| `failed` | processing error; the message is stored, never shown as safe |

## Aggregation

- District = FAO GAUL level 2, from counts (not averaged percentages).
- Damage density = (destroyed + partial) / assessed × 100.
- Damage index = (destroyed + 0.5 × partial) / assessed × 100. This is the
  value that feeds the risk and alert engines.
- Tehsil: **unavailable**. The project has no tehsil boundaries; the API
  returns `tehsil: null` and a note.
- Population: **unavailable**. No population source is ingested; the API
  returns "Population estimate unavailable".

## Data sources

| Input | Source | Config |
|---|---|---|
| SAR | `COPERNICUS/S1_GRD` via the existing registry entry | — |
| Footprints | `projects/sat-io/open-datasets/MSBuildings/Pakistan` (default) | `BUILDING_FOOTPRINTS_ASSET`, `BUILDING_FOOTPRINTS_SOURCE` |
| Boundaries | FAO GAUL level 2 (existing regions) | — |

The footprint asset path has not been verified yet. Run `building-sources` to
list what exists. VIDA combined (`…/VIDA_COMBINED/PAK`) is an alternative. A
wrong path gives `footprints_unavailable`, never an empty "safe" result.

## API (`/api/v1/intelligence/damage/buildings`)

| Method | Path | Notes |
|---|---|---|
| GET | `/summary` | totals and per-district breakdown from the latest classified run per district |
| GET | `/districts` | district rows; `province` filter |
| GET | `/tehsils` | counts grouped by tehsil for one district (`region_id`); tehsil is `null` until boundaries exist, with the note |
| GET | `` | building list; `region_id`, `assessment_id`, repeatable `classification` |
| GET | `/geojson` | footprints as a FeatureCollection; `province`, `region_id`, `assessment_id`, `classification` |
| GET | `/assessments` | run history, including failed and no-data runs |
| GET | `/assessments/{id}/buildings/{building_id}` | building detail with windows and source |
| GET | `/status` | operators; runs by status, assessable extents, footprint config |
| POST | `/assess` | operators; repeatable `region_id`, or `event_id`, optional `extent_date`; one stored run per district |

The existing area-level `/intelligence/damage` endpoint is unchanged.

## Running it (Earth Engine credentials required)

    python -m app.ingestion.cli flood-extent --date 2026-08-30 --region 40308   # 9.3 first
    python -m app.ingestion.cli building-sources                                 # check footprint assets
    python -m app.ingestion.cli building-damage --region 40308
    python -m app.ingestion.cli building-damage --event GV-FLOOD-…               # every district of an event

You can also use GitHub Actions → **GEE daily ingestion** → mode
`building-damage` (`regions`, `event_id`, `end_date`). The local
`GEE_PRIVATE_KEY` is not valid, so runs go through Actions.

## Frontend

- District map (`/geovision#map`): the **Building damage** layer adds
  footprints coloured by class, class filter chips and an assessment picker,
  and zooms to the buildings. Clicking a footprint opens the building panel.
- Flood page: building damage summary (counts, density, population status,
  district breakdown).
- Reports: report type "Building damage".
- Admin → Data quality: building damage processing panel (run history,
  statuses, assessable extents).

State messages: "Processing building damage assessment...", "No building
damage assessment is available for this event.", "Suitable pre/post
Sentinel-1 observations are not available.", "Damage assessment could not be
completed."

## Limitations

- **Amplitude only.** GRD amplitude change is a proxy. Without SLC coherence
  it cannot separate structural collapse from debris, moisture or vegetation.
- **10 m pixels.** Small houses fall below 3 pixels and are reported as
  INSUFFICIENT_DATA. That is expected in rural Pakistan.
- **No spatial despeckle.** Smoothing would mix neighbouring buildings, so
  only the temporal median is used.
- **One pre/post pair** per run; results are not validated against field
  surveys.
