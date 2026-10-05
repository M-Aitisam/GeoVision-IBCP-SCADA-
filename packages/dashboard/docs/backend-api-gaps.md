# Backend API gaps

Frontend requirements that the backend cannot currently serve. Each entry is
something a screen would need in order to stop saying "not available".

Nothing here is faked in the UI. Where a capability is missing, the screen states
it and names what is required — that is the whole reason this file exists.

**How to read the status column**

| Status | Meaning |
|---|---|
| **Gap** | No endpoint or column exists. The UI says so. |
| **Partial** | An endpoint exists but does not carry everything the screen needs. |
| **Resolved** | Was a gap; the endpoint now exists. Kept for history. |

---

## F3 Alert Center

### Filtering alerts by province, district, date range or acknowledged state

* **Module:** F3
* **Required endpoint:** `GET /api/v1/intelligence/alerts`
* **Method:** GET (extend, do not add a second endpoint)
* **Purpose:** Narrow a long alert history to a province or a date window.
* **Expected request:** additional query parameters
  `province`, `district`, `region_id`, `since`, `until`, `acknowledged` (bool),
  alongside the existing `status`, `severity`, `hazard`, `limit`.
* **Expected response:** unchanged shape.
* **Authentication:** any signed-in user (as now).
* **Current status:** **Gap.** The endpoint accepts `status`, `severity`,
  `hazard` and `limit` only. `AlertFilters.tsx` deliberately offers only those
  three: the response is capped at 500 rows, so filtering a fetched page in the
  browser would silently hide matching alerts beyond it. Every column needed is
  already on `gv_alerts`, so this is additive filtering, not new data.

### Server-side ordering of alerts

* **Module:** F3
* **Required endpoint:** `GET /api/v1/intelligence/alerts`
* **Purpose:** Let an operator sort by first-detected, severity or region rather
  than always newest-and-most-severe first.
* **Expected request:** `order_by` (`reference_date` | `severity` | `score` |
  `first_detected`) and `order` (`asc` | `desc`).
* **Current status:** **Gap.** The endpoint orders by
  `reference_date DESC, score DESC`. Client-side sorting is not offered for the
  same reason as client-side filtering: it would reorder one page and look like
  it had reordered the set.

---

## F4 Trend Analytics

### Actual vs predicted drought series

* **Module:** F4
* **Required endpoint:** `GET /api/v1/ml/predictions?region_id=&from=&to=`
* **Method:** GET
* **Purpose:** Draw a predicted series against the actual one, which is the
  comparison the proposal's two-week forecast is for.
* **Expected response:** one row per `(region_id, forecast_target_date)` with
  `predicted_class`, `probability`, `model_version`, and `actual_class` once the
  target date has passed.
* **Authentication:** any signed-in user.
* **Current status:** **Gap.** `gv_predictions` exists and is designed for
  exactly this (it even has `actual_value`/`actual_class` for post-hoc scoring),
  but **nothing writes to it**. `POST /ml/predict/drought` is a single on-demand
  call that returns a prediction without storing it. The trends page therefore
  shows the actual series only, with a note. Until rows are written there is no
  predicted series to draw, and drawing one from repeated on-demand calls would
  be inventing a history that was never recorded.

---

## F6 Reports

### Scheduled and delivered reports

* **Module:** F6
* **Required endpoints:**
  `POST /api/v1/reports/schedules`, `GET /api/v1/reports/schedules`,
  `DELETE /api/v1/reports/schedules/{id}`
* **Purpose:** "Email me the Balochistan drought report every Monday."
* **Expected request:** report configuration (region, type, sections, date
  range) plus a cron-like cadence and recipient list.
* **Authentication:** operator.
* **Current status:** **Gap.** The report builder says so. Note that the
  delivery half now exists — §9.7 added SendGrid email — so this needs a
  schedule table and a worker, not a mail transport.

### Server-side PDF generation

* **Module:** F6
* **Current status:** **Not required.** PDFs are generated in the browser with
  `@react-pdf/renderer` from the same data the screens display. A server-side
  generator would be a second rendering path that could disagree with the first.
  Listed here only so its absence is not mistaken for a gap.

---

## F7 Admin

### Creating a user account as an administrator

* **Module:** F7
* **Required endpoint:** `POST /api/v1/auth/users`
* **Method:** POST
* **Purpose:** Provision an account for a colleague rather than asking them to
  self-register.
* **Expected request:** `{ username, email, full_name, role, team, password? }`.
* **Expected response:** the same public projection as `GET /auth/users`.
* **Authentication:** admin.
* **Current status:** **Closed (2026-09-23).** Implemented in
  `app/api/v1/endpoints/auth.py` as `create_user`. `CreateUserRequest` extends
  the self-signup model and additionally accepts `role` and `team`, which is
  safe only because `require_admin` has already proven the caller;
  `POST /auth/register` still ignores both. The password is hashed with the
  same `get_password_hash` the register endpoint uses, never stored or echoed
  in plaintext, and the creation writes a `user.created` row to
  `gv_audit_logs`. Driven from `/admin/users` → "New account".
  Tests: `tests/test_admin_user_admin.py`.
* **Not covered by the bootstrap script.**
  `packages/backend/scripts/create_admin.py` exists to solve a different
  problem — the *first* administrator, which the API cannot produce because the
  role endpoint requires one already. It is a CLI run by whoever holds the
  database URL, not a substitute for an admin-side create in the UI: an
  administrator provisioning a colleague from `/admin/users` still needs this
  endpoint.

### Enabling and disabling an account

* **Module:** F7
* **Required endpoint:** `PUT /api/v1/auth/users/{user_id}/status`
* **Method:** PUT
* **Purpose:** Revoke access for someone who has left, without deleting the
  account and with it the audit trail's references to them.
* **Expected request:** `{ is_active: boolean, reason?: string }`.
* **Authentication:** admin. Should write `gv_audit_logs`.
* **Current status:** **Closed (2026-09-23).** Implemented as `set_user_status`
  and audited as `user.status_change`. `reason` was not implemented: nothing
  would read it, and an unread free-text field invites the explanation to go
  there instead of anywhere it is seen.

  Two refusals, both 400, because neither is recoverable through an API whose
  every route back in is `require_admin`: an administrator cannot disable their
  own account, and the last active administrator cannot be disabled at all.
  Disabling takes effect immediately rather than at the next sign-in, because
  `get_current_user` re-reads the row on every request.
  Driven from `/admin/users` → "Disable" / "Enable".

### Last sign-in time

* **Module:** F7
* **Required:** a `last_login_at` column on `users`, written by
  `POST /auth/token` and the Google OAuth callback, and returned by
  `GET /auth/users`.
* **Purpose:** Identify dormant accounts.
* **Current status:** **Closed (2026-09-23).** `users.last_login_at`, added by
  migration `0010_user_last_login` (additive, nullable, reversible). Written by
  `_record_login` from the only two paths that mint a token —
  `POST /auth/token` and `POST /auth/google/exchange` — and only after the
  credentials have been accepted, so a failed attempt never moves it. Returned
  by `GET /auth/users` and shown as "Last sign-in", with "Never" for an account
  that has not signed in.

  **This migration must be applied before the code is deployed.** The column is
  part of the `users` model, so `SELECT` includes it and every authentication
  query fails against a database that does not have it. `alembic upgrade head`.

### Per-class precision and recall for the model

* **Module:** F7
* **Required:** something must write `gv_model_versions`.
* **Purpose:** Show precision/recall per severity class, which is what tells you
  whether the model is failing specifically on Severe and Extreme — the classes
  that matter.
* **Current status:** **Partial.** The table exists with `precision_score`,
  `recall_score`, `validation_metrics`, `confusion_matrix` and
  `feature_importance` columns, and `GET /ml/model/info` now returns that row
  when present — but no training run registers itself, so it is always null.
  `packages/ml-pipeline/scripts/train_xgboost.py` would need to insert a row
  after training. `/admin/model-performance` states this.

### Accuracy, precision, recall and MAE

* **Module:** F7
* **Required:** `train_xgboost.py` must compute them.
* **Current status:** **Gap, in the pipeline rather than the API.** The training
  script computes F1 (macro), R² and RMSE only. `GET /ml/model/info` reports the
  names of the metrics it does not have in `metrics_not_computed`, and the page
  lists them as not computed rather than leaving blanks that read as zeros.

### Editable alert thresholds

* **Module:** F7
* **Required endpoints:** `GET /api/v1/intelligence/alert-settings`,
  `PUT /api/v1/intelligence/alert-settings`
* **Purpose:** Tune persistence, hysteresis, cooldown and confidence floors
  without a redeploy.
* **Expected request:** the constants currently in
  `app/intelligence/alerts.py` — `PERSISTENCE_REQUIRED`, `HYSTERESIS_MARGIN`,
  `COOLDOWN_DAYS`, `DEFAULT_TTL_DAYS`, `MIN_ALERT_CONFIDENCE`,
  `MIN_FORECAST_CONFIDENCE`.
* **Authentication:** admin. Must write `gv_audit_logs`, since changing a
  threshold changes what the system warns about.
* **Current status:** **Gap.** They are module-level constants with no settings
  table. `/admin/alerts` shows them **read-only**, names the constant that owns
  each, and says plainly that changing one is a code change. A control that
  appeared to save a threshold and silently did not would be worse than no
  control.
* **Note if this is implemented:** the values must stay versioned with the
  scores they produced. An alert says *why* it fired; if a threshold can change
  without a record, a historical alert becomes unexplainable.

### Backfill trigger from the UI

* **Module:** F7
* **Current status:** **Deliberately omitted, not a gap.**
  `POST /ingestion/backfill` exists, but a backfill runs for hours and spends
  Earth Engine quota. It is started from the CLI or the backfill queue, not from
  a button someone can click twice.

---

## Resolved

Kept so the history of each decision is visible.

| Module | Capability | Endpoint | Resolved by |
|---|---|---|---|
| F7 | Audit log viewer | `GET /intelligence/audit-logs` | Added. `gv_audit_logs` had been written since the intelligence layer shipped but was served nowhere. Admin only. |
| F7 | Role changes recorded | `PUT /auth/users/{id}/role` | Now writes a `user.role_change` audit row. It was the only privileged mutation in the API that recorded nothing, which made the audit log misleading about user administration. |
| F7 | Confusion matrix and test-set size | `GET /ml/model/info` | Both were already in the trained artifact's metadata and were being dropped by the endpoint. |
| F3 | Alert subscriptions, email and push | `GET`/`PUT /notifications/subscription`, `/notifications/status`, `/notifications/devices` | Added in §9.7 along with SendGrid and FCM delivery. |
| F4 | Weekly drought score history | `GET /features/drought/{region_id}/history` | Added for the trend and SPI charts. |
| F7 | User list for role management | `GET /auth/users` | Added; returns the same public projection as `/me`, never a password hash. |

---

## Not a gap: things the frontend must not do

For completeness, because "the backend does not provide it" is sometimes the
right answer rather than a gap to close.

* **Risk scores, drought scores, flood extent and hazard levels** are computed by
  the analytics cascade and stored. The frontend renders them and never
  recalculates: a second implementation would eventually disagree with the one
  that raised the alert.
* **Tehsil-level data.** The observation store is keyed by FAO GAUL level 2,
  which for Pakistan is **district**, not tehsil. Component filenames keep
  "Tehsil" as the specification asked; everything on screen says District.
  Ingesting tehsil boundaries is a data question (`GEE_ROI_GEOJSON_PATH`), not an
  API one.
