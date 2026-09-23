# Modules 3, 5 and 6 — flood detection, building damage, multi-hazard risk

Implemented 2026-09-23 on top of the existing GEE pipeline, observation store
and analytics cascade. Nothing here is a second pipeline, a second database or
a second alert system.

## What already existed, and was extended rather than rebuilt

| Piece | Where | State before |
|---|---|---|
| Sentinel-1 ingestion, −15 dB open-water mask | `ingestion/registry.py`, `ingestion/extractor.py` | Working |
| Flood severity from baseline-differenced water fraction | `intelligence/flood.py` | Working, 5 bands |
| Flood as a cascade stage and an alert source | `intelligence/orchestrator.py`, `intelligence/alerts.py` | Working |
| Multi-hazard fusion, renormalising around missing components | `intelligence/hazards.py` | Working |
| Risk index dashboard | `app/geovision/risk-index/` | Working |

## Decisions that differ from the brief, and why

| Brief | Implemented | Why |
|---|---|---|
| Tehsil-level aggregation | **District** (FAO GAUL L2, 119 regions) | `gv_region_geometry_stats.region_type` is `district` for all 119 rows. No tehsil boundaries exist in any table, GeoJSON or GEE asset this project uses. Every label on screen says District. |
| SRTM DEM as an ingested dataset | SRTM used as a **terrain mask inside the water mask**, not ingested | Terrain does not change on an ingestion cadence. `USGS/SRTMGL1_003` slope is computed server-side per request; a `copernicus_dem` dataset already sits disabled in the registry and adding a second DEM series would duplicate it. |
| Per-building damage classification with counts | **Area-level damage index** over built-up surface | The project ingests Sentinel-1 **GRD** (amplitude). Building damage assessment uses InSAR **coherence** change from SLC products. At 10 m a typical house is 1–2 looks, where speckle has a standard deviation comparable to the signal. Aggregated over a district the same looks average into a usable statistic; per building they do not. |
| Affected population estimate | **Explicitly unavailable, with the reason** | No population raster (WorldPop, GHS-POP, GPWv4) is ingested. The payload returns `affected_population: null` and names the dependency rather than inventing a number. |
| Risk bands | Changed from 75/50/25 to **80/60/40** | The brief specifies these boundaries exactly. `RISK_BANDS` is the single definition; the alert severity map, the ranking table and the API vocabulary all classify from it. |

## Module 3 — flood detection

**Already working:** −15 dB VV threshold applied inside Earth Engine at
ingestion, reduced to a water fraction per district, differenced against that
district's own seasonal baseline, classified NONE/MINOR/MODERATE/MAJOR/SEVERE,
written to `gv_hazard_scores` under `hazard='flood'`, and alerted on through the
existing engine with flood's own severity mapping.

**Added:**

- **Terrain false-positive removal.** The water mask now also requires SRTM
  slope below 5°. Radar shadow behind a ridge and smooth dry rock are dark in VV
  and hold no standing water; the Indus floodplain is far flatter than 5°, so
  the filter removes that whole class of false positive without excluding any
  floodplain. Configured per derived metric as `max_slope_degrees`, not
  hardcoded. Tests: `tests/test_flood_terrain_mask.py`.
- **Flood extent as GeoJSON.** `services/flood_extent.py` vectorises the *same*
  mask (`reduceToVectors` at 100 m, simplified to 200 m, capped at 400 polygons
  per district) and stores it in the new `gv_flood_extent` table. One definition
  of "water" used by both paths, so an extent polygon cannot disagree with the
  score drawn over it.
  - The composite is the **minimum** across the window, not the mean: water is
    the dark extreme, and a mean over one flooded pass and three dry ones would
    average the flood away.
  - Vectorising is opt-in (`POST /intelligence/flood/extent`, operators only)
    because it is materially more expensive per scene than reducing to a mean,
    and drawing polygons for 119 unflooded districts nightly would spend quota
    to show nothing.
  - `water_area_km2` is all standing water; `new_water_area_km2` is the part
    above baseline. The two are kept apart rather than conflated.
- **Progression** was already implemented in `flood.progression()`.

## Module 5 — building damage

New: `intelligence/damage.py`, `services/built_up.py`, and a
`building_damage` stage in the cascade.

    change_db    = post_event_vv_db − pre_event_vv_db
    damage_index = 0–100, scaled from |change_db| between 3 dB and 8 dB
    damaged_area = damage_index/100 × built_up_area_km2

The **absolute** value is deliberate: damage moves backscatter both ways — rubble
scatters diffusely and can brighten, loss of the wall-ground double bounce
darkens — and signing the change would cancel one against the other across a
district.

Classification, applied to the index and configurable via `DamageParameters`:

| Index | Class |
|---|---|
| > 50 | Destroyed-equivalent |
| 25–50 | Partial damage |
| < 25 | Safe |

**Built-up surface** comes from GHSL `GHS_BUILT_S` (m² per 100 m cell ÷ 10 000 =
fraction), stored on `gv_region_geometry_stats` beside `area_km2`. It is a static
property published at five-year epochs, so it is refreshed on demand
(`POST /intelligence/built-up/sync`) rather than on the ingestion cadence. A
district with no stored built-up fraction is **not assessed**.

Every payload carries `unit_of_assessment: "area"`, a `limitations` array, and
explicit nulls with reasons for `building_counts` and `affected_population`.
An unassessable district is `UNKNOWN`/`INSUFFICIENT_DATA`, never `SAFE`.

## Module 6 — multi-hazard risk index

- `RISK_BANDS` is now 80/60/40 as specified.
- `RECOMMENDED_ACTIONS` maps each band to its action, returned on every risk
  result as `recommended_action` and on the hazards list as a `classification`
  block with the bands, their ranges and the weights. The frontend reads that
  instead of restating the wording; `severity.ts` keeps a mirrored constant only
  as a fallback for a cached response, and a test asserts the two are identical.
- `INSUFFICIENT_DATA` gets **no** action. "Standard monitoring protocols" for a
  district nobody assessed would present a gap in coverage as an all-clear.
- `MULTI_HAZARD_WEIGHTS_WITH_DAMAGE` adds damage as a fifth component
  (drought 0.30, flood 0.25, damage 0.20, crop 0.15, heat 0.10) and is offered
  as an explicit alternative rather than folded into the default: damage is an
  impact measured after an event, and including it every cycle would drag the
  index down for months after a flood, long after the hazard had passed.
  **No weight here is from a published study.** They are a documented,
  configurable starting point, echoed back in the API response.

## Endpoints

Reusing what existed — `GET /intelligence/hazards?hazard=flood|building_damage|multi_hazard`
already serves per-district scores, and `GET /intelligence/hazards/{region_id}`
the components. New, because nothing served them:

| Endpoint | Method | Auth | Purpose |
|---|---|---|---|
| `/intelligence/flood/extent` | GET | user | Flood water polygons as GeoJSON, with provenance |
| `/intelligence/flood/extent` | POST | operator | Vectorise extents for districts this cycle flagged |
| `/intelligence/damage` | GET | user | Damage per district plus area totals and the unavailable-reason fields |
| `/intelligence/built-up/sync` | POST | operator | Refresh built-up surface from GHSL |

Both POSTs write `gv_audit_logs`. Earth Engine failure is a 503, not a 500.

## Database

Migration `0011_flood_extent_and_built_up`, additive only:

- **New** `gv_flood_extent` — GeoJSON per (region, observation date), unique on
  that pair so a re-run replaces rather than appends. There is no PostGIS on this
  database, so geometry is JSONB exactly as every other boundary is stored.
- **New columns** on `gv_region_geometry_stats`: `built_up_fraction`,
  `built_up_area_km2`, `built_up_source`, `built_up_epoch`.

Damage scores go into the existing `gv_hazard_scores` under
`hazard='building_damage'`, following the pattern flood already set, so the
ranking table, the fused index and the alert engine read damage with no special
case anywhere downstream.

## Genuine limitations

1. **Sentinel-1 coverage is 5 districts, 10 dates (2026-07-30 → 08-16), ~70%
   null**, and only 3 districts have a `water_fraction` baseline. Flood extent
   and damage are correct but cannot be demonstrated at national scale until the
   backfill runs. Its registry status is `failing`.
2. **Building counts require footprints.** Google Open Buildings v3 covers
   Pakistan and is available in GEE; nothing is ingested yet.
3. **Affected population requires a population raster.** None is ingested.
4. **GRD amplitude is a weaker damage proxy than InSAR coherence.** Moving to
   SLC would be a genuine pipeline change, not a parameter change.
5. **The two GEE-dependent operations have not been run against live Earth
   Engine.** `packages/backend/.env` points `GEE_PRIVATE_KEY` at a path that
   does not exist on this machine; the real credential is a GitHub Actions
   secret (`GEE_PRIVATE_KEY_BASE64`), so `POST /intelligence/built-up/sync` and
   `POST /intelligence/flood/extent` return 503 locally with that exact reason.
   Their logic is unit-tested and their failure path is verified; the GEE calls
   themselves — the GHSL reduction and `reduceToVectors` — have not executed.
   Until the built-up sync runs, damage assessment returns
   INSUFFICIENT_DATA for every district, which is the correct behaviour rather
   than a placeholder number.
