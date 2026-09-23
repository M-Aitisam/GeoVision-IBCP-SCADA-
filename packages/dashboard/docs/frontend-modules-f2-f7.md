# GeoVision AI: frontend modules F2–F7

Every screen reads the backend APIs listed here. No screen uses hardcoded or mock
production data. Where the backend has nothing to serve, the screen says so and
gives the reason.

## Decisions that differ from the specification

| Specification | Implemented | Why |
|---|---|---|
| Google Maps | **Leaflet** (react-leaflet, keyless Esri basemap), via one shared `ChoroplethMap` | Leaflet is already the project's map library, and no Google Maps key exists in any environment. A second map library would duplicate all the map code. Zoom, pan, boundary overlays, click-for-details and layers all work. |
| Tehsil | **District** (FAO GAUL level 2, 119 regions) | The data holds no tehsil boundaries or observations. Component filenames keep "Tehsil" as the specification asked, but everything on screen says District. There is no tehsil selector, because it would promise data that does not exist. |
| Alert priority Critical/High/Medium/Low | The backend's own severities: **Critical / Warning / Advisory / Watch** | The specification says to map to the backend schema instead of forcing its labels. |
| Map layer / details "LST" | **Raw daytime LST (°C)** on the map and trend chart. The **LST anomaly** is shown only where Module 9.2 stores it. | Every label says which one it is. Neither is ever labelled as the other. |

## One severity scale

`src/lib/severity.ts` defines one colour ramp (green → yellow → orange → red →
deep red, and grey for no data). Each label has exactly one colour everywhere:
map, legend, badges, tables, alerts, risk and PDF.

| Colour | Labels |
|---|---|
| Green | Normal, Low |
| Yellow | Watch, Medium |
| Orange | Moderate, Advisory |
| Red | Severe, High, Warning |
| Deep red | Extreme, Critical |
| Grey | Anything unknown or `INSUFFICIENT_DATA` (never green) |

**Two score directions exist, and screens always state which one they show:**

- **Module 9.2 drought score:** 0–100, where higher is healthier.
- **Intelligence hazard and risk scores:** 0–100, where higher is more severe.

## Modules and the endpoints they use

| Module | Route | Endpoints |
|---|---|---|
| F2 District map | `/geovision` → "District map" tab (also `/geovision#map`) | `GET /geovision/regions/geometry`, `GET /features/drought/`, `GET /features/drought/{id}`, `GET /geovision/regions?range=3m`, `GET /geovision/region/{id}`, `GET /intelligence/hazards` for `flood`, `heat_stress` and `multi_hazard` |
| F3 Alert Center | `/geovision/alerts` | `GET /intelligence/alerts` (`status`, `severity`, `hazard`, `limit`), `POST /intelligence/alerts/{id}/acknowledge`, `POST /field/alerts/{id}/transition`, `GET /field/alerts/{id}/history`, `GET /intelligence/hazards/{id}`, `GET`/`PUT /notifications/subscription` |
| F4 Trends | `/geovision/trends` (`?region=`) | `GET /geovision/trends` (NDVI, LST, rainfall), `GET /features/drought/{id}/history` (drought score, SPI), `GET /geovision/regions/hierarchy` |
| F5 Risk index | `/geovision/risk-index` | `GET /intelligence/hazards` for `multi_hazard`, `drought`, `flood`, `heat_stress` and `crop_stress`, plus geometry |
| F6 Reports | `/geovision/reports` (`?region=&type=district`) | All of the above; the PDF is generated in the browser |
| F7 Admin | `/admin` (operator and admin roles) | `GET /auth/users`, `POST /auth/users`, `PUT /auth/users/{id}/role`, `PUT /auth/users/{id}/status`, `GET /intelligence/audit-logs`, `GET /ingestion/status`, `POST /ingestion/run`, `POST /intelligence/run-cycle`, `POST /features/drought/compute`, `GET /ml/model/info`, `POST /ml/retrain`, `GET /notifications/status`, `GET`/`PUT /notifications/subscription` |

### Backend endpoints added for these modules (additive, read-only, tested)

- `GET /features/drought/{region_id}/history`: the weekly score series (the trend and SPI charts need it).
- `GET /features/drought/` list items now also carry `ndvi_value`, `spi_value` and `lst_anomaly_c` (the map's SPI layer needs them).
- `GET /auth/users` (admin only): the user list for role management. It returns the same public fields as `/me`, never a password hash.

## Not implemented because the backend has no support (and nothing is faked)

| Feature | What is shown | What is needed |
|---|---|---|
| Alert filters by province, district, date range or acknowledged state | Not offered | Query parameters on `GET /intelligence/alerts` (filtering one page in the browser would hide matches beyond it) |
| Actual vs predicted drought series | Actual only, with a note | A stored prediction series (`gv_predictions` is empty; `/ml/predict` is a single on-demand call) |
| Scheduled reports | Notice in the report builder | A report scheduler and delivery endpoint |
| Alert threshold settings | Shown read-only on `/admin/alerts`, each with the constant and file that owns it | A settings table and an endpoint; they are module-level constants in `app/intelligence/alerts.py` today |
| Password reset | Not offered on `/admin/users` | A reset endpoint; there is none, so a forgotten password needs a new account |
| Backfill trigger | Deliberately omitted | Backfills run for hours and spend GEE quota; they are started from the CLI or backfill queue |

## Section 9.7 — alert notifications (2026-09-23)

The subscription panel is no longer a placeholder. It reads and writes
`GET`/`PUT /notifications/subscription`, and delivery is a stage of the analytics
cascade (`app/services/notifications/`).

What it will and will not claim:

| Situation | What the panel shows |
|---|---|
| Channel configured on the server | "Available" beside the checkbox |
| No `SENDGRID_API_KEY` / FCM credentials | "Not configured", the missing variable named, and a note that deliveries will be recorded as skipped rather than sent |
| Push enabled with no registered device | Saved, with a warning that there is nowhere to send to |
| No alert type selected | "No alert type selected, so nothing will be delivered" — an empty filter means none, not all |
| Save fails | An error toast; never "Saved" |

Preferences are **opt-in**: a user who has never saved any receives nothing, and
the panel says so.

**Mobile push has no client in this repository.** There is no Flutter project
here (no `pubspec.yaml` anywhere), so `POST /notifications/devices` is the
registration point a mobile client would call, and the server-side send path is
complete and tested against a stubbed FCM transport. Nothing claims a device has
been reached.

Alert types now include **Drought forecast** (`drought_forecast`), the
ML-predicted escalation hazard. It is a separate hazard key from `drought` so a
current-state alert and a two-week-ahead one can be open at once, and it can be
unsubscribed from separately.

## Real-data integration pass (2026-09-22)

Every screen now opens on data that exists instead of an empty index:

| Screen | Opens on | Why |
|---|---|---|
| District map | First layer with data (NDVI today). New **Rainfall** and **Heat stress** layers. Fits the view to the districts. | The drought and SPI layers are empty until SPI can be computed. |
| Risk index | Tabs for Multi-hazard, Drought, Flood, Heat stress and Crop stress, each with a count of scored districts. Opens on multi-hazard if it has scores, otherwise on the first hazard that does (heat stress today), and says why. | A composite index needs at least 2 scored hazards per district. |
| Trends | NDVI. New **Rainfall** tab (CHIRPS weekly sum; gaps are missing data, not dry spells). | NDVI has a continuous 2016–2026 record. |
| Reports | First available type. New **Vegetation & climate conditions** report (latest NDVI, LST and rainfall for all districts) and **Heat stress** report. | The drought, flood and risk reports have no scores yet. |

Other fixes made in the same pass:

- **`/intelligence/hazards` took about 110 s and timed out.** Its region-name lookup ran `DISTINCT ON` over all ~940k observations. It now reads the 119-row `gv_region_geometry_stats` registry, whose names match the observations exactly (verified), and falls back to the old query only while the registry is empty. The response is byte-identical and returns in about 2.4 s. The same fix was applied in `event_service._region_geography`. Tests: `tests/test_region_geography.py`.
- **Basemap:** CARTO now watermarks keyless tiles with "API KEY REQUIRED". Both maps use keyless Esri Canvas tiles (light or dark, following the theme) through `components/map/Basemap.tsx`.
- **Oversized text:** `cn()` (tailwind-merge) did not know the custom `text-label`, `text-caption` and `text-micro` sizes. It took them for colours and dropped them whenever a text colour followed, so those elements fell back to 16px. `lib/cn.ts` now registers the custom scale.
- **80% density:** inside `AppShell` (`.gv-app`), the root font size is 80% (`tokens.css`). Everything sized in rem scales with it. `micro`, `caption`, `label`, `xs` and `sm` have pixel floors in `tailwind.config.js`, so they stay legible. The landing page is unchanged.
- **Map popups and tooltips** follow the theme (they were white cards with light text in dark mode). Flood levels (`NONE`..`SEVERE`, from `flood.py`) are on the severity ramp. Metric counts print as `938,650` and `6`, not `938650` and `6.00`.

## F7 user administration (2026-09-23)

`/admin/users` is no longer read-plus-role-change. Three backend gaps were
closed, all additive and all admin-only:

| Action | Endpoint | Audited as |
|---|---|---|
| Create an account with a role | `POST /auth/users` | `user.created` |
| Enable or disable an account | `PUT /auth/users/{id}/status` | `user.status_change` |
| Change a role or team | `PUT /auth/users/{id}/role` (existing) | `user.role_change` |

Everything an administrator can do to an account now leaves a row in
`gv_audit_logs`, readable on `/admin/audit-logs`.

Two things the server refuses, so the UI does not have to be trusted to: an
administrator disabling their own account, and disabling the last active
administrator. The Disable button for your own row is disabled and says why,
but the 400 is what actually enforces it.

`users.last_login_at` (migration `0010_user_last_login`) is written on
successful sign-in only, shown as "Last sign-in", and counted as "Never signed
in" on the summary row. **The migration has to be applied before this code is
deployed** — the column is in the model, so authentication queries fail without
it.

Filters on `/admin/users` and `/admin/audit-logs` are mirrored into the query
string (`?q=&role=&status=`, `?actor=&action=&since=&until=`) through
`lib/urlState.ts`, which uses `history.replaceState` rather than
`useSearchParams`: the static export requires a Suspense boundary around the
latter, and Back should leave the page rather than replay every keystroke.

## Current live-data state (read-only check, 2026-09-22)

- Module 9.2 drought scores: **0**. CHIRPS covers only 2016 (150 days), 2024 (60 days) and 2026 (49 days). SPI needs at least 10 years for the same 30-day window, so SPI, and therefore drought scores, cannot be computed until the backfill fills 2017–2025.
- Multi-hazard, drought and crop-stress hazards: all 119 districts are `INSUFFICIENT_DATA`. Flood: 3 districts assessed, none scored. Alerts: 0.
- **Real now:** heat-stress scores (119 districts: 27 Normal, 63 Watch, 29 Moderate), NDVI, LST, 90-day rainfall totals, vegetation status and crop condition.
- **One account holds the admin role**, created 2026-09-23 with
  `packages/backend/scripts/create_admin.py`; the other 7 are `user`. The first
  admin cannot be made through the API — `POST /auth/register` always assigns
  `user` and `PUT /auth/users/{id}/role` is itself `require_admin` — so that
  script is the supported bootstrap. It hashes with the same
  `app.core.security.get_password_hash` the register endpoint uses and records a
  `user.created` / `user.role_change` row in `gv_audit_logs`, so the first grant
  of admin is not the one privilege change with no trail. Run it with
  `ADMIN_PASSWORD` set, or let it prompt; it never defaults or prints a password.

## PDF

`@react-pdf/renderer` loads only when "Generate PDF" is clicked; it is a separate
687 kB chunk. The preview and the PDF render the same `ReportData` from
`src/lib/reportData.ts`, so their numbers cannot differ. The map is drawn as
vector paths from the backend boundaries (`src/lib/geoPath.ts`), not as a
screenshot. `ReportDocument.test.tsx` renders a real PDF in CI. Set
`REPORT_PDF_OUT=path.pdf` to save a copy for inspection.
