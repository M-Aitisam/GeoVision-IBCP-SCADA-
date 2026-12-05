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

## 3. How the system currently works

GeoVision ingests satellite data (MODIS NDVI/LST, CHIRPS rainfall) from Google Earth Engine into Supabase on a daily schedule. An ML pipeline builds features from it (lags, rolling means, SPI-3, drift-corrected LST anomaly) and a CatBoost model forecasts each district's drought class 7 days ahead. A daily batch job stores those forecasts and later scores them against what was observed. The FastAPI backend serves this data behind JWT authentication with a role ladder (viewer → user → operator → admin → super_admin) plus a separate, district-confined field_officer role. The super admin manages accounts, roles, district assignments and a page-visibility matrix. Admins and operators monitor national risk on the GIS Command map, risk index, forecast and alert pages, and review field reports. Field officers work only in their own `/officer` console: they view their district's risk and alerts and submit incident and field reports with photos, which flow back to admins for confirmation or rejection.
