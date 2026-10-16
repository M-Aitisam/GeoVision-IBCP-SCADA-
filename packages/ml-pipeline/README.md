# ml-pipeline

Offline machine-learning code for the drought forecast (FYP BO-5). Nothing here
is imported by the deployed backend. The backend only loads the trained model
artifact (`app/services/ml/predictor.py`).

The pipeline turns the satellite observation export (MODIS NDVI/EVI and LST,
CHIRPS rainfall, Sentinel-1 SAR, Sentinel-2) into a daily table per district.
It then trains three models to forecast each district's **drought class 14
days ahead**: an XGBoost baseline and two deep-learning sequence models (LSTM
and GRU). It also checks the models for overfitting and the data for leakage,
and reports the results honestly.

**Results: `results/after_fix/final_report.md`**, with `overfitting_diagnosis.md` next to it.

| Path | What it is |
|---|---|
| `preprocess/` | **Preprocessing:** long-format export → ML-ready Parquet splits + 30-day sequence windows |
| `models/` | Model definitions: `xgboost_model.py`, `recurrent.py` (used by `lstm_model.py` / `gru_model.py`), `losses.py` (focal), `ensemble.py` |
| `training/` | Training, tuning (`tune.py`), cross-validation (`cv.py`), `leakage_audit.py`, `diagnose.py`, `final_report.py` |
| `results/after_fix/` | Current results: reports, `best_params_*.json`, `figures/`, `metrics/`, `runs/` (per-run metrics), `logs/` |
| `results/before_vci/`, `results/vci_experiment/` | Earlier rounds, kept for reference |
| `models/trained/` | Saved models (gitignored, reproducible) |
| `Data/processed/` | Preprocessing outputs (gitignored) |
| `scripts/` | Older database-driven XGBoost path, used by `.github/workflows/ml-training.yml` |
| `tests/` | Pytest suite |

## Data flow

```
combined_exports_v5/gee_satellite_observations.csv.gz   (2.34M rows, long format, read-only)
        │  preprocess/load.py     chunked read, keep 10 mapped metrics, drop nulls/UNUSABLE
        ▼
long table (677k usable observations)
        │  preprocess/pivot.py    long → wide, MODIS as-of dating, same-day mean
        │  preprocess/clean.py    1–99 pct clip (fit on train), daily grid, cadence-bounded ffill
        │  preprocess/features.py lags, rolling means, anomalies, SPI-3, calendar (all trailing)
        │  preprocess/target.py   Drought Score (0.4 NDVI + 0.4 SPI + 0.2 LST) → class, shifted +14 d
        │  preprocess/horizon.py  score/SPI momentum, seasonal climatology (leave-one-year-out), rain outlook
        │  preprocess/split.py    train 2016–2022 │ val 2023 │ test 2024–2026 (purged edges)
        ▼
Data/processed/{training,validation,test}_data.parquet   one row per district-day, 48 features
        │                                   │
        │  preprocess/sequence.py           │
        ▼                                   ▼
sequences.npz (30-day windows, 42 feats)   XGBoost (one row → class)
        │
        ├── LSTM ─┐   training/tune.py      Optuna, validation only, overfitting-penalised
        └── GRU  ─┤   training/train_*.py   3 seeds, early stopping, regularised
                  ▼
training/cv.py (forward-chaining CV) · training/diagnose.py (overfitting) · training/final_report.py
        → results/after_fix/final_report.md, overfitting_diagnosis.md, figures/, metrics/
```

## Installation

```bash
cd packages/ml-pipeline
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dl.txt   # Windows
# .venv/bin/python -m pip install -r requirements-dl.txt     # Linux/macOS
```

`requirements-ml.txt` is the smaller set for preprocessing and tests only.
TensorFlow runs on CPU. No GPU is needed. Use this package's `.venv`:
TensorFlow, XGBoost and Optuna are installed there, not in the backend's venv.

## How to run

The package directory has a hyphen (`ml-pipeline`), so it can't be imported
as a module name. Run everything from inside the directory, with the venv's
Python.

**Everything (Windows, about 9-10 h on 8 CPU cores). This is how the reported results were produced:**

```bat
training\run_all.cmd                    :: full pipeline
training\run_all.cmd --skip-preprocess  :: reuse Data\processed
```

Progress: `results\after_fix\logs\run_all.progress`; each step's log is next to it.

**Step by step:**

```bash
python -m preprocess.run                                   # ~1 min: Parquet splits + sequences.npz
python -m training.leakage_audit                           # ~1 min: leakage checks on the real export
python -m training.train_xgboost --params baseline --name xgboost_baseline   # original settings (for the diagnosis)
python -m training.train_lstm    --params baseline --name lstm_baseline
python -m training.train_gru     --params baseline --name gru_baseline
python -m training.tune xgboost --trials 50                # Optuna, ~1 h
python -m training.tune lstm --trials 20                   # ~2 h
python -m training.tune gru --trials 12                    # ~1 h
python -m training.train_xgboost --seeds 42 43 44          # tuned params (auto-loaded), 3 seeds
python -m training.train_lstm    --seeds 42 43 44
python -m training.train_gru     --seeds 42 43 44
python -m training.cv --models xgboost lstm gru            # forward-chaining CV, 2019-2023 folds
python -m training.diagnose                                # overfitting diagnosis, learning curves, importances
python -m training.final_report                            # ensembles, final model, final_report.md
python -m pytest -q                                        # tests
```

### Parameter sets (`training/params.py`)

`--params` picks the hyperparameters for each training script:

| Set | What | When |
|---|---|---|
| `auto` (default) | `tuned` if `results/after_fix/best_params_<model>.json` exists, else `default` | normal use |
| `tuned` | Optuna's best on validation | after `training.tune` |
| `default` | regularised hand-set values (XGBoost depth 5, min_child_weight 20, L1/L2, lr 0.03; LSTM/GRU 64→32 units, dropout 0.3, recurrent dropout 0.1, L2 1e-4, batch norm) | before tuning |
| `baseline` | the original settings (XGBoost depth 6, lr 0.05; LSTM/GRU 128→64, dropout 0.2, patience 5) | the "before" side of the diagnosis |

### Switches (all reversible)

| What | Flag | Default | Where |
|---|---|---|---|
| NDVI component of the label: VCI vs backend scaling | `python -m preprocess.run --vci` | off (backend scaling) | `preprocess/config.py` `USE_VCI_FOR_NDVI` |
| Leave-one-year-out climatology for training rows (leak fix) | `python -m preprocess.run --no-loyo-climatology` | on | `PipelineConfig.loyo_climatology` |
| Class weights (inverse frequency) | `--class-weight balanced\|none` | balanced | `training/config.py` `CLASS_WEIGHT` |
| Recency weighting, weight = exp(-years/τ) | `--time-decay-tau 2` | off | `TIME_DECAY_TAU_YEARS` |
| LSTM/GRU loss | `--loss crossentropy\|focal` | from the param set (tuned) | `RNN_LOSS`, `FOCAL_GAMMA` |
| Temperature scaling | (config only) | on | `TEMPERATURE_SCALING` |
| Per-class decision offsets | (config only) | on, if they pass the held-out check | `DECISION_BIAS` |
| Seeds | `--seeds 42 43 44` | 42 | |
| Output name (for experiments) | `--name xgb_tau2` | `xgboost` / `lstm` / `gru` | |

Useful options:

```bash
python -m preprocess.run --regions 5                     # quick run on 5 districts
python -m preprocess.run --input ../../combined_exports_v5/gee_satellite_observations.csv.gz \
                         --horizon-days 14 --train-end 2022-12-31 --val-end 2023-12-31
python -m training.train_lstm --epochs 1 --train-stride 50 --name smoke   # smoke test, ~1 min
python -m training.tune lstm --trials 2 --epochs 1 --stride 200           # tuning smoke test
```

The default input is `combined_exports_v5/gee_satellite_observations.csv.gz` at
the repo root. That file is produced by `export_supabase.py` and `combine_exports.py`.

## Overfitting and leakage controls

| Risk | Control |
|---|---|
| Future data in features | All windows trailing, lags look back, MODIS as-of dating. `training.leakage_audit` scrambles every observation after a cut-off and confirms that no earlier feature changes. |
| Target leaking into its own features | Climatology features for training rows are leave-one-year-out (fixed in this round). |
| Statistics fitted on val/test | Clip bounds, SPI gamma, climatologies, sequence scaler: training years only (audited). |
| Random splits on time series | Chronological train/val/test with purged edges. Cross-validation is forward-chaining by year, not stratified k-fold: random folds would put near-copies of each held-out day in training. |
| Tuning on test | Optuna, ensemble weights, stacking, calibration and model choice all use validation (2023). Test is scored once at the end. |
| Over-capacity models | Early stopping (XGBoost on validation loss; LSTM/GRU patience 3 + LR halving), L1/L2, subsampling, dropout, recurrent dropout, batch norm and smaller widths, all searched by Optuna. The tuning objective subtracts any train−validation gap above 0.10. |
| Lucky seeds | 3 seeds per final model, reported as mean ± std. The kept model is the best seed on validation. |
| Class imbalance | Balanced class weights (per-row). Focal loss is an option in the search. No SMOTE: synthetic 30-day sequences are not physically meaningful. |

`training.diagnose` reports train vs validation vs test for every model
(original and final settings) and flags a gap above 0.10. It also draws the
learning curves and lists the features the model leans on much more in
training than in validation (permutation importance). The stacking
meta-learner is a small NumPy/SciPy softmax regression, because this
machine's application-control policy blocks scikit-learn's compiled
liblinear/libsvm modules.

## Extended model comparison

Seven more models, trained on the same splits, features and class weights
and scored by the same evaluation code as XGBoost/LSTM/GRU. Results go to
`results/after_fix_extended/`; `results/after_fix/` is left untouched.

```bash
python -m training.train_extended                 # all 7 in priority order, 3 seeds each, then the report
python -m training.train_extended --only catboost lightgbm --seeds 42
python -m training.regularised_forest random_forest   # gap-constrained forest (settings picked on validation)
python -m training.compare_extended               # comparison_extended.md + 3 figures
```

| Tier | Model | Module | Notes |
|---|---|---|---|
| 1 | CatBoost | `models/catboost_model.py` | ordered boosting, symmetric trees; early stopping on validation macro F1 |
| 1 | LightGBM | `models/lightgbm_model.py` | num_leaves 31, depth 5, L1/L2, early stopping |
| 1 | Random Forest | `models/random_forest_model.py` | 500 bagged trees, depth 10, leaf ≥ 10, sqrt features |
| 1 | ExtraTrees | `models/extratrees_model.py` | the same forest with random split thresholds |
| 2 | TabNet | `models/tabnet_model.py` | attention-based tabular DL (PyTorch); batch 8192 / ghost 512 for CPU speed |
| 3 | 1D CNN | `models/cnn1d_model.py` | Conv1D 64 → pool → Conv1D 32 → global pool on the 30-day windows |
| 3 | TCN | `models/tcn_model.py` | dilated causal convolutions (keras-tcn), dilations 1-8, 2 stacks |

Random Forest and ExtraTrees run through LightGBM's random-forest mode
(`boosting_type="rf"`, plus `extra_trees=True` for ExtraTrees). This
machine's Windows application-control policy blocks scikit-learn's compiled
ensemble modules, so `sklearn.ensemble` cannot be imported. The algorithm is
the same: bagged, de-correlated trees averaged together.

The report ranks models by test weighted F1, by overfitting gap and by test
ROC-AUC. The recommendation is made on validation, among models whose
train−validation gap stays under 0.10.

## Serving on the website

The CatBoost model (best validation score among the models that do not
overfit) is served to the dashboard's Forecast page (`/predictions`). See
**`serving/README.md`** for the architecture, API and daily job.

```bash
python -m serving.export_model                          # model -> backend artifact (with parity check)
python -m serving.batch_predict --source db --dry-run   # today's forecasts, nothing written
python -m serving.batch_predict --source db             # write gv_predictions (daily workflow does this)
```

## Preprocessing

### Outputs (`Data/processed/`)

| File | Contents |
|---|---|
| `training_data.parquet` | 2016-03-16 … 2022-12-17, 292,446 rows |
| `validation_data.parquet` | 2023, 41,668 rows |
| `test_data.parquet` | 2024-01-01 … 2026-08-05, 112,276 rows |
| `sequences.npz` | Compact 30-day window store for LSTM/GRU (see `sequence.py`) |
| `preprocess_metadata.json` | Feature lists, fitted clip bounds, null fractions, rainfall coverage, split sizes, class counts, persistence baseline |

Each Parquet file has one row per district per day, with these columns:

- `region_id`, `observation_date`, `province`, `district`: identifiers. **Do not train on these.**
- 48 features (49 with `--vci`):
  - raw metrics: `ndvi`, `evi`, `s2_ndvi`, `s2_evi`, `lst_day_c`, `lst_night_c`, `rainfall_mm`, `backscatter_vv`, `backscatter_vh`, `water_fraction`
  - lags: `{ndvi,lst_day_c,rainfall_mm}_lag{1,7,14}`
  - rolling means: `…_rolling{7,14,30}`
  - `spi_3month`
  - `ndvi_anomaly`, `lst_anomaly`, `lst_clim_anomaly`
  - calendar: `year`, `month`, `day_of_year`, `season`
  - `vci` (VCI label only), `drought_score`, `drought_class` (today's)
  - horizon: `drought_score_delta{7,14}`, `spi_3month_delta{7,14}`, `score_clim_now`, `score_clim_ahead`, `score_clim_change`, `score_vs_clim`, `rain_clim_next`, `rain_carryover`
- `target_drought_class` (last column): the class **14 days later**, encoded 0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme.

`metadata["features"]` is the full feature list. The models drop `year`
(test years never appear in training). The sequence models also drop the
mostly-empty Sentinel columns (`metadata["sequence"]["excluded"]`).

### Stages

| # | Module | What it does |
|---|---|---|
| 1-2 | `load.py` | Reads the export in 250k-row chunks, keeping only needed columns. Drops QA and reflectance metrics, rows with a null value, and rows marked `UNUSABLE`. |
| 3 | `pivot.py` | Converts long to wide. Averages same-day duplicates. Moves MODIS composites to the last day of their window, the first day the value is knowable. |
| 4 | `clean.py` | Clips at the 1st/99th percentile. Bounds are fitted on training years only. Rainfall and water fraction are not clipped. |
| 5 | `clean.py` | Builds a daily grid (119 districts × every day). Forward-fills each metric up to its own cadence: NDVI 16 d, LST 8 d, S2 10 d, S1 12 d, rainfall never. |
| 6 | `features.py` | Lags, rolling means, anomalies, calendar fields. SPI-3 uses a gamma fit (Thom's estimator, as in the backend) per district and month on training years. |
| 7 | `target.py` | Drought Score = 0.4·NDVI + 0.4·SPI + 0.2·LST, as in `packages/backend/app/services/features/drought_service.py` (`--vci`: VCI instead of the backend NDVI scaling). Classified, then shifted 14 days ahead to form the target. |
| 7b | `horizon.py` | Where the score is heading: 7/14-day momentum of score and SPI, the district's training-period score climatology today and 14 days ahead (leave-one-year-out for training rows), typical rain in the next 14 days, and rain already inside the target date's SPI window. |
| 8 | `split.py` | Splits by date. Drops rows whose 14-day-ahead label would fall in the next split. |
| 9 | `sequence.py` | Standardises (training statistics), puts each district on a gap-free daily grid, and indexes a 30-day window ending at every labelled row. Rows line up 1:1 with the Parquet files. |

### Drought classes

Drought Score = 0.4 × NDVI component + 0.4 × SPI-3 scaled + 0.2 × LST anomaly
scaled, with the backend's Module 9.2 weights and bands. Each component is
scaled to 0-100 with **higher = healthier**.

**NDVI component.** Default: the backend's scaling, NDVI from −1…1 to 0-100,
so the model learns exactly what the dashboard publishes. Optional (`--vci`):
Vegetation Condition Index (Kogan 1995; used in WMO/FAO drought monitoring):
VCI = (NDVI − NDVI_min) / (NDVI_max − NDVI_min) × 100, where min and max are
that district's NDVI for the same calendar month over the training years
(2016-2022). Later values outside that range are clipped. The backend instead
scales NDVI from the full −1…1 range. Real district NDVI is 0.06-0.67, so
that version can never score below ~21: Extreme is unreachable, and a desert
district reads as permanently stressed. VCI populates all five classes but
makes the 14-day forecast harder (persistence accuracy drops from 0.68 to
0.54; XGBoost weighted F1 from 0.68 to 0.57). It is therefore off for the
reported results. Those runs are kept in `results/vci_experiment/`.

| Score | Class |
|---|---|
| 80-100 | 0 Normal |
| 60-79 | 1 Watch |
| 40-59 | 2 Moderate |
| 20-39 | 3 Severe |
| 0-19 | 4 Extreme |

(The task brief listed the bands the other way round, with 0-20 = Normal.
This pipeline keeps the backend's direction so the model and the dashboard
agree.)

### Design decisions

- **The target is a forecast, not today's class.** Today's class is a fixed formula over today's features, so a model trained on it would just relearn the formula. The target is the class 14 days ahead, the same lead time `predictor.py` reports.
- **Nothing is fitted on validation or test data.** Clip bounds, SPI gamma parameters, climatologies and the sequence scaler all use training years only. The tests check this.
- **Gaps stay as NaN for XGBoost.** Values are not filled beyond their cadence. XGBoost handles missing values natively. The recurrent models need a value on every step, so they get standardised values with gaps set to 0 (the training mean).
- **Persistence baseline.** "Class in 14 days = class today". A trained model must beat it to be worth anything, so `compare.py` reports it as a row.

## Models

| Model | Input | Architecture |
|---|---|---|
| XGBoost (baseline) | one district-day, 47 features | gradient-boosted trees; depth, min_child_weight, L1/L2, gamma, subsampling tuned; lr 0.03 with early stopping on validation log-loss |
| LSTM (primary DL) | 30 days × 42 features | LSTM → Dropout → LSTM → [BatchNorm] → Dropout → Dense(relu) → Dense(5, softmax); widths, dropout, recurrent dropout, L2, batch norm, lr, batch size, loss tuned |
| GRU (alternative DL) | 30 days × 42 features | same layout with GRU cells |
| Ensemble | saved probabilities | soft/hard voting, fixed blends or stacking: whichever wins on validation (out-of-fold) |

The original specification (LSTM 128 → 64, dropout 0.2, Dense 32, Adam
1e-3, batch 64, patience 5) is kept as the `baseline` parameter set, for the
before/after diagnosis. Final models train for up to 50 epochs with early
stopping on validation loss (patience 3, best weights restored) and halve
the learning rate on a plateau. The loss is cross-entropy or focal loss
(`models/losses.py`, γ=2), chosen by the tuner. Tuned values:
`results/after_fix/best_params_*.json`.

**Class imbalance.** Balanced (inverse-frequency) class weights are applied
as per-row sample weights in all three models. XGBoost's `scale_pos_weight`
only exists for binary tasks, so per-row weights are the multi-class
equivalent. For LSTM/GRU, validation loss uses the same class weights, so
early stopping tracks the training objective. Focal loss adds the "focus on hard examples"
term on top. SMOTE was not used: synthetic 30-day sequences interpolated
between districts are not physically meaningful, and class weights reach the
same balance without inventing rows.

**Concept drift.** Optional recency weights (`--time-decay-tau`) multiply the
class weights by exp(−years before 2022-12-31 / τ). On validation, τ = 2 did
not beat no decay (macro F1 0.408 vs 0.411 for XGBoost), so it is off by default.

### Evaluation (`training/evaluate.py`)

Every model is scored on the same test rows with the same code. Reported
per model: accuracy, F1 (macro and weighted), precision and recall (macro and
weighted), per-class precision/recall/F1, the 5×5 confusion matrix, ROC-AUC
per class (one-vs-rest), training time and inference time.

- **Temperature scaling** (Guo et al. 2017). One temperature per model, fitted on validation log-loss. It fixes over- or under-confident probabilities (reported as log-loss and ECE before and after). It never changes the predicted class, so it does not move F1.
- **Decision offsets.** Argmax under-calls rare classes, so a per-class offset can be fitted on validation to maximise macro F1. Offsets fitted on one year can overfit, so they are first fitted on half of the validation districts and scored on the other half. They are applied only if they help there (mean gain ≥ 0.005). Test is never used. Plain-argmax results are always saved too (`test_uncalibrated`).
- **Macro averages cover the classes that occur.** Under the backend label Extreme never occurs, and counting it would add a constant 0. With `--vci` all five classes occur.

## Results

See **`results/after_fix/final_report.md`**. It covers the train/val/test
table with overfitting gaps, learning curves, confusion matrices, ROC curves,
feature importance, best hyperparameters, ensemble comparison, the deployed
model's robustness, an honest assessment and next steps.
`results/after_fix/overfitting_diagnosis.md` has the per-model diagnosis and
the leakage audit.

### Known data characteristics (combined_exports_v5, 4 Oct 2026)

- CHIRPS rainfall now covers 2016-2025 completely and 2026 up to 19 Aug. The earlier gap that left every split empty is gone.
- **Extreme drought never occurs** under the backend formula. NDVI is scaled from the full −1…1 range, and real district NDVI sits around 0.06-0.67, which keeps the score above 20. Normal (score ≥ 80) is about 0.5% of training rows and 1.6% of test rows.
- **Scores sit on a class boundary.** The test median score is 61 and the Watch/Moderate cut is 60, so many districts flip between those two classes from one fortnight to the next.
- **The test period behaves differently.** In 2016-2023 a Normal district is still Normal 14 days later only ~10% of the time. In 2024-2026 it is 52%. Persistence gains from this shift, and models trained on earlier years cannot anticipate it.
