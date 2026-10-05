# Serving the drought forecast on the website

How the trained CatBoost model reaches the dashboard: a 14-day drought class
for each of the 119 districts.

```
                         daily, 05:30 UTC (.github/workflows/ml-batch-predict.yml)
gee_satellite_observations ──► serving/batch_predict.py ──► gv_predictions (+ gv_model_versions)
   (Supabase)                   │ preprocess/ stages              │ one row per district per day,
                                │ (live_features.py)              │ inputs + probabilities stored
                                │ backend runtime + artifact      │
                                ▼                                 ▼
                       results/serving/*.json          FastAPI /api/v1/ml/predict*  ──►  Dashboard /predictions
                       (copy of every run)              (re-runs the model live         (map, district card,
                                                         per district, ~ms)              history, model card)
```

## Why it is built this way

* **The features come from the training code.** The model needs 47 features: SPI-3
  with gamma parameters fitted on 2016-2022, leave-one-year-out climatologies,
  30-day rolling windows, MODIS as-of dating. `live_features.py` calls the same
  `preprocess/` functions in the same order. `tests/test_serving.py` checks that
  its output equals the training pipeline's on every shared row. A second
  implementation in the backend would drift.
* **The API needs no CatBoost and no numpy.** The backend is a Vercel function
  with a 250 MB bundle limit. `export_model.py` writes the trees as compact JSON
  (1.7 MB), and `packages/backend/app/services/ml/catboost_runtime.py` evaluates
  them in pure Python: it loads in well under a second and predicts in about a
  millisecond. The export refuses to write unless that runtime reproduces CatBoost's
  probabilities on 3,000 real test rows (max error is about 1e-16).
* **Existing tables, no migration.** Forecasts go to `gv_predictions`. It was
  created for this in migration 0005 and already has `feature_snapshot`
  (auditable inputs) and `actual_class` / `evaluated_at` (scoring a forecast once
  its date arrives). The model is registered in `gv_model_versions`.
* **Same decision rule everywhere.** Batch, API and reported test metrics all
  use softmax → temperature scaling → class offsets, fitted on validation (2023).
  Test: accuracy 0.668, macro F1 0.453, weighted F1 0.679.

## Running it

From `packages/ml-pipeline` with the package venv:

```bash
python -m serving.export_model                       # after (re)training CatBoost -> backend artifact
python -m serving.batch_predict --source csv --dry-run   # offline check from combined_exports_v5
python -m serving.batch_predict --source db --dry-run    # read Supabase, write nothing
python -m serving.batch_predict --source db              # read Supabase, write gv_predictions
```

`--source db` uses `DATABASE_URL` from the environment or `.env` (see `db_utils.py`).
In GitHub Actions it is the `DATABASE_URL` secret the ingestion workflows use.

## API (`packages/backend/app/api/v1/endpoints/ml_predict.py`)

| Endpoint | What it returns |
|---|---|
| `GET /api/v1/ml/predict/{region_id}` | Latest forecast for a district, re-run live on its stored inputs (`?live=false` = stored values) |
| `GET /api/v1/ml/predict/{region_id}/history` | Past forecasts, with the observed class once the date has passed |
| `GET /api/v1/ml/predict-all` | Latest forecast for every district (map, table), counts by class |
| `GET /api/v1/ml/models` | Model card: metrics per split, overfitting gap, comparison with persistence and other models, live accuracy |

All need a signed-in user, like the rest of `/ml`. With no stored forecast for a
district the API answers 404, and with no model 503. It never invents a value.

Switches (`packages/backend/app/core/config.py`):

| Setting | Default | Effect |
|---|---|---|
| `ML_FORECAST_ENABLED` | `true` | `false` turns the four endpoints off (503) |
| `ML_FORECAST_ARTIFACT` | `drought_catboost_v2` | Which artifact in `app/services/ml/artifacts/` to serve |

The older `POST /ml/predict/drought` and `/ml/model/info` (XGBoost v1, never trained)
are untouched.

## Dashboard

`/predictions` (sidebar: Analysis → Forecast) shows:

* a district map coloured by forecast class, on the shared severity scale,
* a district picker and detail card: today vs in 14 days, probability per class,
  confidence, live/stored inference, missing inputs,
* every district in priority order,
* the selected district's past forecasts against what was observed,
* the model card, including that persistence still scores higher on 2024-26.

Code: `src/services/api/forecastApi.ts`, `src/hooks/useForecasts.ts`, `src/lib/forecast.ts`,
`src/components/forecast/`, `src/app/predictions/page.tsx`.

## Data freshness

Each forecast is made from the district's latest day with a computed Drought
Score (NDVI, SPI-3 and LST all present). CHIRPS rainfall lags MODIS by a few
weeks, so this is usually 2-6 weeks before today, and the forecast date is that
day plus 14. The API returns both (`data_as_of`, `prediction_date`), and the
page shows them.
