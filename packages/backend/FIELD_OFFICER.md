# Field Officer — setup and API

Field officers are district staff who see only the districts assigned to them,
file field observations and incident reports, and track alerts for their area.
They use the web dashboard at `/officer`; the same API serves the planned mobile app.

## Setting up an officer

1. **Create the account.** Admin → Users → create a user with role
   `field_officer`, or from the command line:
   ```
   cd packages/backend
   python -m scripts.create_admin --email officer@example.org --role field_officer
   ```
2. **Assign districts.** Admin → Users → *Field officer districts* → Assign.
   An officer can have up to 20 districts. Every change is written to the audit log.
3. **Sign in.** The officer signs in on the normal login page and is taken to
   `/officer`. An officer with no district sees a notice instead of empty figures.

## Photo uploads (optional)

Photos are stored in the private Supabase Storage bucket `field-report-photos`,
created by migration `0022_field_officer`. To turn uploads on, set these on the
**backend server only**:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | the project's service role key |
| `FIELD_PHOTO_BUCKET` | optional, defaults to `field-report-photos` |

Without them, reports still save. The photo endpoint answers 503 and the
dashboard tells the officer that photo upload is not configured.

The limits are 5 photos per report and 5 MB per photo, as JPEG, PNG or WebP. The
type is checked from the file's contents, not its name. Photos can only be added
while a report is still pending review.

## Access rules

These are enforced by the backend, not by hiding parts of the dashboard:

- A `field_officer` token can call only `/auth/me`, `/auth/logout` and
  `/officer/*`. Every other endpoint returns 403 (`app/core/deps.py`).
- Every district-specific request is checked against `gv_officer_districts`.
  A district that is not assigned returns 403.
- A report is visible to its author and to `super_admin`, `admin` and `operator`
  (the reviewers). Anyone else gets 404.
- The new tables have Row Level Security on and no `anon`/`authenticated`
  grants. Only the backend reads them.

## API (`/api/v1/officer`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/me` | Profile and assigned districts |
| GET | `/options` | Report kinds, categories, severities, photo limits |
| GET | `/overview` | Per-district hazards, forecast, drought score, data freshness, alert counts |
| GET | `/districts/{id}` | District detail |
| GET | `/districts/{id}/timeseries?metric=` | Satellite metric time series |
| GET | `/districts/{id}/hazard-history` | Hazard score history |
| GET | `/map` | Boundaries, hazard levels, flood extent, open alerts |
| GET | `/alerts?state=open\|all&unread_only=` | Alerts with per-user read state |
| POST | `/alerts/{id}/read`, `/alerts/read-all` | Mark alerts read |
| POST | `/reports` | Submit a field report or incident |
| GET | `/reports?kind=` | The officer's own reports |
| GET | `/reports/{id}` | One report with its photos |
| POST | `/reports/{id}/photos` | Upload a photo (multipart, field `file`) |
| GET | `/reports/{id}/photos/{photo_id}` | Photo bytes |
| GET | `/admin/officers` | Admin: officers and their districts |
| PUT | `/admin/assignments/{user_id}` | Admin: replace an officer's districts |
| GET | `/admin/districts` | Admin: district list for assignment |

Admins and operators review reports through the existing `/api/v1/field`
endpoints (Admin → Field reports in the dashboard). The status they set appears
in the officer's report list.

## Data honesty

Values are shown as stored, with their dates. Data older than its product's
normal update cycle is labelled outdated. A hazard with no score is shown as
"Not assessed", never as zero or normal. See `MAX_AGE_DAYS` in
`packages/dashboard/src/lib/officer.ts`.

## Checking a deployment

```
cd packages/backend
python -m scripts.smoke_officer
```

This runs about 20 checks against the real database: scoping, reports, alerts
and the admin review list. It uses a temporary admin and officer inside one
transaction that is rolled back, so nothing is kept. It exits with code 1 if
any check fails.
