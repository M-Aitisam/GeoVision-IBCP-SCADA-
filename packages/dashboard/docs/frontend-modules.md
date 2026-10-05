# Frontend modules F2–F7

One entry per module: what it is, where it lives, what it calls, and what it
cannot do. Companion documents:

* `frontend-modules-f2-f7.md` — the design decisions behind these screens
  (why Leaflet not Google Maps, why district not tehsil, the one severity scale)
  and the live-data state of each layer.
* `backend-api-gaps.md` — every capability a screen would need and the backend
  does not serve.
* `../../backend/docs/ALERT_ENGINE.md` — the alert rules F3 renders.

**Two conventions hold everywhere and are worth stating once.**

*Nothing is fabricated.* No screen contains a hardcoded score, count or metric.
Where the backend has nothing, the screen says so and names what is missing.

*The backend is authoritative for every number.* Drought scores, hazard levels,
risk scores, flood extent, alert state and model metrics are computed by the
analytics cascade and stored. These screens render them. They compute only
presentation: orderings, counts, colour mapping, client-side filtering of
complete sets.

---

## Shared infrastructure

```
component → hook (React Query) → service (typed client) → axios → FastAPI
```

| Concern | Where | Note |
|---|---|---|
| HTTP client | `src/utils/axios.ts` | One instance. Attaches the bearer token, normalises errors through `apiErrorMessage`. |
| Typed clients | `src/services/api/geovisionApi.ts`, `operationsApi.ts` | `geovisionApi`, `intelligenceApi`, `eventsApi`, `droughtApi`, `alertOpsApi`, `adminApi`, `notificationsApi`. Every type mirrors a response read from the backend source. |
| Data hooks | `src/hooks/useGeovision.ts`, `useGeovisionData.ts`, `useOperations.ts` | React Query v5. All keys under one `'geovision'` root, so one invalidation refreshes everything operational. |
| Auth | `src/context/AuthContext.tsx`, `components/shared/ProtectedRoute.tsx` | `output: 'export'` rules out Next middleware, so the route gate is client-side. It is a UX guard; the API authorises every request independently. |
| Role checks | `src/lib/roles.ts` | `canOperate`, `isAdmin`. Mirrors `require_operator` / `require_admin`. Decides what to *show*, never what is *allowed*. |
| Navigation | `src/components/shell/navigation.ts` | One definition for the sidebar, the mobile drawer and the admin tab strip. `ADMIN_ITEMS` is exported for the last of these. |
| Severity scale | `src/lib/severity.ts` | One colour ramp for map, legend, badges, tables, alerts, risk and PDF. Unknown is grey, never green. |
| Dates | `src/lib/dateRange.ts` | `formatDay`, `formatDateTime`. The only two date formatters; timestamps are UTC from the backend and rendered in the viewer's zone. |
| CSV | `src/lib/csv.ts` | RFC 4180 escaping, formula-prefix neutralisation, UTF-8 BOM for Excel. |
| UI kit | `src/components/ui/` | `Panel`, `Button`, `Field`, `Select`, `Modal`, `ConfirmDialog`, `SeverityBadge`, `SortableTable`, `Metric`, `Toast`, and the `PanelLoading` / `EmptyState` / `ErrorState` / `NoDataState` set. |

---

## F2 — District map

**Purpose.** Answer "where is it bad right now" on one screen.

**Route.** `/geovision` (the "District map" tab, also `/geovision#map`).

**Components.** `app/geovision/page.tsx`, `components/TehsilMap.tsx`,
`TehsilDetailsPanel.tsx`, `TehsilPopup.tsx`, `LayerSwitcher.tsx`,
`SeverityLegend.tsx`, and the shared `components/map/ChoroplethMap.tsx` +
`Basemap.tsx`. Leaflet via react-leaflet, keyless Esri tiles that follow the
theme.

**APIs.** `GET /geovision/regions/geometry`, `GET /features/drought/`,
`GET /features/drought/{id}`, `GET /geovision/regions?range=`,
`GET /geovision/region/{id}`, `GET /intelligence/hazards` (flood, heat stress,
multi-hazard).

**State.** Selected region and active layer in `store/geovisionFilters.ts`
(zustand). Geometry is cached by React Query — a 620 KB GeoJSON is fetched once.

**Layers.** NDVI, LST, rainfall, heat stress, drought score, SPI, flood,
multi-hazard risk. Opens on the first layer that has data and says which, rather
than opening on an empty index.

**Permissions.** Any signed-in user.

**Performance.** Geometry is fetched once and memoised; `ChoroplethMapLazy`
defers Leaflet out of the initial bundle; the choropleth restyles existing layers
on a value change instead of rebuilding polygons.

**Limitations.** District, not tehsil — FAO GAUL level 2 is the finest boundary
the observation store has. Drought and SPI layers are empty until SPI can be
computed (needs ~10 years of CHIRPS; the archive currently has gaps).

---

## F3 — Alert Center

**Purpose.** Turn stored alerts into something an operator works through, and
record what they did.

**Route.** `/geovision/alerts`. Accepts `?status=`, `?severity=`, `?hazard=` so
other screens can link in pre-filtered.

**Components.** `app/geovision/alerts/page.tsx`, `AlertCard.tsx`,
`AlertDetails.tsx`, `AlertFilters.tsx`, `AlertSubscription.tsx`.

**APIs.** `GET /intelligence/alerts`,
`POST /intelligence/alerts/{id}/acknowledge`,
`POST /field/alerts/{id}/transition`, `GET /field/alerts/{id}/history`,
`GET /intelligence/hazards/{id}`,
`GET`/`PUT /notifications/subscription`.

**Filters.** Status, severity, alert type — exactly what the endpoint accepts.
Paging is the endpoint's `limit` via "Load more", ceiling 500.

**Permissions.** Reading: any signed-in user. Acknowledging and lifecycle
transitions: operator or admin, enforced server-side and reflected in the UI.

**Alert types.** Drought, flood, heat stress, crop stress, multi-hazard risk and
**drought forecast** (the ML-predicted escalation, a separate hazard key so a
current-state alert and a two-week-ahead one can be open at once).

**Notifications.** The subscription panel is live: channels, minimum severity and
alert types, written to `gv_alert_subscriptions`. It reports what the server
*cannot* do — a channel with no credentials shows "Not configured" and names the
missing environment variable, and saving returns the limitation rather than a
bare success.

**Limitations.** No province/district/date/acknowledged filter and no
user-chosen sort order: the endpoint has no parameter for either, and doing it in
the browser would reorder or filter one page while appearing to act on the whole
set. Both are logged in `backend-api-gaps.md`. Mobile push has no client in this
repository.

---

## F4 — Trend analytics

**Purpose.** Show how a district got to its current state.

**Route.** `/geovision/trends`, `?region=<id>` to open on a district.

**Components.** `app/geovision/trends/page.tsx`, `DateRangeSelector.tsx`,
`ChartFrame.tsx`, and one chart per metric: `NDVIChart`, `LSTChart`,
`RainfallChart`, `SPIChart`, `DroughtScoreChart`, `ObservationChart`,
`ComparisonChart`. Recharts.

**APIs.** `GET /geovision/trends` (NDVI, LST, rainfall),
`GET /features/drought/{id}/history` (drought score, SPI),
`GET /geovision/regions/hierarchy`.

**Filters.** Province → district, metric tab, date range (presets or custom,
validated so the start cannot follow the end and neither can be in the future).

**Permissions.** Any signed-in user.

**Export.** PNG per chart via `lib/chartExport.ts`.

**Limitations.** **Actual series only.** There is no predicted series to draw:
`gv_predictions` is empty and `/ml/predict/drought` is a single on-demand call
that stores nothing. The page says so rather than plotting a forecast assembled
client-side. Rainfall gaps are missing data, not dry spells, and are labelled as
such.

---

## F5 — Multi-hazard risk index

**Purpose.** Rank districts by combined hazard so attention goes to the worst
first.

**Route.** `/geovision/risk-index`. Accepts `?hazard=` and `?region=`.

**Components.** `app/geovision/risk-index/page.tsx`, `RiskMap.tsx`,
`RiskTable.tsx`, `RiskDistributionChart.tsx`, `HighRiskTehsilList.tsx`,
`RiskDrivers.tsx`, `RiskActions.tsx`; logic in `lib/riskIndex.ts`.

**APIs.** `GET /intelligence/hazards` for `multi_hazard`, `drought`, `flood`,
`heat_stress`, `crop_stress`, plus `GET /geovision/regions/geometry`.

**Permissions.** Any signed-in user.

**Scores are the backend's.** `lib/riskIndex.ts` builds rows, counts, orderings
and the distribution. It does not compute a risk score. Bands come from the
backend's `level`, never re-derived from a threshold in the browser, so the
recommended action is always keyed to the backend's decision.

**Limitations.** A composite needs at least two scored hazards per district. When
multi-hazard has none, the page opens on the first hazard that does and explains
why rather than showing an empty table. The backend's risk bands are 75/50/25;
the proposal says 80/60/40 — the backend is authoritative and the difference is
recorded in `frontend-modules-f2-f7.md`.

---

## F6 — Reports

**Purpose.** Produce a shareable PDF from exactly what the dashboard shows.

**Route.** `/geovision/reports`, `?region=&type=district`.

**Components.** `app/geovision/reports/page.tsx`, `ReportConfig.tsx`,
`ReportTemplates.tsx`, `ReportPreview.tsx`, `ReportDocument.tsx`,
`ReportExport.tsx`; data assembly in `lib/reportData.ts`.
`@react-pdf/renderer`.

**Flow.** Configure → preview → generate → download.

**APIs.** The same endpoints the screens use. No report-specific endpoint, and no
second calculation: `lib/reportData.ts` reads the same hooks, so a figure in the
PDF and the same figure on screen cannot disagree.

**Permissions.** Any signed-in user.

**Limitations.** No scheduled or emailed reports (no schedule table or worker —
see `backend-api-gaps.md`). Report types whose data is empty are not offered,
rather than generating a PDF full of dashes.

---

## F7 — Admin

**Purpose.** Operate the system and account for what was done to it.

**Routes.**

| Route | Page | Role |
|---|---|---|
| `/admin` | System overview + operations | operator, admin |
| `/admin/users` | Accounts, roles, teams | admin |
| `/admin/alerts` | Notification channels + alert thresholds | operator, admin |
| `/admin/data-quality` | Per-dataset coverage, freshness, failures | operator, admin |
| `/admin/model-performance` | Trained model metrics | operator, admin |
| `/admin/audit-logs` | Recorded actions | admin |

**Components.** `app/admin/page.tsx` and one page per sub-route, plus
`components/AdminNav.tsx` (tab strip, driven by `ADMIN_ITEMS`),
`components/UserRoles.tsx`, `components/OperationsPanel.tsx`.

**APIs by page.**

| Page | Endpoints |
|---|---|
| Overview | `GET /auth/users`, `GET /intelligence/alerts`, `GET /intelligence/datasets`, `GET /intelligence/pipeline`, `GET /ml/model/info`, `GET /intelligence/audit-logs`, `GET /ingestion/status`; actions `POST /ingestion/run`, `POST /intelligence/run-cycle`, `POST /features/drought/compute`, `POST /ml/retrain` |
| Users | `GET /auth/users`, `PUT /auth/users/{id}/role` |
| Alert config | `GET /notifications/status`, `GET`/`PUT /notifications/subscription` |
| Data quality | `GET /intelligence/datasets`, `GET /intelligence/freshness`, `GET /intelligence/pipeline` |
| Model performance | `GET /ml/model/info` |
| Audit logs | `GET /intelligence/audit-logs` |

**Authorisation.** `ProtectedRoute roles={[...]}` per route, `ADMIN_ITEMS.roles`
for navigation visibility, and `isAdmin`/`canOperate` for controls within a page.
All three mirror the backend; none of them *is* the boundary. There is no
`isAdmin = true` anywhere, and role filtering fails closed — an unknown or null
role sees nothing privileged.

**Operations.** Every action confirms first and then shows what the *server*
said. Ingestion and retraining dispatch a GitHub Actions workflow; when dispatch
is unconfigured the server returns the CLI command instead and that is shown
verbatim rather than reported as success. Backfill is deliberately not
triggerable from a button.

**Users.** Search (username, name, email, team), role and status filters, CSV
export of the filtered set. Filtering is client-side *because* `/auth/users`
returns every account in one response — the moment it becomes paged this must
move server-side. The export contains only fields the API returns: no password
hash, no Google subject id.

**Data quality.** `quality_score` and `coverage_pct` come from
`gv_dataset_registry`, computed by `app/intelligence/quality.py` during the
cascade. An unmeasured dataset renders "—", never 0: "not measured" and "measured
as zero" are different facts about ingestion health.

**Model performance.** F1 (macro), R² and RMSE, the confusion matrix, test-set
size, features and classes — all from the trained artifact's own metadata. R² and
RMSE are labelled ordinal diagnostics, which is what the training script calls
them. Accuracy, precision, recall and MAE are listed as **not computed** by the
training script rather than shown as blanks. With no artifact the page says "No
evaluation data available" and never shows the proposal's target numbers as
achieved results.

**Audit logs.** Server-side filtering (actor, action prefix, date range) and
server-side paging, because the log grows without bound. Filter dropdowns are
populated from the distinct values the endpoint reports, so they offer what the
data contains. The `detail` column is an open dict on the backend and is rendered
generically. Per-page CSV export.

**Limitations.** No admin-side account creation, no enable/disable, no last
sign-in time, and alert thresholds are read-only code constants. Each is stated on
the page that would use it and detailed in `backend-api-gaps.md`.

---

## Cross-module navigation

Real identifiers, query parameters, so a link can be pasted into a handover note.

| From | To |
|---|---|
| Map → district details | `/geovision/trends/?region=<id>` · `/geovision/reports/?region=<id>&type=district` |
| Alert details | `/geovision/trends/?region=<id>` · `/geovision/risk-index/?region=<id>` · `/geovision/reports/?region=<id>&type=district` |
| Risk table / high-risk list | district drill-down in place |
| Admin overview | Alert Center · Data quality · Model performance · Audit logs |

Pages that read the query string do so for their **initial** state only; after
that the controls own it, so changing a filter does not fight the URL.

---

## Responsive and accessible

Built responsive: a drawer for navigation on small screens, single-column grids
that widen at `sm`/`lg`, every wide table in its own `overflow-x-auto` container
so the page body does not scroll sideways, and the admin tab strip scrolling
horizontally rather than wrapping into a block.

**Not visually verified in a browser at each breakpoint.** The classes follow the
same patterns as the existing screens, and `npm run build` succeeds, but nobody
has opened these pages at 320 px and looked. Treat that as outstanding QA rather
than a completed check.

Semantic tables with `<caption>` and `scope`; `Field` wires label, hint and error
through `htmlFor`/`aria-describedby`; visible focus rings; `aria-current` on the
active nav item; `aria-live` on result counts; `role="status"` on outcome boxes
and `role="alert"` on destructive warnings. Colour is never the only signal — every
severity badge carries its label as text.

---

## Tests

`npx vitest run`. Module coverage:

| Area | File |
|---|---|
| Alert acknowledgement, subscription panel | `app/geovision/alerts/components/alerts.test.tsx` |
| Admin authorisation, user filtering, model performance, audit logs | `app/admin/admin.test.tsx` |
| Report PDF renders with map, chart and table | `app/geovision/reports/components/ReportDocument.test.tsx` |
| Risk rows, distribution, priority list | `lib/operations.test.ts` |
| Severity ramp and colour mapping | `components/geovision/conditionColours.test.ts`, `mapScales.test.ts` |
| GeoJSON guarding | `components/geovision/geojsonGuard.test.ts` |
| Navigation role filtering | `components/shell/navigation.test.ts` |
| CSV escaping and injection prefixes | `lib/csv.test.ts` |
| Filter store | `store/geovisionFilters.test.ts` |
| UI primitives, KPI grid, landing instruments | `components/ui/ui.test.tsx`, `components/geovision/*.test.tsx` |
