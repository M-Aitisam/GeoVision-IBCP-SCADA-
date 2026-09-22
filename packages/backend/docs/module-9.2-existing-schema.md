# Module 9.2 — existing schema, as found

Written **before** any Module 9.2 code, from the repository and from read-only
queries against the live Supabase database on 2026-09-22. The task brief
describes the data conceptually (tehsils, an SPI table, an LST anomaly field);
this document records what actually exists, and every mapping decision that
follows from the difference.

## Summary of deviations from the brief

| Brief assumes | Repository actually has | Decision |
|---|---|---|
| `tehsils` table, UUID `tehsils.id` | **No tehsil table.** The ROI is FAO GAUL 2015 level 2, which for Pakistan is **district** (ADM2). 119 regions, string `region_id` (GAUL `ADM2_CODE`, e.g. `"40308"`). | Score per **district**. Column is `region_id String(64)`, FK to `gv_region_geometry_stats.region_id`, the only table with one row per region. The API uses `region_id`, not `tehsil_id`: labelling a district as a tehsil would misstate the spatial unit. |
| A stored SPI series | **No SPI anywhere.** `app/intelligence/hazards.py` explicitly declines to call a rainfall z-score "SPI". Only raw CHIRPS daily rainfall (`rainfall_mm`) is stored. | SPI is **computed** in Module 9.2 from stored CHIRPS rainfall (gamma fit, see `module-9.2-drought-index.md`). No ingestion change. |
| A stored LST anomaly field | Raw MODIS LST in °C per 8-day composite, plus monthly climatologies in `gv_metric_baselines`. `gv_derived_features.seasonal_anomaly` exists but is populated only for the latest reference dates. | Anomaly computed exactly as the project already defines it (`value − baseline.mean_value`, `analytics_service.compute_features`), from the raw composite and the stored monthly baseline. |
| UUID primary key | Derived analytics tables (`gv_*`) use `BigInteger` autoincrement; only `users` uses a string UUID. | `BigInteger` autoincrement, matching the `gv_*` convention. |
| Next migration is `0002` | Head is **`0007_gee_backfill`** (0001–0007 exist). | File is named `0002_add_drought_scores.py` as requested, but `revision = "0008_drought_scores"` and `down_revision = "0007_gee_backfill"`, so the chain stays linear. |

## 1. Where NDVI is stored

`gee_satellite_observations` (model `SatelliteObservation`,
`app/databases/timestampdb/models.py`), rows with:

- `dataset = 'mod13q1'`, `metric = 'ndvi'`: MODIS MOD13Q1 v061, 16-day composite, 250 m, scale factor 1e-4 already applied at ingestion, unit `index`, valid range −1…1.
- Coverage (live): 29,155 rows, 119 regions, 2016-01-01 → 2026-08-13, one composite every 16 days.

Sentinel-2 NDVI (`dataset='sentinel2'`) also exists but is per-scene, irregular and cloud-affected at district scale. The analytics cascade already standardises on `mod13q1` for NDVI (`FEATURE_METRICS` in `analytics_service.py`), and Module 9.2 follows it.

## 2. Where SPI is stored

Nowhere. The input is CHIRPS daily rainfall:

- `gee_satellite_observations`, `dataset = 'chirps'`, `metric = 'rainfall_mm'`: areal-mean daily depth in mm, 5.5 km native.
- Coverage (live) is **fragmentary**: 2016-01-01 → 2016-05-29, 2024-01-01 → 2024-02-29, 2026-06-01 → 2026-07-31 (with 2026-07-01 → 07-12 absent and 07-13 → 07-23 present for only 3 regions). The automated backfill queue (`gee_backfill_progress`) shows 125 CHIRPS chunks still `pending`.
- `gv_metric_baselines` for `rainfall_mm`: 714 rows, **0** `is_sufficient`, max 2 sample years.

Consequence: no district can currently get an SPI, because no 30-day calendar window has even two years of complete rainfall. The job skips those districts with an explicit reason rather than inventing a value.

## 3. Where LST / LST anomaly is stored

- Raw: `gee_satellite_observations`, `dataset = 'mod11a2'`, `metric = 'lst_day_c'`: MODIS MOD11A2 v061 8-day daytime LST, 0.02 K scale and K→°C already applied, **unit `celsius`**. Coverage: 58,429 rows, 119 regions, 2016-01-01 → 2026-08-29.
- Climatology: `gv_metric_baselines`, `metric='lst_day_c'`, `dataset='mod11a2'`, `period_type='month'`, `period_key=1..12`, `calculation_version='b1'`. 1,428 rows, all `is_sufficient`, up to 11 sample years.
- Anomaly convention (existing): `seasonal_anomaly = value − baseline.mean_value`, in °C.

**LST normalisation range.** The repository defines none. Measured over every stored `lst_day_c` observation against its monthly baseline (58,115 pairs): p1 −8.0 °C, **p5 −5.3 °C**, median 0.0 °C, **p95 +5.0 °C**, p99 +7.5 °C, mean baseline σ 2.3 °C. The brief's fallback of **−5 °C … +5 °C** therefore spans roughly the central 90 % of real anomalies (about ±2.2σ), so it is adopted. It is configurable as `DROUGHT_LST_ANOMALY_MIN_C` / `DROUGHT_LST_ANOMALY_MAX_C` in `app/core/config.py`.

## 4. How observations relate to a region

There is no foreign key. Each observation row carries `region_type` (`'district'`), `region_id` (GAUL ADM2 code as a string) and denormalised `province` and `district` names; `tehsil` is always NULL at this granularity.

`gv_region_geometry_stats` (model `RegionGeometryStats`, `app/databases/timestampdb/events.py`) has `region_id` as its **primary key**, plus `province`, `district`, area and centroid: 119 rows. It is written by upsert only (`event_service.py`), never delete-and-reinsert, so it is safe as a foreign-key target.

## 5. Observation date/time fields

- `observation_timestamp` (timestamptz): acquisition instant; part of the PK.
- `observation_date` (date): the acquisition date. For composites this is the composite's start date (`system:time_start`).
- `ingested_at`: DB write time, deliberately distinct.

## 6. Tehsil / province relationships

Region → province only, via `gv_region_geometry_stats.province` (and denormalised on observations). Live provinces: Balochistan 26, Federally Administered Tribal Areas 13, Islamabad 1, North-West Frontier 24, Punjab 34, Sindh 21. These are GAUL 2015 names, so "Khyber Pakhtunkhwa" appears as "North-West Frontier". There is no tehsil level.

## 7. Database session pattern

`app/db/database.py`: a single module-level `engine` (`create_async_engine`, asyncpg; pooled unless serverless or `DB_POOL_ENABLED=false`), `AsyncSessionLocal = async_sessionmaker(..., expire_on_commit=False)`, and `Base = declarative_base()`. `get_db()` is the FastAPI dependency and rolls back on error. Standalone jobs use `async with AsyncSessionLocal() as session:` directly (e.g. `app/ingestion/cli.py`). Models use SQLAlchemy 2.x `Mapped[...]` / `mapped_column`. Bulk writes use `sqlalchemy.dialects.postgresql.insert(...).on_conflict_do_update(constraint=...)`.

## 8. Admin authorisation pattern

`app/core/deps.py`: `get_current_user` (JWT bearer → active `User` row), `require_roles(*roles)`, `require_admin = require_roles("admin")`, `require_operator = require_roles("admin", "operator")`. State-changing endpoints also write an `AuditLog` row (`app/databases/timestampdb/intelligence.py`), as `/intelligence/run-cycle` does.

## 9. API conventions

- Routers are registered in `app/api/v1/api.py` with `api_router.include_router(module.router, prefix=..., tags=[...])`, and mounted at `/api/v1` in `app/main.py`.
- Read endpoints depend on `get_current_user`; mutating endpoints on `require_operator` / `require_admin`.
- Pydantic models are declared **inline in the endpoint module** (there is no `schemas/` package).
- 404 is `HTTPException(status_code=404, detail="...")`.
- `region_id` path parameters are plain strings (GAUL codes), not UUIDs.

## 10. Alembic revision / head

Chain: `0001_initial → 0002_timestampdb → 0003_ingestion_locks → 0004_region_geometry → 0005_intelligence → 0006_events → 0007_gee_backfill`. Live `alembic_version` = **`0007_gee_backfill`**. `migrations/env.py` imports `app.db.models` and the timestampdb models onto the shared `Base.metadata`.
