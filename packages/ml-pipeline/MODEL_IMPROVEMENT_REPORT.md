# Drought model: why it loses to persistence, and what to fix

Status:
* **Task 1 (diagnosis): complete.**
* **Fix 1 (LST drift correction): applied and evaluated.** See the last section. The test F1-macro goes 0.453 → 0.455 on corrected labels, and the gap to persistence on the same labels narrows from −0.071 to −0.045. **The 0.60–0.65 target is not reached.**
* Further fixes (Task 2 B–E) have not been run.

Sections up to "Consequences for the fix plan" describe the model **before** the fix, `drought-catboost-v2-a1d2e403`.

Every number below is reproducible with:

```
cd packages/ml-pipeline
python -m training.diagnose_shift      # writes results/diagnosis/diagnosis.json
python -m training.leakage_audit       # future-data truncation test
```

**Model under test:** the deployed CatBoost, `drought-catboost-v2-a1d2e403` (`models/trained/catboost_model.cbm`), scored with the decision rule the API serves: temperature 0.868, then class offsets, both fitted on validation.

**Split:** train 2016-03-16 – 2022-12-17, validation 2023, test 2024-01-01 – 2026-08-05. Chronological, 119 districts, with each split purged where a label would cross its end.

**Persistence:** today's class is the forecast. The 486 test rows with no class today fall back to Moderate, the majority training class (the `compare.py` rule).

> Note on the figures quoted elsewhere: 0.453 (CatBoost) is this deployed model. 0.434 (XGBoost) and 0.528 (persistence) come from a *different* run, `results/split_75_10_15` (test 2025–26 only), whose persistence also drops rows with no class today instead of filling them. On the deployed split, persistence is **0.524**.

## Headline

| Split | Model F1-macro | Persistence F1-macro | Model − persistence |
|---|---:|---:|---:|
| Training (2016–22) | 0.556 | 0.436 | **+0.120** |
| Validation (2023) | 0.465 | 0.400 | **+0.065** |
| Test (2024–26) | 0.453 | 0.524 | **−0.071** |

The model beats persistence clearly for eight years, then loses only in 2024–26. A model that had "learned persistence" would track persistence in every period; this one does not. **Something about the test period is different, and most of it is in the satellite temperature record.**

## Biggest cause

**Daytime land-surface temperature (MODIS Terra, MOD11A2) reads progressively colder from 2023 onward, and the drought label rewards "colder than normal".** The label is `0.4·NDVI + 0.4·SPI-3 + 0.2·LST`, where the LST term is the anomaly against each district's 2016–22 monthly mean.

That anomaly averages −0.6 to +0.6 °C in every training year, then:

| Year | 2023 | 2024 | 2025 | 2026 |
|---|---:|---:|---:|---:|
| Mean LST anomaly | −1.8 °C | −1.9 °C | −3.3 °C | −5.2 °C |

The anomaly is already per district and per calendar month, so this is not seasonality. A whole country averaging 5 °C colder than normal for eight months is not plausible weather. Meanwhile **night-time** LST from the same sensor is flat or slightly warmer.

Days reading colder while nights read warmer is the pattern expected from **orbit drift of the Terra satellite**: its overpass time has been drifting earlier since orbit maintenance stopped (~2020). An earlier morning daytime pass sees a cooler surface; an earlier evening night-time pass sees a warmer one. This report does not prove the cause from inside the repository. The *effect* is measured below.

This drift reaches the **label**, not only the features:

* Removing the part of the LST anomaly that every district shares in a given month changes **27.6%** of test labels. The same operation changes 8.9% of training labels; that figure is the method's own baseline, since it also strips genuine nationwide weather.
* With the shared part removed, the test class mix goes from 55% Watch / 42% Moderate back to 32% / 64%, close to training's 35% / 60%.

So the test period's apparent shift toward "healthier" classes is largely produced by the instrument record. The model has never seen anomalies this cold, and the labels it is scored against have moved because of the same artefact.

In macro-F1 terms, nearly the entire deficit is one class:

| Class (test) | Share of rows | Model F1 | Persistence F1 | Contribution to macro gap |
|---|---:|---:|---:|---:|
| Normal | 1.6% | 0.259 | 0.511 | **−0.063** |
| Watch | 54.8% | 0.711 | 0.729 | −0.005 |
| Moderate | 42.5% | 0.666 | 0.647 | +0.005 |
| Severe | 1.1% | 0.177 | 0.209 | −0.008 |
| **Total** | | | | **−0.071** |

**Normal, 1.6% of test rows, accounts for 89% of the gap.** In training, Normal spells are brief: mean 5.9 days, and only 8% last 14 days or more, so persistence was nearly useless on them (F1 0.097). In test, scores pushed upward by the cold LST bias sit above the 80-point Normal floor for longer: mean spell 12.3 days, 22% lasting 14+ days. Persistence suddenly works for Normal (0.511). The model learned in 2016–22 that Normal does not last, and predicts accordingly.

## The six questions

### 1. Class distribution

| Split | Normal | Watch | Moderate | Severe | Extreme |
|---|---:|---:|---:|---:|---:|
| Training | 1,560 (0.5%) | 102,378 (35.0%) | 174,585 (59.7%) | 13,923 (4.8%) | 0 |
| Validation | 259 (0.6%) | 17,717 (42.5%) | 22,571 (54.2%) | 1,121 (2.7%) | 0 |
| Test | 1,844 (1.6%) | 62,084 (55.3%) | 47,138 (42.0%) | 1,210 (1.1%) | 0 |

Macro-F1 is averaged over the four classes present; Extreme is excluded, not scored as a fixed 0. Normal and Severe are each under 2% of test rows yet carry half the macro weight. Extreme is unreachable under the backend's fixed NDVI scaling (see `preprocess/target.py`).

Imbalance is real but **not new**: the deployed model already trains with balanced class weights (`training/config.py`, `CLASS_WEIGHT = "balanced"`) and validation-fitted class offsets. What *is* new is that the class mix itself moves. Normal triples and Severe falls by three-quarters between training and test, and the offsets fitted for 2023's mix are wrong for 2024–26's.

### 2. Confusion matrix (test, rows = true, columns = predicted)

| | Normal | Watch | Moderate | Severe |
|---|---:|---:|---:|---:|
| **Normal** | 702 | 1,114 | 28 | 0 |
| **Watch** | 2,710 | 40,815 | 18,193 | 366 |
| **Moderate** | 171 | 10,864 | 32,973 | 3,130 |
| **Severe** | 0 | 3 | 751 | 456 |

Errors are almost entirely between **adjacent** classes. Normal↔Moderate has 199 rows and Watch↔Severe 369, out of 112,276; Normal↔Severe is zero. The model is not confused in any alarming way. The costly errors are:

* **Normal under-recalled** (1,114 true Normal predicted Watch)
* **Watch over-predicted as Normal** (2,710), which makes Normal precision 0.196
* **Severe over-predicted** (3,130 Moderate called Severe), which makes Severe precision 0.115

The last is the validation-fitted offset expecting 2023's 2.7% Severe rather than test's 1.1%.

### 3. Model vs persistence, by class (test)

Share of each true class each method gets right:

| True class | Model right | Persistence right | Only model right | Only persistence right |
|---|---:|---:|---:|---:|
| Normal | 38.1% | 50.6% | 17.2% | **29.8%** |
| Watch | 65.7% | 72.4% | 7.4% | **14.0%** |
| Moderate | 69.9% | 65.3% | **15.9%** | 11.2% |
| Severe | 37.7% | 21.5% | **25.3%** | 9.1% |

* **Rows whose class changes within 14 days (31.5% of test):** the model is right on **35.9%**, persistence on 0% by construction. This is real forecasting skill.
* **Rows whose class stays the same:** the model is right on 80.9% versus persistence's 100%.

Persistence wins on aggregate because about two-thirds of rows don't change. The model's losses are concentrated in Normal and Watch, the two classes the LST bias inflates.

### 4. Feature importance and availability

There is no `score_lag_14` feature. The model does **not** lean on today's score or class: shuffling `drought_score` costs 0.010 validation F1, and `drought_class` 0.011.

Permutation importance below is measured on validation, never test. Every top feature is computable on the forecast date.

| Feature | Validation F1 drop when shuffled | Available at prediction time? |
|---|---:|---|
| `score_vs_clim` | 0.090 | Yes: today's score minus the district's training-years seasonal norm for today |
| `spi_3month` | 0.027 | Yes: trailing 90-day CHIRPS total |
| `evi` | 0.026 | Yes: MODIS composite, dated to the last day of its window (`available_after_days = 15`) |
| `score_clim_change` | 0.020 | Yes: seasonal norm 14 days ahead minus today, from training years only (calendar, not that year's future) |
| `score_clim_now` | 0.018 | Yes: as above |
| `rain_clim_next` | 0.013 | Yes: district's typical rainfall over the next 14 days, training years only |
| `rainfall_mm_rolling7` | 0.011 | Yes: trailing |
| `drought_class` | 0.011 | Yes: today |
| `drought_score` | 0.010 | Yes: today |
| `rainfall_mm_rolling30` | 0.008 | Yes: trailing |

The seasonal-climatology features use a leave-one-year-out table for training rows (`preprocess/horizon.py`), so a training row's own future never enters its features. The top feature, `score_vs_clim`, is built on the LST-contaminated score, which is one route by which the drift reaches the model.

### 5. Leakage from rolling, lag and fill operations

None found, checked two ways:

* **Code.** Every `rolling` is trailing with no `center=True`. Every `shift` is positive except the label's `shift(-14)` (`target.py:144`). Forward-fill is bounded by each product's cadence and only ever carries the past forward. There is no backward fill, and MODIS composites are re-dated to the day they become available.
* **Empirically.** Every observation after 2024-06-30 was deleted and the features rebuilt. All 47 features on all 23,840 earlier rows (8 districts) came out bit-identical. The cut is after `fit_end`, so clip bounds, the SPI fit and the climatologies are the same in both runs. The only rows that disappear are the 14 days before the cut, whose labels need post-cut data. The project's own audit (`results/after_fix/leakage_audit.json`, 6 districts) reached the same result.

### 6. Train/test distribution shift

Yes, and it is the main cause (see "Biggest cause"). By year:

| Year | Split | Normal | Watch | Moderate | Severe | Mean score | Mean SPI-3 | Mean LST anomaly (°C) | Model F1 | Persistence F1 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 2016 | train | 0.0% | 23.9% | 70.6% | 5.5% | 53.9 | −0.07 | +0.58 | 0.581 | 0.341 |
| 2017 | train | 0.1% | 30.4% | 67.2% | 2.4% | 54.7 | −0.07 | +0.31 | 0.452 | 0.353 |
| 2018 | train | 0.2% | 19.0% | 74.8% | 6.0% | 52.1 | −0.42 | +0.32 | 0.522 | 0.405 |
| 2019 | train | 0.7% | 55.3% | 43.5% | 0.4% | 60.1 | +0.46 | −0.63 | 0.475 | 0.381 |
| 2020 | train | 1.1% | 47.5% | 50.1% | 1.4% | 59.7 | +0.39 | −0.54 | 0.502 | 0.401 |
| 2021 | train | 0.1% | 24.5% | 68.4% | 7.0% | 53.2 | −0.37 | +0.10 | 0.555 | 0.449 |
| 2022 | train | 1.5% | 42.6% | 44.8% | 11.1% | 56.5 | +0.07 | −0.07 | 0.566 | 0.429 |
| 2023 | val | 0.6% | 42.5% | 54.2% | 2.7% | 57.0 | −0.35 | −1.81 | 0.465 | 0.400 |
| 2024 | test | 0.4% | 52.3% | 46.3% | 1.1% | 59.7 | +0.02 | −1.89 | 0.398 | 0.396 |
| 2025 | test | 3.5% | 48.7% | 46.1% | 1.7% | 59.7 | −0.30 | −3.26 | 0.507 | 0.555 |
| 2026 (Jan–Aug) | test | 0.7% | 71.4% | 27.8% | 0.0% | 63.6 | −0.07 | −5.17 | 0.339 | 0.440 |

* **SPI-3 does not drift.** It is standardised against 2016–22 rainfall, and 2024–26 rainfall is within the training range (SPI means −0.30 to +0.02; training years span −0.42 to +0.46). The rainfall side of the label is sound.
* **LST does drift**, monotonically, from 2023. The years with the coldest anomaly (2026) or the most Normal rows (2025) are where the model loses to persistence.
* The years where SPI is high (2019–20) are the only training years with a similar "healthier" class mix. There the model *beat* persistence by about 0.1, because the cause there was rain the model could see.

## What this means for the target of F1 0.60–0.70

Score-noise ceiling: give a model the **true** score 14 days ahead plus Gaussian forecast error, and classify with the label's own bands.

| Forecast error (score points, sd) | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Test F1-macro | 0.937 | 0.866 | 0.795 | 0.723 | 0.657 | 0.596 | 0.544 |

* "No change" has an error of **7.7 points**.
* **25%** of test rows sit within 2 points of a class boundary, and **55%** within 5.
* **F1 0.60–0.70** needs a 14-day score forecast with error of about 4.3–6 points, i.e. **22–44% better than "no change"**. That is ambitious but not absurd.
* **0.90** would need an error of about 1.5 points, roughly five times better than "no change". That is not credible for a 14-day forecast of a satellite-derived index, and a claim of it should be treated as a symptom of leakage.

## Test-set isolation: what was and wasn't touched

* **Clean in code.**
  * Hyperparameter search drops the test split before anything runs (`training/tune.py:64`).
  * The kept seed is the best on **validation** (`training/seeds.py`). Seed 43 was best on validation, 0.4477 vs 0.4466 and 0.4438.
  * Temperature and class offsets are fitted on validation (`training/evaluate.py:190-194`).
  * Early stopping uses validation.
* **Caveat to state plainly.** The test distribution was inspected during feature design: `preprocess/horizon.py` cites the "test median 61" as the motivation for the momentum and seasonal-expectation features. That is indirect (no test label was fitted on), but it means 2024–26 is no longer a pristine holdout for *design* decisions.
* **Recommendation for Tasks 2–3.** Do all further development on validation only, and score 2024–26 once at the end. For a number nobody has looked at, re-export the observations: the current export stops at 2026-08-29. If ingestion has continued since then, the new months would be a genuinely unseen holdout.

## Consequences for the fix plan (Task 2)

The original plan ranked class imbalance first. The evidence ranks things differently:

1. **The LST drift is the first lever, and it is a data/label problem, not a model problem.** No class weight or hyperparameter can make a model trained on −0.6..+0.6 °C anomalies interpret −5 °C correctly, and the test labels themselves move with the artefact. Options, in increasing cost:
   * a. **De-bias the LST anomaly in preprocessing**: remove the cross-district shared component, or standardise each district's anomaly against a trailing window instead of a fixed 2016–22 norm. This changes the label definition, so the backend's drought score should be changed to match.
   * b. **Use night-time LST** (stable here) or a day/night mean as the LST term.
   * c. **Switch the LST source** to a sensor without the drift (e.g. ERA5-Land 2 m temperature). This needs new ingestion and a backfill.
2. **Class offsets** are fitted for 2023's class mix; they should be refitted, or replaced with prior-shift-robust thresholds, once the label is fixed. This is cheap.
3. **Class weighting** is already applied, so its marginal gain is likely small. It will still be measured, as the plan asks.
4. **Residual model** (predict the 14-day score change, then classify). The ceiling table shows this is the natural formulation, since class errors are driven by score error. Worth trying after the label is stable.
5. **Hyperparameter tuning**: last, and on validation only.

Item 1 changes what "drought class" means in the product as well as in training, so it needs a decision from the team before Task 2 starts.

## Fix 1: country-wide LST drift correction (applied)

### What changed

The LST anomaly the label uses now has the slow, country-wide part removed:

```
shared(t)          = mean over all districts of the LST anomaly on day t
drift(t)           = mean of shared() over the 365 days up to and including t
corrected anomaly  = district anomaly − drift(t)
```

* **Causal.** It uses only days up to the forecast date. The project's truncation audit still passes with the correction in place (`results/after_fix/leakage_audit.json`).
* **Window chosen before any result was seen.** 365 days was picked on physical grounds: an orbit drift lasts years, a heat wave lasts weeks. It was not tuned. With under 90 days of history no correction is made; that affects only the first weeks of the record, which have no SPI-3 and so no label.
* **What it removes, and the cost.** It removes an artefact every district shares. It also removes a genuinely hot or cold year across the whole country. A 3-week nationwide heat wave keeps about 95% of its anomaly (`tests/test_lst_drift.py`).
* **Where it applies.**
  * Training label and features: `preprocess/features.py` (`lst_shared_drift`, `PipelineConfig.lst_drift_window_days`, CLI `--lst-drift-window`, 0 = off).
  * Served features: through the same code (`serving/live_features.py`). `batch_predict` reads the window from the trained model's metadata, so an older model is still fed the uncorrected feature.
  * The product's weekly drought score: `backend/app/services/features/drought_job.py`, calculation version `d1` → **`d2`**.
  * The formula in `drought_service.py` is unchanged; it takes the anomaly as an input. The backend's monthly LST baselines are rebuilt from all stored years rather than fixed to 2016–22, so the stored score and the training label share the formula and the drift correction but not the exact climatology. That difference predates this fix.
* **Unchanged.** Horizon (14 days), features (47), CatBoost hyperparameters, seeds (42/43/44), selection of the kept seed on validation, and fitting of the decision rule on validation.

### Effect on the labels (the fix's signature)

| Split | Target labels changed | Mean LST anomaly before → after | Class mix after (N/W/M/S) |
|---|---:|---|---|
| Training 2016–22 | **3.7%** | −0.00 → −0.04 °C | 0.5 / 35.1 / 59.9 / 4.4% |
| Validation 2023 | 11.5% | −1.81 → −0.72 °C | 0.5 / 32.1 / 64.0 / 3.5% |
| Test 2024–26 | **21.1%** | −3.17 → −0.62 °C | 0.8 / 37.9 / 58.1 / 3.1% |

Both criteria (training < 5%, test > 20%) are met, and `tests/test_lst_drift.py::test_fix_signature_on_the_real_export` checks them on every run. The test margin is narrow (21.1% vs 20%), and it was not widened by changing the window.

The residual −0.6 °C in test is expected: a trailing one-year mean lags a drift that is still growing (by year, the residual is 0.0 °C in 2024, −0.96 °C in 2025 and −1.05 °C in 2026).

### Result

| | Training | Validation | Test |
|---|---:|---:|---:|
| CatBoost F1-macro, before (old labels) | 0.556 | 0.465 | 0.453 |
| Persistence, before (old labels) | 0.436 | 0.400 | 0.524 |
| **CatBoost F1-macro, after (corrected labels)** | **0.535** | **0.441** | **0.455** |
| Persistence, after (corrected labels) | 0.424 | 0.382 | 0.500 |
| Model − persistence, before → after | +0.120 → +0.111 | +0.065 → +0.059 | **−0.071 → −0.045** |

* **Seed spread, test F1-macro:** 0.4554 / 0.4574 / 0.4554 (mean 0.4561, sd 0.0009). The kept seed, 42, was best on validation by 0.0001 over seed 44, effectively a tie.
* **Overfitting gap** (train − validation): 0.094, under the 0.10 limit.
* **Accuracy and calibration:** test accuracy 0.629 and ROC-AUC 0.842. Temperature 0.881. The validation-fitted class offsets failed their own held-out check this time and are not applied, so served equals argmax.
* **Comparability.** Before and after are scored against **different labels**: the fix changed what is being predicted. The like-for-like comparison is each model against persistence on its own labels, the last row.

Test confusion matrix after the fix (rows = true, columns = predicted):

| | Normal | Watch | Moderate | Severe |
|---|---:|---:|---:|---:|
| **Normal** | 361 | 532 | 10 | 1 |
| **Watch** | 1,711 | 27,009 | 13,026 | 849 |
| **Moderate** | 335 | 15,182 | 41,054 | 8,681 |
| **Severe** | 0 | 18 | 1,292 | 2,215 |

Per class on test, after the fix:

| Class | Model P / R / F1 | Persistence F1 | Contribution to the macro gap |
|---|---|---:|---:|
| Normal | 0.150 / 0.399 / 0.218 | 0.412 | −0.048 |
| Watch | 0.632 / 0.634 / 0.633 | 0.581 | **+0.013** |
| Moderate | 0.741 / 0.629 / 0.681 | 0.701 | −0.005 |
| Severe | 0.189 / 0.628 / 0.290 | 0.308 | −0.004 |

By test year (model / persistence):

| Year | Before fix | After fix |
|---|---|---|
| 2024 | 0.398 / 0.396 | **0.397 / 0.371**: model ahead |
| 2025 | 0.507 / 0.555 | 0.499 / 0.527: persistence ahead |
| 2026 (Jan–Aug) | 0.339 / 0.440 | **0.370 / 0.364**: model ahead |

On rows whose class changes within 14 days (35.9% of test), the model is right on **37.9%**; persistence is right on none of them.

### Honest reading

1. **The fix did what a label fix should do.** The test labels' class mix returns to the training mix, the cold-anomaly artefact falls from −3.2 to −0.6 °C, and the model now beats persistence in two of the three test years. The remaining loss is concentrated in 2025 and in one class.
2. **It did not raise the absolute F1, and the 0.60–0.65 target is not met.** Removing the artefact made the test labels *harder to predict* as well as more correct. "No change" now misses the 14-day score by 8.7 points instead of 7.7. One plausible reading, not tested here, is that the clipped cold anomaly (pinned at the −5 °C bound in 2026) had been holding the LST term constant and the score artificially steady. On the score-noise ceiling (re-measured on corrected labels), F1 0.60 needs a forecast error of about 6.2 points, roughly 30% better than "no change", and the current model is not there.
3. **Normal still drives most of the remaining gap** (−0.048 of −0.045). Normal is 0.8% of test rows. In test, Normal spells still last twice as long as in training (mean 10.9 vs 5.7 days), so persistence works for Normal in 2024–26 and did not in 2016–22. Whether that is residual drift (the trailing window lags) or genuine weather cannot be separated with this data.
4. **Stated plainly for the examiner:** the drought class changes slowly enough that persistence is a strong baseline. After correcting a satellite artefact, CatBoost beats persistence on 2024 and 2026, on the Watch class, and on every row whose class changes, but not on aggregate 2024–26 macro F1 (0.455 vs 0.500).

### Not done, and possible next steps (validation-only)

* Raw LST inputs (`lst_day_c` and its lags and rolling means) still carry the drift. Only the anomaly the label uses was corrected, as specified. Correcting them too is a consistent, cheap next experiment.
* The other candidate models (LightGBM, Random Forest, TabNet, CNN, …) were trained on the old labels. They have been removed from the deployed card's comparison until retrained.
* The product's stored weekly drought scores are still calculation `d1` until the drought job is re-run over past weeks. Until then, the history page mixes `d1` and `d2` rows.
* The residual-score formulation (Task 2B), feature additions (2C) and tuning (2D) were not run.
