# Sentinel-1 reduction check — 2026-09-21

Strategy B succeeded in live single-scene tests over the 119-district Pakistan
ROI. This supports keeping the GEE implementation; it does not guarantee every
historical scene or a complete seven-day chunk will finish within a workflow run.
No 10 m control was rerun, so these measurements are not a measured speedup ratio.

## Reduction path and change

`Extractor.build_collection` filters dates (exclusive end), ROI intersection,
instrument mode IW, and availability of VV. VH is optional. An initial metadata
request lists image IDs, timestamps and polarizations. Band specifications are
grouped by reducer, then Sentinel-1 is split into VV plus derived water fraction,
and VH for scenes that actually have VH. Each group uses a reduced configuration
so the VH request does not compute the water mask.

Batch size is the smaller of `4500 / region_count` and the dataset's cap (one
image for Sentinel-1). Preparation selects bands and computes `VV < -15` as a
float water mask. The combined reducer computes mean, min, max and pixel count.
`reduceRegions` processes the whole ROI, stamps image provenance, and the mapped
collections are flattened and retrieved through the existing retry wrapper.
Normalization applies physical unit conversions and constructs observations.

Previously the reduction scale was `spatial_resolution` (10 m). `DatasetConfig`
now has `reduce_scale`, defaulting to native resolution, with Sentinel-1 alone
set to 30 m. Both reduction groups use it. Native resolution stays 10 m in the
observation, and `acquisition_metadata.reduce_scale_m=30` records analysis scale.
Other datasets retain their previous analysis scales and metadata behavior.

`gee_client.py` owns authentication and retries, not reduction. Its 180-second
HTTP deadline is a client wait limit, not evidence of a universal 180-second
server computation limit. No retries or deadlines were changed. Batch cap one,
tileScale eight, five-second pacing, and seven-day automated backfill windows
remain unchanged (the separate general ingestion registry chunk remains 30 days).

## Live evidence

All runs used scale 30 m, tileScale eight and the production combined reducer.
Times measure reduction `getInfo()`, excluding authentication and ROI resolution.

| Scene / ROI | Group | Returned districts | Seconds |
| --- | --- | ---: | ---: |
| 2016-01-05 / Balochistan and Sindh | VV + water fraction | 47 | 10.49 |
| 2016-01-04 / all Pakistan | VV + water fraction | 119 | 15.34 |
| 2024-01-01 / all Pakistan | VV + water fraction | 119 | 15.52 |
| Same 2024 scene | VH | 119 | 15.67 |

119 returned features does not mean the satellite swath covers every district;
nonintersecting districts can have null statistics.

Historical full-ROI image: `S1A_IW_GRDH_1SSV_20160104T131108_20160104T131137_009345_00D834_DE50`.
Dual-polarization image: `S1A_IW_GRDH_1SDV_20240101T005946_20240101T010011_051906_064573_3933`.

The local default selects 47 districts. The deployed workflow passes empty
`GEE_ROI_PROVINCES` when its repository variable is absent, which selects all
119 Pakistan districts. `--all-country` reproduces that scope explicitly.

Prediction: 30 m is a viable fix based on these successful live tests. Strategies
C and A were not needed. Scale changes use Earth Engine image pyramids and
resampling; they do not promise exact 3-by-3 averaging or ninefold acceleration.
Water classification and statistics can change with scale, so retain the scale
metadata when comparing old and new observations or flood baselines.
Reference: https://developers.google.com/earth-engine/guides/scale

## Reproduce

From `packages/backend` (use `venv/Scripts/python.exe` on this Windows checkout):

```powershell
./venv/Scripts/python.exe -m app.ingestion.benchmark_sentinel1 --all-country
./venv/Scripts/python.exe -m app.ingestion.benchmark_sentinel1 --all-country --dual-pol --start 2024-01-01 --end 2024-01-08
./venv/Scripts/python.exe -m pytest tests/test_registry.py tests/test_extractor.py tests/test_backfill.py -q -p no:cacheprovider
```

The diagnostic is read-only and writes no observations. Unit tests work without
GEE and verify scale propagation for VV-only and dual-polarization scenes,
metadata, defaults and invalid scale rejection. All 68 passed. Actual server
performance cannot be established offline.

## Backfill operations performed

- Confirmed no queued or running automated backfill workflow before removal.
- Set repository variable `GEE_BACKFILL_DATASETS` to
  `chirps,mod13q1,mod11a2,sentinel2` so scheduled planning does not recreate S1.
- Transactionally backed up and removed 555 Sentinel-1 queue rows (551 pending,
  four left running by cancelled workflows) into `sentinel1_chunks_backup`.
  Observation data was not deleted.
- Dispatched the existing main-branch workflow with those four datasets:
  https://github.com/M-Aitisam/IBCP-SCADA/actions/runs/35572558862
- Pending at dispatch: CHIRPS 128, MOD11A2 128, MOD13Q1 64, Sentinel-2 385.
  Fifteen loop iterations are a maximum, not a guarantee of fifteen successes.
- CHIRPS coverage before dispatch: 2016 two months / 7,140 observations;
  2024 two months / 7,140; 2026 two months / 4,555.

The backfill was still running when inspected. Analytics should run after CHIRPS
coverage is verified; it has not been run as part of this change. A cutoff in
August 2026 cannot yield twelve months for 2026. Re-enable S1 planning only after
deploying this code, by adding `sentinel1` to `GEE_BACKFILL_DATASETS`; planning
will recreate its missing chunks. The backup retains the previous queue state.

## Review and publish commands

Changes are local on branch `aitisam`; the running workflow uses existing main.
From the repository root:

```powershell
git diff -- packages/backend/app/ingestion/registry.py packages/backend/app/ingestion/extractor.py
git add packages/backend/app/ingestion/registry.py packages/backend/app/ingestion/extractor.py packages/backend/app/ingestion/benchmark_sentinel1.py packages/backend/tests/test_registry.py packages/backend/tests/test_extractor.py packages/backend/docs/SENTINEL1_REDUCTION_CHECK.md
git commit -m "Reduce Sentinel-1 district statistics at 30 metres"
git push -u origin aitisam
```

Merge into the workflow branch before re-enabling Sentinel-1 backfill.
