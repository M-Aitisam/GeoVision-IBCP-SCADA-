# Module 9.2 — Drought Index Computation

## Purpose

Turn stored satellite observations into one weekly **Drought Score (0–100)**
per district, classify it into five severity tiers, damp week-to-week flapping
with two-week hysteresis, persist it, and serve it over the API.

**A low score means severe drought.** Every component is scaled so that higher
means wetter or healthier.

Spatial unit: **district** (FAO GAUL 2015 level 2, 119 regions), the unit the
whole observation store is keyed by. The project has no tehsil boundaries,
so nothing here is labelled a tehsil. See `module-9.2-existing-schema.md`.

## Inputs

| Component | Source (stored) | Selection for score date D |
|---|---|---|
| NDVI | `gee_satellite_observations` `mod13q1/ndvi` (16-day, 250 m) | district's latest usable composite in [D − 32 d, D] |
| SPI | computed from `chirps/rainfall_mm` (daily) | 30-day total ending D, against the same calendar window in every prior year |
| LST anomaly | `mod11a2/lst_day_c` (8-day, °C) − `gv_metric_baselines` monthly mean | district's latest usable composite in [D − 16 d, D], minus that district's climatology for the composite's month |

"Usable" means `value IS NOT NULL` and `quality_status` is not `UNUSABLE`.
Each district gets its own latest observation through `DISTINCT ON`, never a
global latest.

### SPI method

No SPI existed in the repository, so Module 9.2 computes it (McKee et al.
1993), in `DroughtService.compute_spi`:

1. Accumulate CHIRPS daily rainfall over the 30 days ending D. **All 30 days
   must be present**; a partial sum would read as drought.
2. Build the reference set: the same calendar window in each earlier year,
   using only years whose window is also complete.
3. Require at least `DROUGHT_SPI_MIN_YEARS` (default 10) reference years.
4. Fit a gamma distribution to the non-zero totals (Thom 1958 MLE), and mix
   in the zero-rain probability: H(x) = q + (1 − q)·G(x).
5. SPI = Φ⁻¹(H(x)). For a zero current total, use the centre-of-mass
   H = (n₀ + 1) / (2(n + 1)) (Stagge et al. 2015).

The gamma CDF is implemented in-module (series and continued fraction). It is
unit-tested against closed forms, so no scipy dependency is added. WMO
guidance prefers 30+ years. The archive starts in 2016
(`GEE_HISTORICAL_START`), so 10 is the honest floor. Raise
`DROUGHT_SPI_MIN_YEARS` if the record is extended.

## Scaling

| Component | Formula | Anchors |
|---|---|---|
| NDVI | ((ndvi + 1) / 2) × 100 | −1→0, 0→50, 1→100 |
| SPI | ((spi + 3) / 6) × 100 | −3→0, 0→50, 3→100 |
| LST | ((MAX − anomaly) / (MAX − MIN)) × 100 | −5→100, 0→50, +5→0 |

Each result is clamped to 0–100. LST bounds are `DROUGHT_LST_ANOMALY_MIN_C` /
`_MAX_C` (−5 / +5 °C). Against the live baselines that is roughly the 5th–95th
percentile of real anomalies (p5 −5.3, p95 +5.0).

`None` in gives `None` out. Strings and booleans raise `TypeError`, and
NaN or infinity raise `ValueError`. Nothing is coerced.

## Weighting

    score = round(clamp(0.4 × NDVI_scaled + 0.4 × SPI_scaled + 0.2 × LST_scaled, 0, 100))

The weights are fixed, and the composite refuses to run with a missing
component.

## Severity

| Score | Tier |
|---|---|
| 80–100 | Normal |
| 60–79 | Watch |
| 40–59 | Moderate |
| 20–39 | Severe |
| 0–19 | Extreme |

## Hysteresis: two consecutive weeks

Scores live on a **weekly grid**: every score date is snapped to the Sunday
on or before it. "Consecutive" therefore means exactly 7 days apart. A job run
daily cannot turn two days into "two weeks".

For district R at week D, with P = R's most recent stored row before D:

1. raw = classify(score_D)
2. No P → final = raw.
3. raw == P.severity (P's final tier) → final = raw.
4. P.score_date == D − 7 **and** classify(P.drought_score) == raw → final = raw.
   The new tier has now held for two consecutive weeks.
5. Otherwise → final = P.severity (via `DroughtService.apply_hysteresis`).

P's raw tier is rebuilt from its stored numeric score, so no candidate-tier
column is needed. `drought_score` is always the raw score, and `severity` is
the post-hysteresis tier. The API returns both (`raw_severity` is derived).

| Week | Score | Raw | Final | Why |
|---|---|---|---|---|
| 1 | 85 | Normal | Normal | first score |
| 2 | 30 | Severe | Normal | one week only |
| 3 | 25 | Severe | **Severe** | Severe in weeks 2 and 3, 7 days apart |

A missing week breaks the run. Alternating tiers never change the final tier,
and two different non-Normal tiers in a row (Severe then Moderate) do not
combine into a change.

## Database

Table `drought_scores`, migration `0002_add_drought_scores.py`
(revision `0008_drought_scores`, down-revision `0007_gee_backfill`):

- `id` BigInteger PK; `region_id` → FK `gv_region_geometry_stats.region_id`
- `score_date`, `drought_score` (0–100, CHECK), `severity` (5 labels, CHECK),
  `previous_severity`
- `ndvi_scaled`, `spi_scaled`, `lst_scaled`
- provenance: `ndvi_value`, `ndvi_observation_date`, `spi_value`,
  `spi_reference_years`, `lst_anomaly_c`, `lst_observation_date`,
  `calculation_version` (`d1`)
- `created_at`, `updated_at`
- UNIQUE (`region_id`, `score_date`), which is the upsert key and the only
  index. Its btree serves both history lookups and "latest per district".

Re-running a week updates the existing row in place, keeping its id.

## API (mounted at `/api/v1/features/drought`)

| Method | Path | Auth | Returns |
|---|---|---|---|
| GET | `/` | signed-in | latest score per district; `?province=` filter (GAUL 2015 names, case-insensitive) |
| GET | `/{region_id}` | signed-in | latest score for one district, with inputs, `raw_severity` and provenance. 404 distinguishes "unknown region" from "no score yet" |
| POST | `/compute` | **admin** | runs the job (optional `?score_date=`), writes an audit-log row, returns the summary |

`GET /compute` returns 405, so it is never read as a region id. `region_id`
must match `^[A-Za-z0-9_.:-]{1,64}$` (else 422).

Summary shape:

```json
{"score_date": "2026-07-26", "region_type": "district",
 "regions_considered": 119, "regions_processed": 0, "regions_skipped": 119,
 "skipped_reasons": {"incomplete_rainfall_window": 119},
 "severity_counts": {}, "calculation_version": "d1"}
```

## Missing-data behaviour

A district missing any input is **skipped**, counted under a reason, and
logged at DEBUG. The reasons are `missing_ndvi`, `missing_lst`,
`missing_lst_baseline`, `incomplete_rainfall_window`,
`insufficient_spi_history`, `spi_distribution_not_fittable` and
`computation_error`. No value is zero-filled, mean-filled or carried forward,
and one bad district never aborts the others.

When no date is given, the score date is the newest week-ending Sunday that
all three datasets have reached, not "today".

## Execution

    cd packages/backend
    alembic upgrade head
    python -m app.services.features.drought_job                 # default week
    python -m app.services.features.drought_job --date 2026-07-26 -v
    python -m app.services.features.drought_job --region 40308

The job uses the app's single engine through `AsyncSessionLocal`, never
`get_db`. It commits once, and rolls back and re-raises on a database error.

## Testing

- `tests/test_drought.py` (pytest, no DB): scaling anchors and clamping,
  input validation, exact 40/40/20 weighting, all ten tier boundaries,
  gamma CDF against closed forms, SPI behaviour, every hysteresis scenario
  above, every skip reason, and API auth, routing and validation.
- `scripts/test_drought.py` (live DB): schema and constraint checks, runs the
  job twice, prints 5 real districts (with the real skip reason when
  unscored), and checks range, labels, stored rows and duplicates. Exit
  status 2 means the checks passed but fewer than 5 districts could be scored.

## Minimal inputs: scoring within the free tier

The full 2016–present CHIRPS + MOD13Q1 + MOD11A2 archive is ~690k rows
(~630 MB with indexes). That does not fit next to the Sentinel archive on the
Supabase free tier (500 MB), and the score does not need it. One command
fetches only what a few weeks of scores need, scores them, and prunes the
reference history again:

    python -m app.ingestion.cli drought-inputs --plan --until 2026-08-13  # offline: windows + size
    python -m app.ingestion.cli drought-inputs                           # fetch, score, prune
    python -m app.ingestion.cli drought-inputs --weeks 6 --keep-reference

Or from GitHub Actions: **GEE daily ingestion → Run workflow → mode
`drought-inputs`** (`end_date` becomes `--until`). That is where the Earth
Engine key lives.

For `--weeks W` scores ending at the newest week every source has published
(`app/services/features/drought_inputs.py`):

| Fetched | Window | Why | Kept after |
|---|---|---|---|
| MOD13Q1 | first score − 32 d … last score | NDVI input | yes |
| MOD11A2 | first score − 16 d … last score | LST input | yes |
| MOD11A2 | the same calendar months, each year since 2016 | rebuild that month's LST climatology | **pruned** |
| CHIRPS | 30 d before first score … last score, current year | SPI input | yes |
| CHIRPS | the same calendar window, each year since 2016 | SPI gamma-fit reference (≥ 10 years) | **pruned** |

Default 4 weeks: about **6.6 MB kept**, ~71 MB transiently during the run.
Every input that matters (raw NDVI/SPI/LST, scaled components, observation
dates, reference years) is stored on the `drought_scores` row, so the API, map
popup, district panel and trend chart need none of the pruned rows.

Safety rules the command keeps:

- All fetching goes through the existing `IngestionPipeline` in `test` mode,
  so the backfill cursors and the `gee_backfill_progress` queue are untouched.
- The daily job's resume watermark is restored afterwards (a 2016 window would
  otherwise pull it back and the next daily run would re-fetch a decade).
- Only windows that were **empty before the run** are pruned, so it can never
  delete archive data that was already stored.
- Weeks are scored oldest first, so two-week hysteresis has its context.

### Baselines are never shrunk

`persist_baselines` (Phase 9) now refuses to replace a stored baseline with
one built from fewer sample years. Fewer years on recompute means raw history
was pruned, not that the climate changed. Before this guard, the nightly
analytics cascade had already rebuilt the Feb–Dec `lst_day_c` climatology
from the two years then left in the store (2025–2026, `is_sufficient=false`),
which would have skipped every district with `missing_lst_baseline`.
`drought-inputs` rebuilds the months it needs from the fetched reference
years.

## Current data status (2026-10-04)

The CHIRPS, MOD13Q1 and MOD11A2 rows were deleted from
`gee_satellite_observations` after the 3 Oct backfill to fit the free tier
(3.98M row deletes recorded; the backfill ledger still says `completed`).
`drought_scores` is empty and the job reports "no NDVI, rainfall or LST
observations stored". Running `drought-inputs` once restores current scores
and a 4-week trend.
