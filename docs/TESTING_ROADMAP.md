# GeoVision IBCP-SCADA — Testing Roadmap & Test Cases

## 1. Roadmap

| Phase | Scope | Exit criteria |
|---|---|---|
| 1. Environment | Fresh DB + migrations, seed super_admin, `.env` (GEE, DB, CAPTCHA, photo storage), backend + dashboard running | `/auth/me` and `/ingestion/health` respond |
| 2. Automated baseline | `pytest` (backend, ml-pipeline), `npm test` + `tsc` (dashboard) | All green (env-dependent tests noted) |
| 3. Auth & roles | Login, tokens, password change, role gates | All AUTH cases pass for every role |
| 4. Role workflows | Super Admin → Admin → Field Officer, in that order (accounts created by the role above) | All role cases pass |
| 5. Data & ML | GEE ingestion, forecast batch job, risk maps | Forecasts stored, map renders all districts |
| 6. Cross-role E2E | Officer submits report → Admin reviews → Officer sees outcome | Full loop works |
| 7. Non-functional | Security (403s, RLS), rate limit, mobile layout, slow network | No privilege escalation; usable on mobile |
| 8. Regression & sign-off | Re-run failed cases, fill this sheet | 100% critical, ≥95% overall pass |

Test accounts needed: `super_admin`, `admin`, `operator`, `viewer`, two `field_officer`s (different districts).

## 2. Test Cases

| Test ID | Role | Feature/Module | Action (What to test) | Expected Result | Actual Result | Pass/Fail |
|---|---|---|---|---|---|---|
| **AUTH** | | | | | | |
| TC-001 | All | Login | Log in with valid username/password | Redirected to role home (`/dashboard` or `/officer`) | | |
| TC-002 | All | Login | Log in with wrong password | Error message, no session | | |
| TC-003 | All | Login | Log in with empty fields | Validation errors, no request sent | | |
| TC-004 | All | Login | Log in as a disabled account | "Account is disabled" | | |
| TC-005 | All | Login | Log in as a soft-deleted account | Refused, same as disabled | | |
| TC-006 | All | Rate limit | Submit 10+ wrong logins rapidly | Throttled (429) / CAPTCHA required | | |
| TC-007 | All | Google sign-in | Sign in with Google on a pre-created email | Account claimed and logged in | | |
| TC-008 | All | Google sign-in | Google sign-in with an unknown email | Refused, no account created | | |
| TC-009 | All | Session | Reload page while logged in | Stays logged in, no bounce to `/login` | | |
| TC-010 | All | Session | Let access token expire, keep using app | Refresh token renews silently | | |
| TC-011 | All | Logout | Click logout | Session cleared, protected pages redirect to `/login` | | |
| TC-012 | All | Route guard | Open `/dashboard` while logged out | Redirect to `/login` | | |
| TC-013 | All | Password reset | Log in with admin-issued temporary password | Forced to change-password screen | | |
| TC-014 | All | Password reset | While password change pending, open any other page/API | Blocked (403) until password changed | | |
| TC-015 | All | Change password | Change own password with correct current password | Success; new password works, old fails | | |
| TC-016 | All | Change password | Change password with wrong current password | Error, password unchanged | | |
| **SUPER ADMIN** | | | | | | |
| TC-017 | Super Admin | Login | Log in as seeded super_admin | Lands on `/dashboard`, Administration menu visible | | |
| TC-018 | Super Admin | Navigation | Open every `/admin/*` page | All open, none show "Access restricted" | | |
| TC-019 | Super Admin | Users | View user list | All active users with roles shown | | |
| TC-020 | Super Admin | Users | Search / filter users by role | List filters correctly | | |
| TC-021 | Super Admin | Users | Create an admin account | Created, appears in list | | |
| TC-022 | Super Admin | Users | Create an operator / viewer account | Created with correct role | | |
| TC-023 | Super Admin | Users | Create a field officer with a district | Created with district assignment | | |
| TC-024 | Super Admin | Users | Create a field officer without a district | Rejected: "Assign a district…" | | |
| TC-025 | Super Admin | Users | Assign a district to a non-officer role | Rejected | | |
| TC-026 | Super Admin | Users | Create user with existing username/email | "already exists" error | | |
| TC-027 | Super Admin | Users | Create user whose email belongs to a deleted account | Message to restore instead | | |
| TC-028 | Super Admin | Roles | Change a user's role (e.g. viewer → operator) | Role updated; user's menu changes on next load | | |
| TC-029 | Super Admin | Roles | Promote an operator to admin | Allowed | | |
| TC-030 | Super Admin | Users | Edit a user's name / team / email | Saved | | |
| TC-031 | Super Admin | Users | Disable a user | User can no longer log in | | |
| TC-032 | Super Admin | Users | Re-enable a disabled user | User can log in again | | |
| TC-033 | Super Admin | Users | Soft-delete a user | Hidden from list, shown in Deleted view, cannot log in | | |
| TC-034 | Super Admin | Users | Restore a deleted user | Returns disabled; can be re-enabled | | |
| TC-035 | Super Admin | Password reset | Reset a user's password | One-time password shown once only | | |
| TC-036 | Super Admin | Users | Export user list to CSV | CSV downloads with correct rows | | |
| TC-037 | Super Admin | Officer assignment | Add/remove districts for a field officer | Officer sees only assigned districts | | |
| TC-038 | Super Admin | Settings | Open `/admin/settings` page-permission matrix | Matrix shows roles × pages with defaults | | |
| TC-039 | Super Admin | Settings | Hide "Flood" from operator and save | Operator no longer sees Flood; direct URL redirects to `/dashboard` | | |
| TC-040 | Super Admin | Settings | Re-allow the page | Operator sees it again | | |
| TC-041 | Super Admin | Settings | Hide every page from super_admin | Not possible — super_admin is never restricted | | |
| TC-042 | Super Admin | Audit logs | Open audit logs after creating/deleting users | Each action logged with actor, time, target | | |
| TC-043 | Super Admin | ML | Open ML Intelligence / model performance pages | Model card, metrics, training history shown | | |
| TC-044 | Super Admin | System health | Open System Status / data pipeline | Ingestion status and health checks shown | | |
| **ADMIN** | | | | | | |
| TC-045 | Admin | Login | Log in as admin | Lands on `/dashboard` | | |
| TC-046 | Admin | Dashboard | View overview KPIs | KPIs load with values and animate | | |
| TC-047 | Admin | Users | Create an operator / viewer | Allowed | | |
| TC-048 | Admin | Users | Try to create an admin account | Refused: only super admin may | | |
| TC-049 | Admin | Users | Try to change/disable another admin | Control hidden; API returns 403 | | |
| TC-050 | Admin | Settings | Open `/admin/settings` | Not accessible (super_admin only) | | |
| TC-051 | Admin | Field reports | Open `/admin/field-reports` | List of officer reports, newest first | | |
| TC-052 | Admin | Field reports | Filter reports by district / status / type | List filters correctly | | |
| TC-053 | Admin | Field reports | Open a report with photos | Details and photos display | | |
| TC-054 | Admin | Field reports | Confirm/approve an incident | Status → confirmed; officer sees update | | |
| TC-055 | Admin | Field reports | Reject an incident with a note | Status → rejected, note saved | | |
| TC-056 | Admin | Field reports | Review an already-reviewed report | Handled cleanly (no duplicate/err state) | | |
| TC-057 | Admin | Risk | Open GIS Command (`/geovision`) | District map renders with risk colours + legend | | |
| TC-058 | Admin | Risk | Click a district on the map | District details panel opens | | |
| TC-059 | Admin | Risk Index | Open Drought and Flood risk index | Ranked districts per hazard | | |
| TC-060 | Admin | Forecast | Open `/forecast` | 7-day drought forecast map + table for all districts | | |
| TC-061 | Admin | Forecast | Open old `/predictions?region=X` link | Redirects to `/forecast` keeping region | | |
| TC-062 | Admin | Forecast | Select a district | Forecast detail, history (forecast → observed), model card | | |
| TC-063 | Admin | Trends | Open Trends | NDVI / LST / rainfall charts load | | |
| TC-064 | Admin | Alerts | View alerts list | Alerts by severity with district | | |
| TC-065 | Admin | Alert config | Change an alert threshold and save | Saved and applied | | |
| TC-066 | Admin | Data quality | Open Data quality | Freshness / missing-data status per source | | |
| TC-067 | Admin | Reports | Generate/download a report | File downloads with correct data | | |
| TC-068 | Operator | Role check | Log in as operator, open `/admin/users` | "Access restricted" / 403 | | |
| TC-069 | Viewer | Role check | Log in as viewer | Read-only views; no admin menu, no action buttons | | |
| **FIELD OFFICER** | | | | | | |
| TC-070 | Field Officer | Login | Log in as field officer | Lands on `/officer` dashboard | | |
| TC-071 | Field Officer | Access | Open `/dashboard`, `/admin`, `/geovision` by URL | Redirected to `/officer` | | |
| TC-072 | Field Officer | Access | Call a national API (e.g. `/api/v1/auth/users`) with officer token | 403 | | |
| TC-073 | Field Officer | Dashboard | View officer dashboard | Only assigned district(s) data | | |
| TC-074 | Field Officer | District | Open district page | District KPIs (NDVI, LST, rainfall, drought) | | |
| TC-075 | Field Officer | Incident | Report new incident without photos | Saved; appears in "My reports" as pending | | |
| TC-076 | Field Officer | Incident | Report new incident with photos | Saved; photos uploaded and viewable | | |
| TC-077 | Field Officer | Incident | Upload oversized / non-image file | Rejected with clear message | | |
| TC-078 | Field Officer | Incident | Submit incident with required fields missing | Validation errors | | |
| TC-079 | Field Officer | Incident | Report incident for a non-assigned district (via API) | 403 | | |
| TC-080 | Field Officer | Field report | Submit routine field report (agriculture/flood/drought) | Saved, visible to admin | | |
| TC-081 | Field Officer | Reports | View my reports with status | Pending / confirmed / rejected shown | | |
| TC-082 | Field Officer | Alerts | View alerts for my district | Only district alerts shown | | |
| TC-083 | Field Officer | Alerts | Mark an alert as read | Read state persists after reload | | |
| TC-084 | Field Officer | Risk map | Open officer map | District risk map with legend | | |
| TC-085 | Field Officer | Drought/Flood | Open drought and flood pages | District hazard data + forecast | | |
| TC-086 | Field Officer | Profile | View profile and change password | Works; allowed despite officer confinement | | |
| TC-087 | Field Officer | Mobile | Use officer pages on a phone-size screen | Layout usable, forms submittable | | |
| **E2E / NON-FUNCTIONAL** | | | | | | |
| TC-088 | Cross-role | E2E | Officer reports incident → Admin confirms → Officer checks status | Status updates end to end | | |
| TC-089 | System | Forecast job | Run `serving.batch_predict --source db` | Forecasts written for all districts; re-run doesn't duplicate | | |
| TC-090 | System | Security | Use a tampered/expired JWT on any API | 401 | | |

## 3. End-to-End Data Flow Test Cases

Use two field officers in **different districts** (Officer A → District 1, Officer B → District 2), one admin and one operator. For each case, confirm the database side in Supabase (Table editor: `field_reports`, `field_report_photos`, `audit_logs`, `alerts`, `gv_predictions`, `gv_model_versions`) as well as the UI.

| Test ID | Role | Feature/Module | Action (What to test) | Expected Result | Actual Result | Pass/Fail |
|---|---|---|---|---|---|---|
| **OFFICER → ADMIN** | | | | | | |
| TC-091 | Field Officer → DB | Report submit | Officer A submits an incident without photos | `POST /officer/reports` returns 201; new row in `field_reports` with `verification_status = PENDING`, officer's user id and district | | |
| TC-092 | Field Officer → DB | Photo upload | Officer A submits an incident with 2 photos | 2 rows in `field_report_photos` linked to the report id; photos open from "My reports" | | |
| TC-093 | Admin | Report visibility | Admin opens `/admin/field-reports` after TC-091 (reload page) | New report at top of list with same title, district, time and photos as submitted | | |
| TC-094 | Admin → DB | Review | Admin confirms the report with a note | `verification_status = CONFIRMED`, `reviewed_by`, `reviewed_at`, `review_notes` set; `audit_logs` row `field_report.review` (from PENDING → CONFIRMED) | | |
| TC-095 | Field Officer | Status feedback | Officer A reloads "My reports" | Report shows **Confirmed** with admin's note | | |
| TC-096 | Admin → Officer | Reject flow | Admin rejects a second report; officer reloads | DB = REJECTED; officer sees Rejected + note | | |
| **ML → DASHBOARD** | | | | | | |
| TC-097 | System → DB | Forecast write | Run `python -m serving.batch_predict --source db` | One `gv_predictions` row per district for the run date; re-running does not duplicate rows | | |
| TC-098 | Admin | Risk map | Open `/forecast` and GIS Command after TC-097 | Each district's class/colour matches its `gv_predictions` row (spot-check 3 districts) | | |
| TC-099 | Field Officer | Risk consistency | Officer A opens own district page / map | Same drought level for District 1 as admin sees in TC-098 | | |
| **DATA ISOLATION** | | | | | | |
| TC-100 | Field Officer | Cross-district | Officer A calls `GET /officer/reports/{id}` for Officer B's report id | 404 "no such report" (no data leaked) | | |
| TC-101 | Field Officer | Cross-district | Officer A opens `/officer/districts/<District 2>` or alerts/map | 403 or only District 1 data shown; District 2 never returned | | |
| TC-102 | Field Officer | Report list | Officer A's "My reports" | Only reports Officer A submitted; none from Officer B | | |
| TC-103 | Admin / Admin | Shared national view | Admin A and Admin B both open field reports | Both see the same full national list (admins are not district-scoped, by design); each review is attributed to the right admin in audit logs | | |
| **GEOSPATIAL & ALERTS** | | | | | | |
| TC-104 | Officer → Admin | Coordinates | Officer submits report with lat/long (e.g. 25.39, 68.37); admin opens it | Same coordinates stored in DB and shown on report detail, inside the reported district. *Note: confirmed reports are not currently plotted on the GIS map — record as a gap if required* | | |
| TC-105 | Field Officer | Flood → alert | Officer submits a flood observation; check `alerts` and admin Alerts page | Report is stored for review. *Currently no automatic alert is created from a field report (alerts come from the hazard pipeline) — record result; Fail if the requirement is auto-alerting* | | |
| **STATE MANAGEMENT** | | | | | | |
| TC-106 | Field Officer | Offline submit | DevTools → Network → Offline; submit a report; go back online | Clear error, draft not silently lost, no half-saved row in DB. *No offline queue exists — report must be resubmitted when online* | | |
| TC-107 | System | Model retrain | Retrain/promote a new model version, re-run batch predict | Old forecasts keep their original `model_version`; new rows use the new version; past "forecast vs observed" history unchanged | | |

## 4. How the system currently works

GeoVision ingests satellite data (MODIS NDVI/LST, CHIRPS rainfall) from Google Earth Engine into Supabase on a daily schedule. An ML pipeline builds features from it (lags, rolling means, SPI-3, drift-corrected LST anomaly) and a CatBoost model forecasts each district's drought class 7 days ahead. A daily batch job stores those forecasts and later scores them against what was observed. The FastAPI backend serves this data behind JWT authentication with a role ladder (viewer → user → operator → admin → super_admin) plus a separate, district-confined field_officer role. The super admin manages accounts, roles, district assignments and a page-visibility matrix. Admins and operators monitor national risk on the GIS Command map, risk index, forecast and alert pages, and review field reports. Field officers work only in their own `/officer` console: they view their district's risk and alerts and submit incident and field reports with photos, which flow back to admins for confirmation or rejection.

## 5. Data Flow Architecture (How Data Moves)

**Satellite → ML prediction.**
1. Every day, the ingestion job asks Google Earth Engine for each district's vegetation (MODIS NDVI), land surface temperature (MODIS LST) and rainfall (CHIRPS).
2. It saves one value per district per day in Supabase.
3. The ML pipeline reads this history and turns it into features: recent averages, lagged values, a rainfall-deficit index (SPI-3), and a temperature anomaly corrected for sensor drift.
4. The CatBoost model predicts each district's drought class 7 days ahead.
5. The batch job writes those predictions to `gv_predictions`, tagged with the model version that made them.
6. The backend serves the predictions through its API. The admin's forecast and risk map show every district, and a field officer sees the same value for their own district only. When the real conditions are observed later, they are stored next to the forecast so accuracy can be measured.

**Field report → verified record.**
1. A field officer fills in a report on the `/officer` console. The backend checks that the district is one assigned to them.
2. The backend saves the report in `field_reports` with status PENDING, and stores any photos in `field_report_photos`.
3. Admins and operators see every report on `/admin/field-reports`. A reviewer confirms or rejects it; the record is updated with who reviewed it, when, and their note, and the decision is written to `audit_logs`.
4. The officer sees the new status in "My reports". Officers never see other officers' reports, and the API answers "not found" rather than revealing that a report exists.
