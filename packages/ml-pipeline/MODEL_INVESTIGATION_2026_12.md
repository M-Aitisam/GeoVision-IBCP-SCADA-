# Drought forecast model: overfitting, class-wise generalisation and temporal robustness (December 2026)

Model under investigation: **drought-catboost-v2-a4bf76ca** (CatBoost classifier, 47 inputs, 7-day horizon, 119 districts).
Previous live model: drought-catboost-v2-9c6edeab. A second round (6 December 2026: baselines, other model families, new inputs, per-year guardrails) is section 20.

## Summary

* **Why the test score fell.** The fall from 0.636 validation macro F1 to 0.499 on the test year has two causes.
  * Label shift: Normal fell to 41 of 43,320 days and Severe to 1.3% of days.
  * The classifier's overfitting of Normal: its ×75 class weight turns a rare class into false alarms.

  There is no leakage, and no pipeline fault was found (sections 1–8).
* **The repair.** Forecast the drought score and read the class from its band, instead of classifying. This removes the class weights. It also drops the five almost-never-observed Sentinel inputs and corrects the drifting MODIS day-LST inputs.
  * It was selected on three walk-forward validation years only.
  * It scored 0.578 against 0.562 for a4bf76ca's settings (section 9).
* **The one test-year evaluation.** The candidate (68dfa6d4) against a4bf76ca:
  * macro F1 0.538 against 0.499 (+0.039, 95% interval +0.016 to +0.063);
  * accuracy 0.815 against 0.772;
  * Severe precision 0.50 against 0.25;
  * 64% fewer false Normal calls.

  It also beats "no change" and 9c6edeab (section 11).
* **Not accepted under the criteria frozen in advance.** Its Normal precision is lower: 2 of 90 Normal calls were right, against 10 of 256. On 41 Normal days that difference is not statistically detectable (Fisher p = 0.74), but the rule was set before the test and is applied as written (section 16).
  * The same weakness was visible in validation. In 2023-24, the validation year with few Normal days, the candidate's configuration got 0 of 8 Normal calls right against 8 of 121. The pre-registered guardrail compared three-year means and missed it (sections 3, 9).
* **What changed in production.** a4bf76ca is still served and 9c6edeab is still the rollback copy. The weekly retrain now uses the same class-wise gate. Without it, the weekly retrain would have promoted this candidate on macro F1 alone. Promoting it anyway is the project owner's decision (section 17).

How this investigation was run:

* **Development data only, until the end.** The test year from 24 Sep 2025 to 23 Sep 2026 (43,320 rows) was not read for any decision.
  * Every comparison in sections 1 to 10 uses walk-forward folds that end before it.
  * The holdout was scored once, after the configuration was frozen (section 16).
* **Walk-forward folds.** Each fold trains on every labelled row from 3 Dec 2016 up to the validation year, with a 7-day embargo. It early-stops on the last 180 days of that window, then is scored on the next year:

  | Fold | Training rows | Validation year | Validation rows |
  |---|---|---|---|
  | 1 | 251,301 | 25 Sep 2022 – 17 Sep 2023 | 40,835 |
  | 2 | 292,969 | 25 Sep 2023 – 16 Sep 2024 | 41,298 |
  | 3 | 335,100 | 24 Sep 2024 – 16 Sep 2025 | 42,530 |

* **The selection rule was fixed before any run.**
  * The primary score is the mean leave-one-fold-out (LOFO) served macro F1. Each fold is scored at the decision setting chosen on the other two folds.
  * Guardrails against the baseline:
    * Watch and Moderate F1 drop by no more than 0.01.
    * Normal and Severe precision do not drop.
    * The worst fold drops by no more than 0.01.
  * Ties (within 0.002) go to the configuration with fewer inputs.
* **Reproducing the work.** Code: `training/experiments.py` (framework), `training/audit_drought.py` (audit), `training/final_holdout.py` (the one holdout evaluation), `training/investigation_figures.py` (figures). Raw outputs: `results/investigation_2026_12/`.

## 1. Root cause of overfitting

**There is overfitting, but it is specific to one class, not general.** Three observations from the learning curves of the production configuration (E00: balanced class weights, early stopping) show this:

* **The probabilities do not overfit.** Validation log loss falls steadily until early stopping on all three folds:
  * 0.769 → 0.673 (fold 1);
  * 0.766 → 0.570 (fold 2);
  * 0.815 → 0.653 (fold 3).

  Early stopping stops at 270, 1,154 and 725 trees.
* **The Normal class overfits.** It is weighted ×74.7 because it is 0.49% of training rows. On fold 2 (validation year 2023-24), Normal training F1 rises from 0.19 to 0.46 over 1,154 trees, but Normal validation F1 only moves from 0.06 to 0.11. The other classes' training and validation curves move together.

  With a ×75 weight, each of the 1,637 Normal training rows counts as much as 75 Moderate rows. The trees therefore carve out small regions around individual Normal days. Those regions reproduce on the training data and rarely recur a year later.
* **The served train–validation gap.** Averaged over the three folds, macro F1 on the rows the model was fitted on is 0.680 against 0.5615 on the next year. That is a gap of 0.118 (raw argmax, no decision rule: 0.599 against 0.540). The investigated model's card reports 0.643 training against 0.636 validation. That comparison is flattering because its validation year (2024-25) was also its early-stopping set. Section 2 has the walk-forward view.

**Two smaller contributors:**

* **Sentinel memorisation.** The five Sentinel-1/2 inputs exist on 2.5% of training rows (8,463, mostly in the 2016-17 and 2023-24 years) and almost nowhere since. They contribute little in total (importance 0.56 of 100), but the trees memorise those rows:
  * a4bf76ca uses them in 100 of its 5,550 splits;
  * blanking them changes 961 training predictions;
  * accuracy on those rows falls from 0.790 to 0.769. In other words, the model scores better on rows where it can use inputs that will never be present again.
* **Early stopping on the scored year.** The production retrain early-stops on its validation year and then reports that year. Run E01 does exactly that on each fold. Compared with E00, which is identical except for an independent early-stopping window, it scores 0.5792 against 0.5615 LOFO macro F1. By fold:

  | Fold | E01 | E00 | Optimism |
  |---|---|---|---|
  | 1 | 0.5915 | 0.5453 | +0.046 |
  | 2 | 0.4966 | 0.4954 | +0.001 |
  | 3 | 0.6496 | 0.6437 | +0.006 |

  The card's validation figure is therefore a best case. It is also why the earlier walk-forward comparison that chose the production settings (0.5865 mean, in `training/compare_retrain.py`, which early-stopped on each validation year) read higher than any honest fold score here. E01 is a diagnostic run and was excluded from selection.

**Not causes:**

* Excessive iterations: the validation loss is still falling.
* Depth: depth 8 is worse and widens the gap (section 9).
* District memorisation: there is no district identifier among the inputs. Unseen-district results are in section 6.

## 2. The training / validation / test macro F1 gap (0.643 / 0.636 / 0.499)

**The test year is a hard year for macro F1, not a broken model.**

* **Year-to-year spread.** Scored the same way, the configuration's three walk-forward years give served macro F1 0.545, 0.495 and 0.644. The 2023-24 year (0.495) is already as low as the test year (0.499). The validation figure on the card (0.636) is the best of these years.
* **The drop sits in Normal and Severe.** Macro F1 is the plain mean of four per-class F1 scores. On the test year the mean is (0.067 + 0.792 + 0.777 + 0.359) / 4 = 0.499:
  * Watch and Moderate (0.79, 0.78) are at their usual level;
  * the drop is Normal (0.067) and Severe (0.359).
* **Normal is almost absent from the test year:**
  * 41 rows out of 43,320 (0.09%);
  * against 1.83% in the 2024-25 validation year and 0.12% in 2023-24 (section 5).

  With 41 positives, the Normal F1 of any model is dominated by how many false Normal calls it makes. Its standard error is large: a 95% interval for a recall measured on 41 rows spans about ±0.13.
* **Severe fell from 5.2% of rows to 1.3%** (558 rows). With the same false-positive rate on the other classes, precision falls with prevalence; this is a base-rate effect.

Neither drop requires the model to have changed. Both come from the label mix of the test year (label shift), on top of the class-specific overfitting in section 1, which makes false Normal calls expensive.

## 3. Why Normal predictions are poor

* **It is rare and transient.**
  * Normal is 0.49% of training rows.
  * A Normal spell lasts 5.7 days on average in training, and only 20.4% of Normal days are still Normal 7 days later.
  * In the 2024-25 year spells were longer (9.9 days) and 66.7% persisted.

  The class is a moving target: an excursion of the score above 80 that usually reverts within a week.
* **It is concentrated and moves around.** Normal days occur in 100 of 119 districts in training, but in only 30 districts in the validation year. The top five districts account for 36% of them.
* **The class weight turns rarity into false alarms.** The balanced weight (×74.7) tells the model that missing one Normal day costs as much as 75 wrong Moderate days. The model therefore calls Normal whenever the score is near 80. On the test year a4bf76ca made about 256 Normal calls for 41 Normal days and got 10 right (precision 3.9%, recall 24.4%).
* **Decision thresholds alone do not repair it.** On the classifier folds, the best per-class correction of the weighted probabilities reaches Normal precision 0.28 at recall 0.43. A Normal call is still wrong 72% of the time.

**What changes when Normal is not classified.**

* The score-regression model forecasts the score, and Normal is simply "forecast above 79.5". It has no class weight to over-learn.
* Averaged over the three walk-forward years, its Normal precision is 0.515 against 0.279 for the classifier. Normal recall is lower: 0.254 against 0.429. Normal F1 is about the same (0.318 against 0.334).
* **The average hides a weakness in years with few Normal days.** By year:

  | Validation year (Normal days) | Score regression: right / Normal calls | Classifier: right / Normal calls |
  |---|---|---|
  | 2022-23 (198) | 35 / 45 (0.78) | 88 / 376 (0.23) |
  | 2023-24 (50) | 0 / 8 (0.00) | 8 / 121 (0.07) |
  | 2024-25 (778) | 456 / 594 (0.77) | 531 / 988 (0.54) |

  * When Normal days are common, a regression Normal call is right three times in four, against a quarter to a half for the classifier.
  * When they are rare, the regression almost never forecasts Normal and finds none. The classifier keeps calling Normal and finds a few, at a high false-alarm cost.
  * The test year, with 41 Normal days, behaved like 2023-24 (section 14).
* **Neither model forecasts Normal usefully when it is rare.** The classifier's Normal calls in such a year are still wrong more than 90% of the time.

## 4. Why Severe precision is poor

* **The confusions are with Moderate.** Across all classifier errors on the folds, 99.5% are between adjacent classes, and half of them (49%) fall within 3 score points of a class floor. 30% of rows are that close. Severe (score 20–39) borders only Moderate, so every Severe error is a Moderate/Severe confusion around a score of 40.
* **Severe is short-lived.** It is 4.4% of training rows. Spells last 7.8 days and only 42% of Severe days persist a week. Severe predicted from today's state alone is often already over by the target day.
* **The weight (×7.1) and the test-year base rate compound.** The weight pushes the classifier to call Severe early near the 40 floor. When Severe prevalence then fell from 5.2% to 1.3% in the test year, the same calling behaviour produced 25% precision at 64% recall.
* **The regression model is more precise.** It forecasts the size of the coming score change, instead of counting how often Severe followed similar days. It is right more often when the class changes (33% against 26%) and on rows 5–10 points from a floor (11.0% error against 14.5%). Fold-mean Severe values for the classifier and the regression model:

  | Fold-mean Severe | Classifier | Regression |
  |---|---|---|
  | Precision | 0.364 | 0.456 |
  | Recall | 0.477 | 0.500 |
  | F1 | 0.408 | 0.477 |

  Unlike Normal (section 3), the Severe precision gain holds in every year. Classifier first, regression second:

  * 2022-23: 0.34 against 0.42;
  * 2023-24: 0.35 against 0.43;
  * 2024-25: 0.40 against 0.52.

## 5. Temporal distribution shift

Years run from 24 Sep to 23 Sep, the split's own yearly boundary, and are named by the year they start in (2024 = 24 Sep 2024 – 23 Sep 2025). Label figures are for development years only. The test year appears only as class counts, which were known before this investigation, and as raw input values, which carry no label.

* **Label shift.** Class prevalence moves far more than the inputs do:

  | Year (from 24 Sep) | Normal % | Severe % | Mean score | Mean SPI-3 |
  |---|---|---|---|---|
  | 2017 | 0.24 | 4.12 | 52.9 | −0.40 |
  | 2018 | 0.64 | 1.97 | 57.4 | +0.20 |
  | 2019 | 0.62 | 2.17 | 59.5 | +0.45 |
  | 2020 | 0.16 | 6.58 | 53.4 | −0.29 |
  | 2021 | 1.46 | 10.44 | 55.9 | −0.03 |
  | 2022 | 0.48 | 2.90 | 56.6 | −0.16 |
  | 2023 | 0.12 | 2.87 | 55.1 | −0.15 |
  | 2024 | 1.95 | 5.07 | 55.1 | −0.32 |
  | Test year (counts only) | 0.09 | 1.29 | – | – |

  Rare-class prevalence swings by a factor of 5 to 10 between years with ordinary rainfall. This is the main reason macro F1 varies between years.
* **Covariate shift in day LST: a sensor artefact.** Raw MODIS day LST, against the 2016–22 normal for the same district and month, reads −1.5 °C in 2022-23, −1.8 in 2023-24, −2.5 in 2024-25 and −4.9 in the test year (inputs only). Night LST from the same sensor reads +0.3, +0.7, +1.4 and +1.5. This is the signature of Terra's drifting overpass time.

  The label's LST anomaly already removes this drift (a trailing 365-day country-wide mean). The raw day-LST inputs did not. They are the most shifted inputs between training and validation: an adversarial classifier separates the two periods with AUC 0.56 on raw day LST, against 0.50–0.53 for most inputs and 0.587 for SPI-3. The investigation added drift-corrected copies of the raw day-LST inputs (`*_dc`, section 8).
* **Concept shift in persistence.** How often a class persists a week changes between years: Normal 0.20 in training against 0.67 in 2024-25, Watch 0.72 against 0.63, Severe 0.42 against 0.47. A model that leans on today's class is therefore calibrated for an average year.
* **Not the cause: data collection.**
  * Observations per district-day are stable in every year: MODIS NDVI and EVI 0.063 (16-day composites), LST 0.126 (8-day), CHIRPS 1.0.
  * Clipping shares are stable (1–3%), except night LST: 1.6% in 2021-22 rising to 4.9% in the test year, which follows its warm drift.
  * CHIRPS for 2026 is 83% complete, so labels end on 23 Sep 2026. There are no labelled rows after the test year, so no new prospective test period can be formed yet (section 19).

![Class share by year](docs/investigation_2026_12/class_distribution.png)

*Share of each class per year (24 Sep – 23 Sep). Rare-class prevalence moves 5–10× between ordinary years. The hatched bar is the test year's class counts, the only test-year label information used before the holdout evaluation.*

![Day and night LST against the 2016–22 normal](docs/investigation_2026_12/lst_drift.png)

*Raw MODIS day LST drifts cooler and night LST warmer against the 2016–22 normal for the same district and month: Terra's overpass-time drift. The last point is the test year's inputs (no labels).*

**Verdict.** The test-year decline is mainly **label shift**: Normal almost disappears and Severe falls to a quarter of its usual rate, within normal year-to-year variability. It is amplified by the classifier's class-specific overfitting, with a smaller covariate shift from the day-LST sensor drift. There is no evidence of leakage (section 7) or of a pipeline change.

## 6. District-level generalisation

Two separate questions:

* How evenly does the model perform across the 119 districts it is trained on?
* Does it work in a district it has never seen?

All 119 districts are kept in every figure; none was removed for being weak.

**Per-district performance on the walk-forward folds.**

* **Method.** Served macro F1 per district, for each validation year at that year's leave-one-fold-out setting, then averaged over the three years. Results: `results/investigation_2026_12/district_analysis.json`.
* **Why the figures run higher than the overall score.** A district's macro F1 is averaged only over the classes that occur in it. Many districts have no Normal days in a given year. Per-district figures are therefore higher than the overall macro F1 and should be compared with each other, not with it.

| Served macro F1 per district (119 districts, mean of 3 years) | E00 (production settings) | R01 (selected) |
|---|---|---|
| Mean | 0.589 | 0.589 |
| Minimum | 0.428 | 0.436 |
| 10th percentile | 0.509 | 0.512 |
| Median | 0.591 | 0.586 |
| 90th percentile | 0.677 | 0.675 |
| Maximum | 0.731 | 0.772 |

**The selected model is not better or worse district by district.**

* Paired over the same district-years, the mean difference R01 − E00 is −0.0002. The bootstrap 95% interval over districts is −0.006 to +0.006.
* 65 districts are higher and 54 lower.
* R01's gain in overall macro F1 (0.5777 against 0.5615) comes from fewer false Normal and Severe calls across the country (sections 3, 4), not from a group of districts.
* Of the ten weakest districts under E00, R01 raises eight and lowers two:
  * Malir +0.065, Bajaur +0.040, Killa Saifullah +0.033, Karachi West +0.032;
  * Kurram −0.003, Dadu −0.009.

**The weakest districts.**

| District (province) | Served macro F1, R01 | Accuracy | Normal / Watch / Moderate / Severe share of days |
|---|---|---|---|
| Gwadar (Balochistan) | 0.436 | 0.749 | 0.9% / 28% / 70% / 1.0% |
| Tharparkar (Sindh) | 0.470 | 0.687 | 1.9% / 52% / 46% / 0.4% |
| Bahawalnagar (Punjab) | 0.476 | 0.773 | 1.8% / 45% / 52% / 0.8% |
| Chagai (Balochistan) | 0.480 | 0.793 | 0% / 22% / 77% / 1.2% |
| North Waziristan (FATA) | 0.481 | 0.761 | 0% / 20% / 76% / 4.0% |
| Jhang (Punjab) | 0.486 | 0.739 | 1.0% / 39% / 58% / 2.2% |
| Vehari (Punjab) | 0.493 | 0.792 | 1.1% / 43% / 54% / 2.0% |
| Kurram (FATA) | 0.497 | 0.794 | 0% / 18% / 77% / 5.1% |
| Dadu (Sindh) | 0.498 | 0.827 | 0% / 20% / 78% / 1.4% |
| Bannu (NWFP) | 0.503 | 0.789 | 0% / 20% / 77% / 2.1% |

**What the weak districts have in common.** They are not districts the model gets mostly wrong: accuracy is 0.69–0.83, close to the national 0.77 (R01, mean of the three years). Each has a rare class on a handful of days per year (1–2% Normal or Severe). A district-year with, for example, four Severe days scores Severe F1 of 0 if those four are missed, and that single zero takes a quarter off its macro F1.

Across district-years, served macro F1 correlates with:

* the number of classes present: Spearman −0.39;
* the share of Normal days: −0.21.

It does not correlate with the number of rows (0.05). The weak districts are the ones whose year contained a few rare-class days. They are not a region or a terrain type the model fails on: the ten weakest span all five provinces with more than one district.

**Province means** (R01, served macro F1, mean over districts):

| Province | Districts | R01 | E00 |
|---|---|---|---|
| Balochistan | 26 | 0.585 | 0.578 |
| FATA | 13 | 0.568 | 0.583 |
| Islamabad | 1 | 0.731 | 0.681 |
| North-West Frontier | 24 | 0.609 | 0.611 |
| Punjab | 34 | 0.577 | 0.581 |
| Sindh | 21 | 0.594 | 0.588 |

Province names are as stored in the district boundary data. No province differs from the national mean by more than about 0.02, apart from Islamabad, a single district.

**Unseen districts.**

* **Method.** The 119 districts were split into five random groups (seed 42). For each group, a model was trained with the selected configuration on the other four groups only, then scored on the held-out group's validation year (2024-25). It is compared with the same configuration trained on all districts and scored on the same rows: the 42,530 rows of that year, with the same decision setting.

| 2024-25 validation year, served | Trained without the district | Trained with it |
|---|---|---|
| Macro F1 | 0.6737 | 0.6762 |
| Accuracy | 0.7797 | 0.7781 |
| Normal P / R / F1 (support 778) | 0.773 / 0.560 / 0.650 | 0.767 / 0.589 / 0.666 |
| Watch P / R / F1 (support 12,386) | 0.762 / 0.598 / 0.670 | 0.761 / 0.598 / 0.670 |
| Moderate P / R / F1 (support 27,169) | 0.805 / 0.888 / 0.845 | 0.804 / 0.885 / 0.843 |
| Severe P / R / F1 (support 2,197) | 0.524 / 0.537 / 0.530 | 0.513 / 0.540 / 0.527 |

* **Per-district change** (without minus with): median +0.0001, 10th to 90th percentile −0.021 to +0.025. Only 3 of 119 districts lose more than 0.05.
* **Interpretation.** The model has not learned the districts themselves. It learned how the score responds to rainfall, vegetation and temperature, and that carries over to a district it was never trained on. There is no district identifier among its inputs.

**Geographic inputs.**

* **E18** added each district's centroid latitude and longitude (from the stored district boundaries) to E06's inputs. It scored 0.548 against 0.560 without them and had the widest train–validation gap of any run (0.147 against 0.127). Location let the trees memorise district histories rather than generalise.
* **Separate regional models** were not built. The unseen-district result shows no shortfall for them to recover.
* The selected model uses no geographic inputs.

## 7. Data leakage audit

**No leakage was found.** Checks on the 379,296 development rows (`training/audit_drought.py`, `results/investigation_2026_12/audit.json`):

| Check | Result |
|---|---|
| Duplicate (district, date) rows | 0 |
| District identifiers | 1:1 between region_id and district name |
| Drought score recomputed from its three components | 0 mismatches |
| Class recomputed from the score (floors 80 / 60 / 40 / 20) | 0 mismatches |
| Target equals the district's class exactly 7 days later | 375,376 rows compared, 0 mismatches |
| Backend constants (weights 0.4 / 0.4 / 0.2, floors) equal the pipeline's | yes |
| Fitted statistics (clip bounds, SPI gamma, LST and score climatologies) | fitted on data up to 31 Dec 2022 only. Training years use leave-one-year-out climatology. |
| Split separation | 7-day embargo between training, validation and holdout, so no label crosses a boundary |
| Truncation test | data cut at 30 Jun 2024 and 30 Jun 2025, every feature rebuilt from the truncated history |

**Truncation test result:** all 48 inputs (and the 8 transition features) are bit-identical to the full-history build, on 355,396 and 398,736 rows respectively. No feature reads a day after its own date.

**Legitimate inputs that are not leakage.** Today's `drought_score` and `drought_class` are inputs; the target is the class 7 days later. They describe the present, are known on the forecast date, and are the strongest predictors, as they should be for a 7-day forecast.

**A label-design fact, not a leak.** Extreme (score below 20) cannot occur. The NDVI component never falls below 53.2 because NDVI is scaled from [−1, 1], so the minimum score is 23. Extreme has no rows and no metrics anywhere in this report.

## 8. Feature quality

**Importance.** CatBoost PredictionValuesChange, mean of the three folds of the baseline classifier. Top inputs:

| Input | Importance |
|---|---|
| spi_3month | 13.6 |
| drought_score | 11.2 |
| day_of_year | 8.4 |
| score_clim_change | 5.9 |
| score_vs_clim | 5.9 |
| rain_clim_next | 4.9 |
| rainfall_mm_rolling7 | 3.6 |
| evi | 3.4 |
| drought_class | 3.3 |
| rain_carryover | 3.3 |

Weakest inputs:

| Input | Importance |
|---|---|
| s2_evi | 0.001 |
| backscatter_vh | 0.002 |
| s2_ndvi | 0.003 |
| rainfall_mm_lag7 | 0.10 |

The ranking matches how the label is built: SPI-3 (40% of the score) and today's score lead.

**Redundancy.** 43 pairs of inputs correlate at |r| ≥ 0.95:

* NDVI with its lags and rolling means (r up to 0.997);
* day LST with its lags and rolling means;
* month with day of year (0.996).

Gradient boosting tolerates this. Removing raw day LST (E05) was planned and not run, because the drift-corrected copies cover the same question.

**Unstable inputs: raw day LST.** It carries the MOD11A2 drift (−4.9 °C in the test year, section 5) and is the most period-separable input after SPI-3 (adversarial AUC 0.56). Change in this investigation:

* drift-corrected copies, `lst_day_c_dc` and its 1 / 7 / 14-day lags and 7 / 14 / 30-day rolling means;
* each is the raw value minus the country-wide drift on the day(s) it describes;
* the drift is the same one already removed from the label's LST anomaly.

These replace the raw day-LST inputs in the selected model. They are built by the production feature code (`preprocess/features.py`) for both training and serving, and are tested never to read the future (`tests/test_lst_drift.py`). Rebuilding all 452,932 rows with the new code left every existing input bit-identical.

**Sentinel inputs and the serving mismatch.**

* The five Sentinel-1/2 inputs (s2_ndvi, s2_evi, backscatter_vv, backscatter_vh, water_fraction) exist on 2.5% of training rows (mostly in the 2016-17 and 2023-24 years). They were present on ≤ 0.3% of district-days in the test year, and on none in the latest forecasts.
* **There is no train–inference mismatch in the usual sense:** the model saw the inputs missing on 97.5% of its training rows, and CatBoost sends a missing value down the same branch in training and serving.
* **What does exist is memorisation** (section 1). The trees use the inputs to fit the few rows that have them.
* **Removing them:**
  * Alone, the cost is −0.010 for the classifier (E04 against E00) and −0.007 for the score regression (R02 against R00), because those rows are fitted slightly less well.
  * Together with the drift-corrected LST the cost disappears: R01, 42 inputs, scores 0.5777 against R00 with 47 inputs at 0.5785, a tie under the selection rule.
* The selected model therefore does not use them. Forecasts no longer depend on inputs that are almost never observed.

**Missingness of the other inputs.** NDVI, EVI, LST and CHIRPS are present on ≥ 97.7% of rows in every year after forward-filling within each product's cadence. Clipping at the training-period 1% / 99% quantiles affects 1–3% of values, except night LST (rising to 4.9% in the test year with its warm drift).

## 9. Training experiment comparison

**What each run tested.** Every run used the same folds, seed (42), labels, metrics and decision search. Class probabilities were adjusted per class before the argmax:

* Normal and Severe each have their own prior correction;
* Watch and Moderate share one;
* then a blend with today's class, with weights from a fixed grid.

The settings were chosen on the folds and each fold was reported leave-one-fold-out.

| Run | What changes vs E00 | Question |
|---|---|---|
| E00_baseline | none: a4bf76ca's settings (balanced weights, depth 6, learning rate 0.03, L2 3, early stopping 100 on an independent window) | reference |
| E01_baseline_fold_es | early stopping on the scored fold, as the production retrain does | how optimistic is the card's validation figure? (diagnostic, not eligible) |
| E02_sqrt_weights | √ of the balanced class weights | is the ×75 Normal weight too strong? |
| E03_no_weights | no class weights | do the weights help at all? |
| E04_no_sentinel | the five Sentinel inputs removed | do they help, or only memorise? |
| E06_lst_corrected | E04 + drift-corrected day LST | does removing the sensor drift help the classifier? |
| E08_transition | E04 + 8 transition features (distance to class floors, expected class, recent volatility, days in class, recent class changes) | do explicit transition features help? |
| E09_lst_corrected_transition | E06 + transition features | combination |
| E18_lst_corrected_geo | E06 + district centroid latitude and longitude | do geographic inputs help generalise across districts? |
| R00_score_base47 | **score regression**: forecast the 7-day score change (RMSE, no class weights), class = band of the forecast score; the 47 production inputs | does reformulating the task fix Normal / Severe? |
| R01_score_lst_corrected | R00 with E06's inputs (no Sentinel, drift-corrected day LST) | |
| R02_score_no_sentinel | R00 with E04's inputs | |
| R03_score_uncertainty | R02 with RMSEWithUncertainty (per-row spread instead of one sd) | does a per-row spread sharpen the class probabilities? |
| R04_score_transition | R02 + transition features | |
| R05_score_depth8 / R07_score_depth4 | R01 at depth 8 / 4 | model complexity |
| R06_score_l2_30 | R01 with L2 30 | stronger leaf regularisation |
| R08_score_rsm05 | R01 with 50% feature subsampling per split | feature subsampling |
| R09_score_lst_corrected_transition | R01 + transition features | combination |

**Checked but not run as experiments:**

* **Focal loss.** CatBoost 1.2.10 (installed) accepts `Focal` only for binary classification; a 5-class fit fails. It is not applicable without one-vs-rest models.
* **Minority over- and under-sampling.** For gradient boosting, row weights are equivalent to replicating rows in expectation. E00 (balanced) and E02 (√) already span strong to mild re-weighting, and E03 none.
* **Separate district or regional models.** The unseen-district check (section 6) shows the global model loses nothing on districts it never saw, so there is no evidence to justify them.

**Planned and cut for compute time** (an 8-core, 6 GB machine, about 25 minutes per classifier run):

* E05 (no raw day LST) and E07 (night-LST correction): E06 already answered the LST question for the classifier.
* The classifier regularisation grid (E10–E17: depth 4 / 8, L2 10 / 30, rsm 0.5, Bernoulli 0.8, random strength 5, learning rate 0.06) and E19 (recent-years recency weighting). Regularisation was instead tested on the selected formulation (R05–R08).

Learning rate and random strength were therefore not tested on the selected model. They are listed in section 19.

**Results on the walk-forward validation years** (`results/investigation_2026_12/experiments/selection.json`).

**How to read the tables.** LOFO macro F1 is each validation year scored at the decision setting chosen on the *other two* years, then averaged. It is the selection metric.

* The guardrails compare each run with E00. The checks:
  * Watch and Moderate F1 may not fall by more than 0.01;
  * Normal and Severe precision may not fall at all;
  * the worst year may not fall by more than 0.01.
* "Gap" is served macro F1 on the rows the trees were fitted on minus the validation year, averaged over the three years.
* Precision, recall and F1 per class are the mean over the three years. The class supports behind them are in the last table.
* Normal has only 50 rows in 2023-24 and 198 in 2022-23, so its fold-mean figures are imprecise.

| Run | Model | Inputs | LOFO macro F1 | Folds 2022-23 / 2023-24 / 2024-25 | Worst fold | Accuracy | Weighted F1 | Train acc | Train macro F1 | Gap (train - val) | Best iterations | Minutes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| E01_baseline_fold_es | classifier | 47 | 0.5792 | 0.5915 / 0.4966 / 0.6496 | 0.4966 | 0.7549 | 0.7582 | – | – | – | 1699, 883, 925 | 18 |
| R00_score_base47 | score regression | 47 | 0.5785 | 0.5574 / 0.5002 / 0.6780 | 0.5002 | 0.7764 | 0.7719 | 0.8317 | 0.6719 | 0.0934 | 2378, 492, 679 | 17 |
| R01_score_lst_corrected | score regression | 42 | 0.5777 | 0.5618 / 0.4955 / 0.6757 | 0.4955 | 0.7739 | 0.7698 | 0.8221 | 0.6483 | 0.0706 | 1220, 408, 745 | 14 |
| R06_score_l2_30 | score regression | 42 | 0.5775 | 0.5627 / 0.4944 / 0.6753 | 0.4944 | 0.7729 | 0.7694 | 0.8202 | 0.6453 | 0.0679 | 1102, 471, 850 | 9 |
| R09_score_lst_corrected_transition | score regression | 50 | 0.5772 | 0.5590 / 0.4955 / 0.6771 | 0.4955 | 0.7738 | 0.7700 | 0.8265 | 0.6592 | 0.0820 | 2070, 639, 587 | 7 |
| R07_score_depth4 | score regression | 42 | 0.5758 | 0.5605 / 0.4942 / 0.6727 | 0.4942 | 0.7694 | 0.7665 | 0.8080 | 0.6201 | 0.0443 | 1644, 775, 451 | 6 |
| R05_score_depth8 | score regression | 42 | 0.5750 | 0.5646 / 0.4945 / 0.6658 | 0.4945 | 0.7744 | 0.7704 | 0.8383 | 0.6894 | 0.1145 | 1288, 411, 690 | 10 |
| R04_score_transition | score regression | 50 | 0.5745 | 0.5591 / 0.4916 / 0.6727 | 0.4916 | 0.7745 | 0.7705 | 0.8225 | 0.6497 | 0.0752 | 862, 568, 626 | 11 |
| R02_score_no_sentinel | score regression | 42 | 0.5715 | 0.5453 / 0.4970 / 0.6721 | 0.4970 | 0.7727 | 0.7690 | 0.8236 | 0.6566 | 0.0852 | 1905, 483, 1374 | 19 |
| R08_score_rsm05 | score regression | 42 | 0.5676 | 0.5375 / 0.4966 / 0.6688 | 0.4966 | 0.7746 | 0.7702 | 0.8218 | 0.6467 | 0.0790 | 1109, 768, 1246 | 11 |
| R03_score_uncertainty | score regression | 42 | 0.5665 | 0.5379 / 0.4951 / 0.6664 | 0.4951 | 0.7701 | 0.7668 | 0.8010 | 0.6036 | 0.0371 | 62, 306, 509 | 12 |
| E09_lst_corrected_transition | classifier | 50 | 0.5654 | 0.5436 / 0.5191 / 0.6336 | 0.5191 | 0.7561 | 0.7574 | 0.8021 | 0.6802 | 0.1147 | 315, 1400, 749 | 34 |
| E08_transition | classifier | 50 | 0.5648 | 0.5428 / 0.5113 / 0.6403 | 0.5113 | 0.7566 | 0.7582 | 0.8038 | 0.6794 | 0.1146 | 315, 1206, 973 | 33 |
| E00_baseline | classifier | 47 | 0.5615 | 0.5453 / 0.4954 / 0.6437 | 0.4954 | 0.7572 | 0.7585 | 0.8015 | 0.6797 | 0.1182 | 270, 1154, 725 | 21 |
| E06_lst_corrected | classifier | 42 | 0.5604 | 0.5475 / 0.4994 / 0.6342 | 0.4994 | 0.7557 | 0.7574 | 0.8010 | 0.6871 | 0.1267 | 258, 1390, 910 | 36 |
| E04_no_sentinel | classifier | 42 | 0.5517 | 0.5403 / 0.4821 / 0.6328 | 0.4821 | 0.7500 | 0.7529 | 0.7972 | 0.6803 | 0.1286 | 262, 1133, 1042 | 28 |
| E02_sqrt_weights | classifier | 47 | 0.5492 | 0.5196 / 0.4791 / 0.6489 | 0.4791 | 0.7607 | 0.7608 | 0.7968 | 0.6696 | 0.1204 | 242, 364, 219 | 13 |
| E18_lst_corrected_geo | classifier | 44 | 0.5480 | 0.5423 / 0.4928 / 0.6090 | 0.4928 | 0.7513 | 0.7529 | 0.7996 | 0.6946 | 0.1466 | 242, 1511, 993 | 27 |
| E03_no_weights | classifier | 47 | 0.5081 | 0.4691 / 0.4617 / 0.5934 | 0.4617 | 0.7665 | 0.7601 | 0.8022 | 0.5963 | 0.0883 | 562, 370, 1358 | 29 |

| Run | Normal P / R / F1 | Watch P / R / F1 | Moderate P / R / F1 | Severe P / R / F1 | Decision setting (alpha N, alpha S, blend) |
|---|---|---|---|---|---|
| E01_baseline_fold_es | 0.336 / 0.579 / 0.380 | 0.686 / 0.700 / 0.692 | 0.826 / 0.797 / 0.811 | 0.401 / 0.479 / 0.434 | 0.0, 0.4, 0.2 |
| R00_score_base47 | 0.528 / 0.252 / 0.317 | 0.757 / 0.629 / 0.687 | 0.799 / 0.872 / 0.834 | 0.473 / 0.482 / 0.476 | 0.5, 0.75, 0.0 |
| R01_score_lst_corrected | 0.515 / 0.254 / 0.318 | 0.757 / 0.626 / 0.685 | 0.798 / 0.869 / 0.832 | 0.456 / 0.500 / 0.477 | 0.5, 1.0, 0.1 |
| R06_score_l2_30 | 0.513 / 0.254 / 0.320 | 0.757 / 0.628 / 0.686 | 0.798 / 0.866 / 0.831 | 0.442 / 0.516 / 0.473 | 0.5, 0.75, 0.1 |
| R09_score_lst_corrected_transition | 0.521 / 0.255 / 0.318 | 0.758 / 0.628 / 0.686 | 0.799 / 0.868 / 0.832 | 0.445 / 0.505 / 0.472 | 0.5, 1.0, 0.1 |
| R07_score_depth4 | 0.508 / 0.252 / 0.315 | 0.752 / 0.625 / 0.682 | 0.798 / 0.860 / 0.828 | 0.429 / 0.541 / 0.478 | 0.5, 1.0, 0.1 |
| R05_score_depth8 | 0.518 / 0.236 / 0.307 | 0.758 / 0.629 / 0.687 | 0.799 / 0.868 / 0.832 | 0.455 / 0.509 / 0.474 | 0.5, 0.75, 0.0 |
| R04_score_transition | 0.503 / 0.247 / 0.307 | 0.758 / 0.629 / 0.687 | 0.799 / 0.868 / 0.832 | 0.452 / 0.506 / 0.472 | 0.5, 0.75, 0.0 |
| R02_score_no_sentinel | 0.507 / 0.241 / 0.310 | 0.749 / 0.636 / 0.688 | 0.800 / 0.863 / 0.830 | 0.444 / 0.478 / 0.459 | 0.5, 1.0, 0.1 |
| R08_score_rsm05 | 0.476 / 0.232 / 0.296 | 0.751 / 0.635 / 0.688 | 0.799 / 0.868 / 0.832 | 0.461 / 0.456 / 0.454 | 0.5, 1.0, 0.1 |
| R03_score_uncertainty | 0.346 / 0.257 / 0.294 | 0.747 / 0.633 / 0.684 | 0.800 / 0.859 / 0.828 | 0.442 / 0.489 / 0.459 | 0.5, 0.75, 0.0 |
| E09_lst_corrected_transition | 0.281 / 0.468 / 0.339 | 0.714 / 0.657 / 0.684 | 0.810 / 0.822 / 0.816 | 0.384 / 0.479 / 0.423 | 0.1, 0.2, 0.2 |
| E08_transition | 0.284 / 0.491 / 0.343 | 0.709 / 0.672 / 0.689 | 0.815 / 0.815 / 0.815 | 0.381 / 0.458 / 0.412 | 0.1, 0.6, 0.2 |
| E00_baseline | 0.279 / 0.429 / 0.334 | 0.719 / 0.661 / 0.688 | 0.810 / 0.822 / 0.816 | 0.364 / 0.477 / 0.408 | 0.15, 0.5, 0.1 |
| E06_lst_corrected | 0.283 / 0.392 / 0.323 | 0.722 / 0.656 / 0.687 | 0.808 / 0.822 / 0.815 | 0.361 / 0.505 / 0.416 | 0.2, 0.4, 0.1 |
| E04_no_sentinel | 0.275 / 0.374 / 0.308 | 0.698 / 0.685 / 0.690 | 0.816 / 0.799 / 0.807 | 0.356 / 0.476 / 0.401 | 0.15, 0.5, 0.1 |
| E02_sqrt_weights | 0.439 / 0.262 / 0.267 | 0.712 / 0.673 / 0.692 | 0.812 / 0.822 / 0.817 | 0.392 / 0.474 / 0.421 | 0.0, 0.1, 0.0 |
| E18_lst_corrected_geo | 0.289 / 0.326 / 0.286 | 0.707 / 0.665 / 0.685 | 0.809 / 0.812 / 0.810 | 0.361 / 0.490 / 0.411 | 0.1, 0.1, 0.2 |
| E03_no_weights | 0.274 / 0.078 / 0.122 | 0.711 / 0.650 / 0.679 | 0.798 / 0.857 / 0.826 | 0.511 / 0.338 / 0.405 | 0.0, 0.0, 0.3 |

Class support in the validation years (identical for every run; per-class figures above are the mean of the three years):

| Validation year | Normal | Watch | Moderate | Severe | Rows |
|---|---|---|---|---|---|
| 2022-09-25 | 198 | 15,220 | 24,222 | 1,195 | 40,835 |
| 2023-09-25 | 50 | 12,846 | 27,191 | 1,211 | 41,298 |
| 2024-09-24 | 778 | 12,386 | 27,169 | 2,197 | 42,530 |
| All three | 1,026 | 40,452 | 78,582 | 4,603 | 124,663 |

![LOFO macro F1 per run](docs/investigation_2026_12/experiment_comparison.png)

*Mean leave-one-fold-out served macro F1 per run (large dot) and each validation year (small grey dots). Blue: passes every guardrail; grey: fails at least one. E01 (diamond) early-stopped on the scored year and is a diagnostic run, not eligible.*

**Findings.**

1. **Reformulating the task is the largest single gain.**
   * Forecasting the score and reading the class from its band (R00) instead of classifying (E00), with the same 47 inputs:
     * LOFO macro F1 0.5785 against 0.5615;
     * Normal precision 0.528 against 0.279;
     * Severe precision 0.473 against 0.364;
     * Moderate F1 0.834 against 0.816;
     * a narrower train–validation gap: 0.093 against 0.118.
   * Every score-regression run scores above every eligible classifier run.
   * By year the gain is +0.012, +0.005 and +0.034, so it is not one fold's luck. The 2023-24 year, which has almost no Normal days, gains least.
2. **Class weighting.**
   * A classifier needs its class weights: without them (E03) Normal recall falls to 0.078 and macro F1 to 0.508. Square-root weights (E02) fail the worst-year guardrail.
   * The balanced weights that keep the classifier usable are also what make it overfit Normal (section 1).
   * The score regression has no class weights to tune. It is the only formulation tested that avoids this trade-off.
3. **Sentinel inputs.**
   * Removing them alone costs 0.010 for the classifier (E04) and 0.007 for the regression (R02 against R00). E04 also fails three guardrails.
   * Combined with drift-corrected day LST the cost disappears: R01 with 42 inputs is within the 0.002 tie margin of R00 with 47.
4. **Drift-corrected day LST** adds +0.009 to the classifier (E06 against E04) and +0.006 to the regression (R01 against R02). It removes the one input that is visibly drifting (section 5).
5. **Transition features** (distance to the class floors, expected class, recent volatility, days in class, recent class changes):
   * Classifier: +0.013 (E08 against E04) and +0.005 (E09 against E06), mostly in the hardest year (2023-24: +0.029 / +0.020).
   * Regression: nothing (R04 +0.003 over R02; R09 −0.0005 against R01). The regression already forecasts the score, so the distance to a class floor is implicit in its output.
   * Under the rule they do not earn their eight extra inputs, so they are not in production.
6. **Regularisation of the selected formulation:**

   | Run | Change | LOFO macro F1 | Gap |
   |---|---|---|---|
   | R01 | depth 6, L2 3 | 0.5777 | 0.071 |
   | R07 | depth 4 | 0.5758 | 0.044 |
   | R05 | depth 8 | 0.5750 | 0.115 |
   | R06 | L2 30 | 0.5775 | 0.068 |
   | R08 | 50% feature subsampling | 0.5676 | 0.079 |

   * A shallower tree narrows the gap without improving the next year. A deeper one widens it, again without improving the next year.
   * L2 30 is a tie. Feature subsampling hurts Normal precision (0.476).
   * The remaining gap of 0.071 is therefore not overfitting that regularisation can trade for validation performance. Depth 6 with L2 3 is kept.
7. **A per-row spread (R03, RMSEWithUncertainty)** gives the lowest gap (0.037) but cuts Normal precision to 0.346. On fold 1 it early-stopped at 62 trees. The single spread estimated on the early-stopping window is better.
8. **District coordinates (E18)** lower the score: 0.548 against 0.560 for the same inputs without them (E06). E18 has the widest gap of any run (0.147) and fails the Severe precision guardrail (section 6).
9. **Early stopping on the scored year (E01)** reads 0.5792, above every honest run. That is the optimism measured in section 1, and why E01 is excluded.

**Selection.**

* R00, R01, R06 and R09 lie within 0.002 of the best eligible score (0.5785), and all pass every guardrail. The rule then takes the fewest inputs: R01 and R06 have 42. R01 scores higher.
* **What the mean-based guardrails did not catch.** As pre-registered, the Normal-precision guardrail compared three-year means: 0.515 for R01 against 0.279 for E00.
  * In the one year with few Normal days (2023-24), R01 was lower: 0 of 8 Normal calls right, against 8 of 121 for E00 (section 3).
  * A per-year guardrail would have flagged this before the holdout. The rule was not changed after the fact.
* **Selected: R01_score_lst_corrected.** Selection used the validation years only. The configuration and the holdout acceptance criteria were frozen (`results/investigation_2026_12/frozen_selection.json`, 2026-12-04 18:42 UTC) before the holdout year was read.

**Uncertainty.**

* The year-to-year spread of any one run (0.49 to 0.68) is far larger than the differences among the top four runs (≤ 0.0013). Those four are indistinguishable on this evidence.
* The difference between the formulations is not: R01 is above E00 on every fold or level with it (+0.017, +0.000, +0.032).

## 10. Final selected hyperparameters

The selected configuration is `SCORE_TRAINING` in `training/retrain.py`, frozen before the holdout was read (`frozen_selection.json`, settings hash `726f6baca13822b6`).

| Setting | Value |
|---|---|
| Model | CatBoostRegressor (`models/score_regression.py`) |
| Target | 7-day change in the drought score (the district's score 7 days later, matched by date, minus today's) |
| Loss | RMSE |
| Class weights | none |
| Depth / learning rate / L2 leaf regularisation | 6 / 0.03 / 3 |
| Maximum trees | 3,000 |
| Early stopping | 100 rounds, on the last 180 days of the development rows. A 7-day embargo separates it from the fitted rows. |
| Seed | 42 |
| Inputs | 42 (`feature_set = "lst_corrected"`): the 47 production inputs without the five Sentinel inputs, with the seven raw day-LST inputs replaced by their drift-corrected copies (`*_dc`) |
| Forecast score | today's score + predicted change. Today's score missing: the climatological score for the target day (`score_clim_ahead`). |
| Spread (sd) | RMSE of the predicted change on the early-stopping window. Final candidate: 5.752 score points. |
| Class probabilities | probability mass of N(forecast, sd²) between the class edges 79.5 / 59.5 / 39.5 / 19.5. The score is a whole number, so these are the floors 80 / 60 / 40 / 20. Floor 1e-9, then renormalised. |
| Class prior | Normal × e^0.5 = 1.65, Severe × e^1.0 = 2.72, before the argmax |
| Persistence blend | 10% weight on today's class |
| How the prior and blend were chosen | grid search on the three walk-forward validation years: Normal 0–0.5, Severe 0–1, Watch/Moderate 0 / 0.5 / 1, blend 0–0.3 |

**The final candidate, trained on 378,463 development rows (3 Dec 2016 – 16 Sep 2025):**

* **Kept trees:** 2,142 (`drought-catboost-v2-68dfa6d4`).
* **Early-stopping window** (21 Mar – 16 Sep 2025, 20,403 rows with a score 7 days later): RMSE of the change 5.75, against 8.03 for "no change".
* **Runtime parity:** the backend's pure-Python runtime reproduces the forecast score exactly. Its class probabilities agree to 3e-16 on 2,000 holdout rows.
* **Importance (PredictionValuesChange)** is led by:

  | Input | Importance |
  |---|---|
  | day_of_year | 26.1 |
  | lst_clim_anomaly | 11.2 |
  | score_clim_change | 9.7 |
  | rain_clim_next | 5.5 |
  | rainfall_mm_rolling7 | 5.1 |

  Forecasting the *change* makes the time of year and the expected seasonal move the main signals. Today's score enters through the base of the forecast.

## 11. Before-versus-after comparison

**Untouched test year.**

* Window: 24 Sep 2025 – 23 Sep 2026, 43,320 district-days, all 119 districts.
* Class support: Normal 41, Watch 20,499, Moderate 22,222, Severe 558.
* Every model is scored on identical rows with the rule its artifact serves.
* Intervals are 95% block-bootstrap intervals: 1,000 resamples of the 53 ISO weeks, so neighbouring days that move together stay together.

| Test year | Candidate 68dfa6d4 | Production a4bf76ca | Previous 9c6edeab | No change (today's class) |
|---|---|---|---|---|
| Accuracy | **0.815** (0.790–0.837) | 0.772 (0.743–0.799) | 0.783 (0.755–0.810) | 0.759 (0.725–0.793) |
| Macro F1 (served) | **0.538** (0.501–0.568) | 0.499 (0.454–0.534) | 0.484 (0.444–0.519) | 0.493 (0.451–0.531) |
| Weighted F1 | **0.815** | 0.778 | 0.783 | 0.760 |
| Log loss | **0.466** | 0.514 | 0.477 | – |
| Calibration error (ECE) | 0.076 | 0.024 | **0.016** | – |
| False Normal calls | **88** | 246 | 44 | 99 |
| False Severe calls | **257** | 1,069 | 305 | 267 |

![Accuracy and macro F1 by month](docs/investigation_2026_12/temporal_holdout.png)

*Accuracy and served macro F1 per month of the test year, same rows for every model. The candidate's accuracy is above a4bf76ca's in 9 of 13 months and its macro F1 in 10. Monthly macro F1 swings with the few Normal and Severe days a month happens to contain.*

**Paired macro F1 difference** (candidate minus the other, same bootstrap weeks):

| Comparison | Difference | 95% interval | Bootstrap draws positive |
|---|---|---|---|
| vs a4bf76ca | +0.039 | +0.016 to +0.063 | 100% |
| vs 9c6edeab | +0.054 | +0.030 to +0.081 | 100% |
| vs no change | +0.045 | +0.014 to +0.075 | 99.9% |

**Forecast score** (the regression's own output, rows with a score 7 days later):

* RMSE 4.60 points, against 5.97 for "no change". MAE 3.61 against 4.31.
* Mean bias −0.75 points: the candidate forecasts slightly too dry.

![Reliability per class](docs/investigation_2026_12/calibration_holdout.png)

*Reliability of the class probabilities on the test year: forecast probability against observed frequency (diagonal = calibrated). Between 0.3 and 0.7 the candidate's Watch probabilities are too low and its Moderate probabilities too high, which is its dry bias (section 15) on a spread that is too wide (section 19). a4bf76ca's Severe probabilities are far too high: at a forecast of about 0.75, Severe occurred about 18% of the time.*

**Walk-forward validation years (development data):**

| Run | LOFO macro F1 | 2022-23 | 2023-24 | 2024-25 |
|---|---|---|---|---|
| E00, a4bf76ca's settings | 0.5615 | 0.5453 | 0.4954 | 0.6437 |
| R01, the selected configuration | 0.5777 | 0.5618 | 0.4955 | 0.6757 |

## 12. Learning curves

**Production configuration (E00, the classifier with a4bf76ca's settings).**

![Learning curves, E00](docs/investigation_2026_12/learning_curves.png)

Each validation year's model was trained to its early-stopping point and scored every 100 trees with the served rule:

* **Dashed lines:** rows the trees were fitted on.
* **Solid lines:** the validation year.

What the curves show:

* **Log loss.** Validation log loss falls until early stopping in every year (section 1).
* **Watch, Moderate and Severe.** Their training and validation F1 rise together for most of the run.
  * Severe in 2023-24 is the exception. Validation F1 peaks at 0.385 at 700 trees and ends at 0.376 at 1,154 trees.
  * Over the same trees, training F1 keeps rising, from 0.54 to 0.59.
  * The late trees fit Severe on the training rows without helping the next year.
* **Normal (2023-24).** Training F1 rises from 0.19 to 0.46. Validation F1 rises only from 0.06 to 0.11. This is the class-specific overfitting of section 1.
* **Normal (2024-25).** Validation F1 is above training (0.50 to 0.59). That year had 778 Normal days in long, persistent spells, which are easier to forecast than the training years' short excursions (section 3).

**Selected configuration (R01, score regression), trained past its stopping point.**

![Learning curves, R01](docs/investigation_2026_12/learning_curves_selected.png)

**How the curves were made.**

* Each validation year's model was trained to 2,000 trees with early stopping switched off (`experiments.py --regression-curves`).
* The dotted line marks where early stopping on the same window stopped: 1,220, 408 and 745 trees. These are the same as in the selection runs, so the curves reproduce them.
* The error of the 7-day change was recorded every 10 trees. Served metrics were recorded every 100 trees, at R01's decision setting.
* Metrics on the training rows use a 60,000-row sample.

What the curves show:

* **The score forecast does not overfit.**
  * Validation RMSE is flat after a few hundred trees. From the stopping point to 2,000 trees it moves from 5.20 to 5.23 points (2022-23), from 5.19 to 5.06 (2023-24) and from 5.27 to 5.22 (2024-25).
  * Training RMSE keeps falling, to 3.6–3.8. The gap widens without costing the validation year.
* **The served classes drift slightly after the peak.**
  * Validation macro F1 peaks at 600 trees in 2023-24 (0.499) and at 500 trees in 2024-25 (0.678). It then falls to 0.491 and 0.668 at 2,000 trees.
  * The fall comes through Severe in 2023-24 (0.455 at 300 trees, 0.408 at 2,000) and Normal in 2024-25 (0.684 at 100 trees, 0.619 at 2,000).
  * On the training rows the same classes keep rising: Severe to 0.66, Normal to 0.47, macro F1 to 0.70.
  * This is the classifier's class-specific pattern (above), much weaker. Early stopping on the score error stops before most of it.
* **Normal in 2023-24 stays at F1 0** at every number of trees. That year's 50 Normal days are never forecast correctly (section 3).
* **Early stopping is in the right place.** In every year the stopping point lies on the validation plateau, within 0.003 of the best served macro F1 reached at any number of trees.

**The final candidate (68dfa6d4).**

* **Stopping point:** early stopping kept 2,142 trees.
* **Score error on the early-stopping window** (21 Mar – 16 Sep 2025): RMSE of the change 5.75 points, against 8.03 for "no change".
* **Card gap** (served macro F1, fitted rows minus early-stopping window): 0.068.
  * Training: 0.691.
  * Early-stopping window: 0.624.
  * This is below the 0.10 limit the dashboard flags. It is also smaller than the 0.118 walk-forward gap of the production configuration.

## 13. Confusion matrices (test year, raw counts; rows = actual, columns = predicted)

![Confusion matrices](docs/investigation_2026_12/confusion_holdout.png)

*Test-year confusion matrices: share of each actual class (row) and count. The tables below give the same counts.*

Extreme has no rows in the test year and is never predicted, so it is left out.

**Candidate 68dfa6d4**

| Actual \ predicted | Normal | Watch | Moderate | Severe | Support |
|---|---|---|---|---|---|
| Normal | 2 | 39 | 0 | 0 | 41 |
| Watch | 88 | 15,401 | 5,000 | 10 | 20,499 |
| Moderate | 0 | 2,326 | 19,649 | 247 | 22,222 |
| Severe | 0 | 0 | 299 | 259 | 558 |

**Production a4bf76ca**

| Actual \ predicted | Normal | Watch | Moderate | Severe | Support |
|---|---|---|---|---|---|
| Normal | 10 | 31 | 0 | 0 | 41 |
| Watch | 230 | 16,464 | 3,754 | 51 | 20,499 |
| Moderate | 16 | 4,560 | 16,628 | 1,018 | 22,222 |
| Severe | 0 | 4 | 198 | 356 | 558 |

**Previous 9c6edeab**

| Actual \ predicted | Normal | Watch | Moderate | Severe | Support |
|---|---|---|---|---|---|
| Normal | 1 | 40 | 0 | 0 | 41 |
| Watch | 44 | 16,829 | 3,623 | 3 | 20,499 |
| Moderate | 0 | 4,989 | 16,931 | 302 | 22,222 |
| Severe | 0 | 6 | 379 | 173 | 558 |

**No change (today's class)**

| Actual \ predicted | Normal | Watch | Moderate | Severe | Support |
|---|---|---|---|---|---|
| Normal | 1 | 37 | 3 | 0 | 41 |
| Watch | 99 | 15,648 | 4,750 | 2 | 20,499 |
| Moderate | 0 | 4,934 | 17,023 | 265 | 22,222 |
| Severe | 0 | 46 | 287 | 225 | 558 |

**How the candidate's errors differ from a4bf76ca's:**

* **Fewer Moderate days called Severe:** 247 against 1,018.
* **Fewer Moderate days called Watch:** 2,326 against 4,560.
* **More Watch days called Moderate:** 5,000 against 3,754.

It errs towards the drier neighbour of the two common classes, consistent with its −0.75 bias. Almost every error is between adjacent classes, as in development (section 4).

## 14. Per-class metrics (test year, served rule; support = actual days of the class)

| Class (support) | Model | Precision | Recall | F1 | F1 95% interval |
|---|---|---|---|---|---|
| Normal (41) | Candidate | 0.022 | 0.049 | 0.031 | 0.000–0.086 |
| | a4bf76ca | 0.039 | 0.244 | 0.067 | 0.000–0.141 |
| | 9c6edeab | 0.022 | 0.024 | 0.023 | 0.000–0.044 |
| | No change | 0.010 | 0.024 | 0.014 | 0.000–0.074 |
| Watch (20,499) | Candidate | 0.867 | 0.751 | 0.805 | 0.770–0.832 |
| | a4bf76ca | 0.782 | 0.803 | 0.792 | 0.750–0.826 |
| | 9c6edeab | 0.770 | 0.821 | 0.795 | 0.751–0.828 |
| | No change | 0.757 | 0.763 | 0.760 | 0.710–0.802 |
| Moderate (22,222) | Candidate | 0.788 | 0.884 | 0.833 | 0.797–0.864 |
| | a4bf76ca | 0.808 | 0.748 | 0.777 | 0.736–0.813 |
| | 9c6edeab | 0.809 | 0.762 | 0.785 | 0.744–0.822 |
| | No change | 0.772 | 0.766 | 0.769 | 0.716–0.813 |
| Severe (558) | Candidate | 0.502 | 0.464 | 0.482 | 0.361–0.573 |
| | a4bf76ca | 0.250 | 0.638 | 0.359 | 0.247–0.471 |
| | 9c6edeab | 0.362 | 0.310 | 0.334 | 0.201–0.464 |
| | No change | 0.457 | 0.403 | 0.429 | 0.297–0.542 |
| Extreme (0) | all | – | – | – | no rows; cannot occur (section 7) |

![Per-class precision, recall and F1](docs/investigation_2026_12/per_class_holdout.png)

*Precision, recall and F1 per class on the test year, with supports. Normal rests on 41 days.*

![Precision-recall curves](docs/investigation_2026_12/pr_curves_holdout.png)

*Precision–recall curves of the class probabilities on the test year. Average precision, candidate / a4bf76ca / 9c6edeab: Normal 0.031 / 0.025 / 0.024 (prevalence 0.001), Watch 0.902 / 0.873 / 0.872, Moderate 0.878 / 0.847 / 0.866, Severe 0.462 / 0.355 / 0.271 (prevalence 0.013).*


* **Severe:** the candidate is right on half its Severe calls (259 of 516) where a4bf76ca was right on a quarter (356 of 1,425). It finds fewer Severe days: recall 0.464 against 0.638.
* **Normal:**
  * No model forecasts Normal usefully in this year. Every Normal F1 interval includes 0.
  * The candidate made 90 Normal calls and 2 were right. a4bf76ca made 256 and 10 were right.
  * Fisher's exact test gives p = 0.74 for equal Normal precision: the two cannot be told apart on 41 days.

## 15. District-level performance (test year)

Per-district results for all 119 districts and four models are in `final_holdout.json` (`per_district`). The figure is `district_heatmap.png`.

![Accuracy by district](docs/investigation_2026_12/district_heatmap.png)

*Test-year accuracy for all 119 districts, by model. No district is left out.*

**Accuracy, candidate against a4bf76ca:**

* higher in 100 districts, lower in 17, equal in 2;
* mean change +0.043;
* worst district accuracy 0.699 against 0.611.

**Served macro F1 per district** is higher in 81 districts and lower in 38, mean +0.018. Macro F1 per district is noisy because most districts have no Normal day and few Severe days.

**Largest gains** (accuracy):

| District | Change |
|---|---|
| Vehari | +0.142 |
| Mansehra | +0.137 |
| Killa Abdullah | +0.112 |
| Nasirabad | +0.107 |
| Sialkot | +0.104 |

**Largest losses** (accuracy):

| District | Change |
|---|---|
| Khairpur | −0.115 |
| Ghotki | −0.085 |
| Sanghar | −0.066 |
| Sukkur | −0.036 |
| Mirpur Khas | −0.027 |

* **The losses cluster in northern and central Sindh.** In each of those districts nearly all of the candidate's errors are Watch days forecast as Moderate (Khairpur 93 of 100 errors, Ghotki 95 of 101, Sukkur 107 of 110). The candidate's dry bias is concentrated there.
* **Lowest accuracy under the candidate:** Shikarpur, Sukkur and Zhob, 0.699 each.

## 16. Final untouched holdout results

**Procedure.**

* The holdout year (24 Sep 2025 – 23 Sep 2026) was not read by any experiment, selection or decision search.
* The configuration and the acceptance criteria were frozen first (2026-12-04 18:42 UTC).
* The holdout was then scored once, on identical rows:
  * by the production retrain's own gate (`retrain_report.json`);
  * by `training/final_holdout.py` (`final_holdout.json`).
* `acceptance.json` applies the frozen criteria mechanically.

| Frozen criterion | Candidate | Threshold (from a4bf76ca) | Met |
|---|---|---|---|
| Served macro F1 ≥ a4bf76ca | 0.5377 | 0.4989 | yes |
| Normal precision ≥ a4bf76ca | 0.0222 | 0.0391 | **no** |
| Severe precision ≥ a4bf76ca | 0.5019 | 0.2498 | yes |
| Watch F1 ≥ a4bf76ca − 0.02 | 0.8050 | 0.7723 | yes |
| Moderate F1 ≥ a4bf76ca − 0.02 | 0.8331 | 0.7570 | yes |
| Served macro F1 > no change | 0.5377 | 0.4930 | yes |

**Outcome: not accepted.**

* The candidate fails the Normal-precision criterion. As frozen, the production artifact is unchanged (a4bf76ca stays served, 9c6edeab stays the rollback copy). The candidate is kept as `results/investigation_2026_12/reproducibility/candidate_artifact.json`. That is the same model as the one evaluated, with the corrected card (section 17).
* This is the result of the rule set in advance, reported as it fell. The candidate is better on every other measure:
  * macro F1 +0.039, 95% interval +0.016 to +0.063;
  * accuracy +0.043;
  * Severe precision doubled;
  * 76% fewer false Severe calls and 64% fewer false Normal calls.
* **The failure was visible in the validation data.** It repeats R01's result in 2023-24, the validation year with few Normal days: 0 of 8 Normal calls right, against 8 of 121 for the classifier (sections 3 and 9). The pre-registered guardrail averaged the three years and did not catch it.
* The failing criterion rests on 41 Normal days:
  * the candidate was right on 2 of its 90 Normal calls, a4bf76ca on 10 of its 256;
  * the difference is not statistically detectable (Fisher p = 0.74).
* Whether to promote the candidate despite the failed criterion is a decision for the project owner, not for this investigation. Section 17 gives the exact commands.

**Production gate change.** `retrain.py` now encodes the same criteria as its promotion gate (`GATE`). Without that change, the weekly retrain (which promotes automatically) would have promoted this candidate on macro F1 alone.

## 17. Updated production configuration

**What is served now: unchanged.**

| Item | Value |
|---|---|
| Served artifact | `packages/backend/app/services/ml/artifacts/drought_catboost_v2.json` = a4bf76ca (`ML_FORECAST_ARTIFACT=drought_catboost_v2`) |
| Rollback copy | `drought_catboost_v2.previous.json` = 9c6edeab |
| Git | both files are tracked at HEAD (7484a4e) |

**What changes for the next retrain** (weekly at 04:00 UTC on Mondays, or the dashboard's Retrain button; both run `training/retrain.py`):

| Setting | Value |
|---|---|
| `MODEL_KIND` | `"score_regression"` (set `"classifier"` to return to the previous formulation; that path is unchanged) |
| `SCORE_TRAINING` | as in section 10 |
| `GATE` | served macro F1 ≥ production + min_gain and > persistence; Normal and Severe precision not lower (when the class occurs in the holdout); Watch and Moderate F1 no more than 0.02 lower |

**Data and serving.**

* **Feature pipeline:** `preprocess/features.build_features` adds the seven `*_dc` inputs on both routes, training and serving. `fit_state.WARMUP_DAYS` is 29 days longer, so the serving route reads enough history for the 30-day mean of the drift.
* **Backend runtime** (`catboost_runtime.py`) serves both artifact formats: `catboost-oblivious-v1` and `catboost-score-regression-v1`.
* **Score output:** the API adds `forecast_score` and `forecast_score_sd` (`null` for the classifier). The daily batch stores them in the forecast snapshot.
* **Dashboards:**
  * The predictions page's model card reads its row labels and periods from the card, so it shows a retrained card correctly.
  * The admin training page states the deployed forecast rule as read from the artifact. The fixed text "temperature + per-class offsets" was already wrong for a4bf76ca.
* **Sentinel inputs:** in the test year they are missing on 99.7% of district-days. The candidate does not use them. a4bf76ca still lists them and treats them as missing, as in training.

**Dry run on today's data (4 Dec 2026, no database writes).** `serving/batch_predict.py --dry-run` was run twice through the production route: features built from the database with the stored fit state. The first run used `--artifact` pointing at the candidate; the second used the served artifact.

| | Candidate 68dfa6d4 | Production a4bf76ca |
|---|---|---|
| Districts forecast | 119 | 119 |
| Inputs missing | none (42 inputs) | the five Sentinel inputs, in all 119 districts |
| Forecast classes (Normal / Watch / Moderate / Severe) | 0 / 57 / 59 / 3 | 2 / 54 / 58 / 5 |
| Same class as today | 105 | 106 |
| Forecast score | 41.8 – 77.7, sd 5.75 | – (classifier) |

* **Agreement:** the two models forecast the same class in 114 of 119 districts.
* **Drift-corrected LST:** the inputs are built on the serving route from the fit state, so no extra data source is needed.
* **The latest inputs are old.** Both runs forecast from 30 Sep 2026, the last day with complete inputs, for 7 Oct 2026. The 65-day lag (as of 4 Dec) comes from ingestion: CHIRPS rainfall for 2026 ends on 30 Sep. Both models are equally affected, and it should be fixed upstream.

**Reproducibility.** The production retrain was run a second time with the same data and seed (`results/investigation_2026_12/reproducibility/`):

* **Same model:** version 68dfa6d4, with identical trees.
* **What differs:** only the card. Its training periods now name the fitted rows, the early-stopping window and the holdout correctly. They are taken from `card()` in `retrain.py`, corrected during this work. The first run's card listed the classifier's split: training to 16 Sep 2024, validation 2024-25. Those are not the rows this model was fitted on (to 13 Mar 2025) or early-stopped on (21 Mar – 16 Sep 2025). Its `metric_rows` were already correct.

**Promoting the candidate later** (owner's decision):

```
cd packages/ml-pipeline
python -m training.retrain --source db --promote      # retrains and promotes only if GATE passes on the newest holdout
```

To override the gate with this exact candidate instead:

1. Copy `drought_catboost_v2.json` to `drought_catboost_v2.previous.json`.
2. Copy `results/investigation_2026_12/reproducibility/candidate_artifact.json` to `drought_catboost_v2.json`. This is the same model as the one evaluated, with the corrected card.
3. Restart the API and run the daily batch.

**If the candidate is promoted:** `tests/test_ml_predict.py::test_artifact_loads_fast_and_is_well_formed` expects the served artifact to have 47 inputs. Update it to 42 in the same change.

**Rollback:** copy `drought_catboost_v2.previous.json` back to `drought_catboost_v2.json`, restart the API and run the daily batch. Every earlier artifact is also in git history.

## 18. Modified files

None of these changes is committed. The served artifacts (`drought_catboost_v2.json`, `drought_catboost_v2.previous.json`) are not modified.

**ML pipeline (`packages/ml-pipeline/`)**

| File | Change |
|---|---|
| `models/score_regression.py` | **new.** The score-regression model: CatBoostRegressor on the 7-day score change, early stopping on an embargoed window, spread estimate, band probabilities, and export to the backend artifact format |
| `training/retrain.py` | `MODEL_KIND = "score_regression"` and `SCORE_TRAINING` (section 10); class-wise promotion `GATE` and `decide()`; card training periods for the regression's actual splits; registry windows; the classifier path is unchanged |
| `preprocess/features.py` | `DRIFT_CORRECTED_LST` and `add_drift_corrected_lst`: the seven `*_dc` inputs, built on both the training and the serving route; existing inputs bit-identical |
| `preprocess/fit_state.py` | `WARMUP_DAYS` +29 days, so serving reads enough history for the drift under the 30-day rolling mean |
| `serving/batch_predict.py` | stores `forecast_score` / `forecast_score_sd` in the snapshot; `--artifact` to dry-run a candidate (refused without `--dry-run`) |
| `training/experiments.py` | **new.** Walk-forward experiment framework: folds, LOFO decision search, guardrails, selection, grouped unseen-district runs, learning curves |
| `training/audit_drought.py` | **new.** Leakage and label audit (section 7) |
| `training/final_holdout.py` | **new.** The single holdout evaluation with week-block bootstrap (sections 11, 13 – 16) |
| `training/investigation_figures.py` | **new.** The figures in `docs/investigation_2026_12/` |
| `tests/test_retrain.py` | gate: never trades rare-class false alarms for macro F1, must beat persistence; score regression: served rule equals the backend runtime, band probabilities, target matched by date, candidate input set; prior correction equals the runtime |
| `tests/test_lst_drift.py` | the `*_dc` inputs remove the drift and never read the future |
| `MODEL_INVESTIGATION_2026_12.md`, `docs/investigation_2026_12/*.png` | **new.** This report and its figures |
| `catboost_info/*` | overwritten by training runs. Restore with `git checkout -- packages/ml-pipeline/catboost_info`; do not commit |

**Backend (`packages/backend/`)**

| File | Change |
|---|---|
| `app/services/ml/catboost_runtime.py` | serves `catboost-score-regression-v1` artifacts (forecast score, sd, band probabilities) and a per-class prior correction (`class_bias`); classifier artifacts are served exactly as before |
| `app/api/v1/endpoints/ml_predict.py` | responses add `forecast_score` and `forecast_score_sd` (`null` for a classifier) |
| `app/api/v1/endpoints/ml_admin.py` | the deployed model's `format` and its forecast rule, described from the artifact |
| `tests/test_ml_predict.py`, `tests/test_ml_admin.py` | tests for the above |

**Dashboard (`packages/dashboard/src/`)**

| File | Change |
|---|---|
| `app/predictions/page.tsx`, `lib/forecast.ts`, `lib/forecast.test.ts` | the model card's rows, periods, gap and persistence comparison are read from the card. They were fixed text ("Train (2016–22)" and others) |
| `services/api/forecastApi.ts` | card types for both card layouts |
| `app/admin/model-performance/training/page.tsx`, `services/api/mlAdminApi.ts` | training periods for both card layouts; the forecast rule as stated by the backend |

**Repository**

| File | Change |
|---|---|
| `.gitignore` | `packages/ml-pipeline/models/*.py` is tracked; model binaries there stay ignored |
| `.github/workflows/ml-training.yml` | header describes the class-wise gate |

## 19. Remaining limitations

1. **Normal cannot be evaluated or forecast reliably.**
   * There are 41 Normal days in the test year and 50 in the 2023-24 validation year.
   * Every model's Normal F1 interval on the test year includes 0.
   * The acceptance decision turned on this class, and on this evidence it cannot be settled either way. It needs more Normal days, which only time provides.
2. **No new prospective period exists yet.**
   * Labels end on 23 Sep 2026: CHIRPS rainfall for 2026 is 83% complete, and the 7-day target needs the score a week ahead.
   * The next untouched evaluation year (24 Sep 2026 – 23 Sep 2027) can be scored once its labels exist. The live forecasts stored in `gv_predictions` also accumulate an outcome-checked record per model version.
3. **The candidate's spread is too wide.**
   * On the test year 80.4% of forecast scores fall within ±1 sd (a correct spread gives about 68%), and 98.4% within ±2 sd.
   * Its calibration error is 0.076, against 0.024 for a4bf76ca.
   * Cause: the sd is estimated on the 180-day early-stopping window, March to September, the most volatile part of the year. "No change" RMSE there is 8.0 points, against 6.0 over the whole test year.
   * A seasonal or full-year sd is the obvious remedy. It was not tried, because it would have to be selected on the walk-forward folds, not on the test year.
4. **Dry bias in Sindh.** The candidate's forecasts are 0.75 points too dry on average, and it over-calls Moderate in northern and central Sindh (section 15).
5. **Not explored for compute reasons** (8-core, 6 GB machine; section 9):
   * learning rate and random strength on the selected model;
   * bagging and recency weighting;
   * the classifier regularisation grid;
   * E05 / E07;
   * the unseen-district check for the E00 classifier (it ran for the selected model only).
6. **Guardrails on three-year means.** A per-year rare-class guardrail would have shown before the holdout that the selected model loses to the classifier on Normal precision in Normal-poor years (section 9). Future selections should check each validation year, not only the mean.
7. **One seed per experiment.** The top four runs differ by less than 0.0013 LOFO macro F1, which is likely within seed-to-seed variation. That variation was not measured.
8. **Label shift dominates year-to-year macro F1.** Rare-class prevalence swings 5–10× between ordinary years (section 5), so any model's macro F1 will move by ±0.07 from year to year.
9. **Extreme cannot occur** with the current label: the minimum possible score is 23 (section 7). Changing that is a label-design decision outside this investigation.
10. **MODIS Terra drift.**
   * The drift correction (trailing 365-day national mean) follows a slow drift.
   * An abrupt change, such as Terra's end of life or a switch to Aqua or VIIRS, would need the LST inputs re-validated.
11. **Housekeeping before committing.**
    * `packages/ml-pipeline/results/` is git-ignored, so the JSON evidence behind this report is reproducible from the scripts but not committed.
    * The CatBoost run logs in `packages/ml-pipeline/catboost_info/` are tracked files that training runs overwrite. They should be restored, not committed.


## 20. Round 2 (6 December 2026): baselines, other model families, new inputs, per-year guardrails

**What this round set out to answer.** Round 1 left five things open:

* Whether CatBoost adds value beyond simpler baselines and other model families.
* Whether longer rainfall indices and vegetation-condition inputs help.
* Whether a season-aware spread fixes the score regression's calibration.
* Whether an ensemble generalises better.
* Above all, whether any configuration repairs Normal precision in years with few Normal days. That weakness made R01 fail the holdout.

**Method.** Code: `training/experiments_v2.py`. Results: `results/investigation_2026_12/round2/`.

* **Comparability with round 1:**
  * the same three walk-forward validation years, with fold sizes identical to round 1;
  * the same 7-day embargo and the same early-stopping window;
  * the same per-class decision search, with the setting chosen leave-one-fold-out.
* **Pre-registration.** The selection rule was written to `round2/preregistration.json` (2026-12-05 21:55 UTC) before any model of this round was trained. The code refuses to run if the rule in it differs.
* **Changes to the selection rule** (round-1 settings in brackets):
  * The guardrails against E00 apply to **each validation year separately** [the three-year mean]: Watch and Moderate F1 drop at most 0.01; Normal and Severe precision do not drop (no Normal call counts as precision 0); macro F1 drops at most 0.01.
  * A new calibration guardrail: mean top-label ECE at most E00's + 0.02.
* **Holdout acceptance:** the round-1 criteria, unchanged.
* **The holdout year was not read in this round.** `prepare()` drops it before anything runs, and an assertion checks this. Because no candidate was selected (below), the year was not used for a second look either.

**New inputs (R10, R12).**

| Input | Method | Leakage check |
|---|---|---|
| SPI-1, SPI-6, SPI-12 | The production SPI code (gamma fitted per district and calendar month on totals up to 31 Dec 2022) | Run on a complete daily calendar per district. The frame has 3,671 missing district-days, and row-based rolling sums would have spanned more than the window |
| VCI | Kogan (1995): 30-day NDVI between the district-month minimum and maximum, fitted up to 31 Dec 2022 | Past rows only |
| NDVI trend | 7-day NDVI mean minus its value 30 days earlier | Past rows only |

**Not available:** evapotranspiration (MOD16A2) and soil moisture.

* MOD16A2 is in the ingestion registry with `enabled=False`, and no soil-moisture product is registered. Neither has ever been stored.
* Adding them needs an Earth Engine backfill of 10 years, which was not run. No values were invented.

### 20.1 Results on the three validation years

Columns:

* **Train acc:** served accuracy on the rows each model was fitted on.
* **Macro F1 (LOFO):** each validation year scored at the decision setting chosen on the other two.
* **Per year:** 2022-23 / 2023-24 / 2024-25.
* **ECE:** top-label calibration error of the served probabilities.

The two baseline rules (no change, seasonal persistence and seasonal average) are not tuned. Logistic regression gets the same decision search as the tree models.

| Run | Model | Train acc | Val acc | Macro F1 (LOFO) | Per year | Weighted F1 | Balanced acc | ECE | Passes |
|---|---|---|---|---|---|---|---|---|---|
| R01_score_lst_corrected | CatBoost score regression (round 1) | 0.822 | 0.774 | 0.5777 | 0.562 / 0.495 / 0.676 | 0.770 | 0.562 | 0.029 | no |
| R11_score_seasonal_sd | R01 + seasonal spread | 0.817 | 0.772 | 0.5707 | 0.550 / 0.494 / 0.668 | 0.768 | 0.552 | 0.020 | no |
| R12_score_multi_seasonal_sd | R10 + seasonal spread | 0.819 | 0.772 | 0.5702 | 0.545 / 0.498 / 0.668 | 0.767 | 0.552 | 0.027 | no |
| R10_score_multi | R01 + SPI-1/6/12, VCI, NDVI trend | 0.819 | 0.770 | 0.5671 | 0.537 / 0.497 / 0.667 | 0.765 | 0.555 | 0.036 | no |
| M04_lgbm_score | LightGBM score regression | 0.831 | 0.769 | 0.5665 | 0.540 / 0.492 / 0.667 | 0.766 | 0.549 | 0.019 | no |
| E00_baseline | CatBoost classifier (live settings) | 0.801 | 0.757 | 0.5615 | 0.545 / 0.495 / 0.644 | 0.758 | 0.597 | 0.015 | yes |
| M03_rf_balanced | Random Forest, balanced bootstrap | 0.827 | 0.745 | 0.5532 | 0.550 / 0.477 / 0.632 | 0.748 | 0.604 | 0.031 | no |
| B04_logistic | Logistic regression | 0.767 | 0.750 | 0.5530 | 0.538 / 0.481 / 0.639 | 0.751 | 0.607 | 0.030 | no |
| M01_lgbm_clf | LightGBM classifier | 0.785 | 0.749 | 0.5500 | 0.529 / 0.486 / 0.635 | 0.749 | 0.566 | 0.025 | no |
| M02_xgb_clf | XGBoost classifier | 0.784 | 0.745 | 0.5435 | 0.526 / 0.473 / 0.631 | 0.744 | 0.568 | 0.035 | no |
| M05_ensemble_R01_E00 | Ensemble R01 + E00 | 0.791 | 0.761 | 0.5406 | 0.511 / 0.463 / 0.648 | 0.757 | 0.515 | 0.050 | no |
| B01_no_change | No change (today's class) | 0.749 | 0.736 | 0.5311 | 0.492 / 0.472 / 0.629 | 0.735 | 0.529 | 0.264 | n/a |
| B02_seasonal_persistence | Seasonal persistence (class one year earlier) | 0.508 | 0.509 | 0.2726 | 0.223 / 0.270 / 0.325 | 0.515 | 0.277 | 0.491 | n/a |
| B03_seasonal_average | Historical seasonal average | 0.572 | 0.619 | 0.2637 | 0.249 / 0.274 / 0.268 | 0.570 | 0.275 | 0.381 | n/a |

| Run | Normal P / R / F1 | Watch P / R / F1 | Moderate P / R / F1 | Severe P / R / F1 | Normal right / calls, by year |
|---|---|---|---|---|---|
| R01_score_lst_corrected | 0.515 / 0.254 / 0.318 | 0.757 / 0.626 / 0.685 | 0.798 / 0.869 / 0.832 | 0.456 / 0.500 / 0.477 | 35/45, 0/8, 456/594 |
| R11_score_seasonal_sd | 0.474 / 0.245 / 0.311 | 0.750 / 0.631 / 0.685 | 0.798 / 0.865 / 0.830 | 0.448 / 0.469 / 0.457 | 38/58, 0/5, 422/550 |
| R12_score_multi_seasonal_sd | 0.501 / 0.253 / 0.318 | 0.763 / 0.611 / 0.678 | 0.793 / 0.876 / 0.832 | 0.445 / 0.466 / 0.452 | 37/50, 0/4, 446/585 |
| R10_score_multi | 0.498 / 0.251 / 0.309 | 0.765 / 0.605 / 0.675 | 0.792 / 0.874 / 0.830 | 0.435 / 0.489 / 0.454 | 32/43, 0/7, 461/614 |
| M04_lgbm_score | 0.500 / 0.243 / 0.307 | 0.743 / 0.636 / 0.685 | 0.799 / 0.859 / 0.827 | 0.438 / 0.461 / 0.447 | 34/46, 0/6, 433/568 |
| E00_baseline | 0.279 / 0.429 / 0.334 | 0.719 / 0.661 / 0.688 | 0.810 / 0.822 / 0.816 | 0.364 / 0.477 / 0.408 | 88/376, 8/121, 531/988 |
| M03_rf_balanced | 0.270 / 0.466 / 0.328 | 0.679 / 0.691 / 0.685 | 0.819 / 0.785 / 0.802 | 0.365 / 0.474 / 0.399 | 79/379, 15/258, 544/1000 |
| B04_logistic | 0.226 / 0.470 / 0.303 | 0.721 / 0.618 / 0.665 | 0.801 / 0.830 / 0.815 | 0.378 / 0.510 / 0.429 | 95/512, 2/195, 692/1435 |
| M01_lgbm_clf | 0.311 / 0.386 / 0.337 | 0.707 / 0.640 / 0.671 | 0.799 / 0.823 / 0.811 | 0.379 / 0.416 / 0.381 | 64/227, 10/147, 493/847 |
| M02_xgb_clf | 0.291 / 0.403 / 0.324 | 0.703 / 0.625 / 0.662 | 0.795 / 0.824 / 0.809 | 0.383 / 0.419 / 0.379 | 71/308, 12/206, 475/814 |
| M05_ensemble_R01_E00 | 0.503 / 0.206 / 0.272 | 0.707 / 0.651 / 0.678 | 0.798 / 0.841 / 0.819 | 0.456 / 0.363 / 0.394 | 24/33, 0/4, 386/494 |
| B01_no_change | 0.301 / 0.271 / 0.285 | 0.662 / 0.648 / 0.655 | 0.794 / 0.801 / 0.797 | 0.380 / 0.396 / 0.388 | 35/199, 3/50, 447/670 |
| B02_seasonal_persistence | 0.023 / 0.031 / 0.016 | 0.365 / 0.389 / 0.377 | 0.637 / 0.599 / 0.616 | 0.094 / 0.088 / 0.082 | 18/613, 0/195, 2/50 |
| B03_seasonal_average | 0.000 / 0.000 / 0.000 | 0.440 / 0.241 / 0.311 | 0.657 / 0.858 / 0.744 | 0.000 / 0.000 / 0.000 | 0/0, 0/0, 0/0 |

**Class support** in the three validation years: Normal 198 / 50 / 778, Watch 15,220 / 12,846 / 12,386, Moderate 24,222 / 27,191 / 27,169, Severe 1,195 / 1,211 / 2,197.

**Paired week-block bootstrap** (macro F1 pooled over the three years, 154 ISO weeks resampled, 1,000 draws):

| Comparison | Difference | 95% interval | Draws positive |
|---|---|---|---|
| E00 (live settings) − no change | +0.020 | −0.012 to +0.053 | 88% |
| E00 − R01 | −0.038 | −0.071 to −0.006 | 1% |

### 20.2 Findings

1. **Selection: no winner.** No run passes the pre-registered per-year guardrails, so no new model is selected, the holdout is not read again, and a4bf76ca stays served.
   * Every score regression (R01, R10, R11, R12, M04) fails in 2023-24 on Normal precision and Watch F1.
   * Every other family fails several checks.
2. **What CatBoost adds over persistence is modest.**
   * E00 beats "no change" in every year: 0.545 / 0.495 / 0.644 against 0.492 / 0.472 / 0.629.
   * Pooled over the three years, the gain (+0.020) is not statistically certain: its 95% interval includes 0.
   * Seasonal persistence (0.273) and the seasonal average (0.264) are far worse. The drought class next week follows this season's rainfall, not last year's.
3. **Model family.**
   * Logistic regression (0.553) comes within 0.009 of the CatBoost classifier (0.562). Most of the predictable signal is close to linear in these inputs.
   * LightGBM (0.550), XGBoost (0.544) and a balanced Random Forest (0.553) do not beat CatBoost.
   * The two score regressions, CatBoost (R01, 0.578) and LightGBM (M04, 0.567), remain the best formulation on the three-year mean.
4. **Normal in Normal-poor years is not forecastable by any tested model.** In 2023-24 (50 Normal days):
   * E00 is right on 8 of 121 Normal calls;
   * LightGBM 10 of 147, XGBoost 12 of 206, Random Forest 15 of 258;
   * the regressions 0 of 4–8.

   All are below 7%. The per-year guardrail compares precisions that are all near zero, and on 50 days these are statistically indistinguishable. The rule was applied as written. For future rounds, a minimum-support or significance condition per year would be the better guardrail. It was **not** applied here, because it was not pre-registered.
5. **New inputs do not help.**
   * SPI-1/6/12, VCI and the NDVI trend lower the regression's macro F1: R10 0.567 against R01 0.578.
   * They also worsen its calibration (ECE 0.036 against 0.029).
   * They are not added to production.
6. **The seasonal spread fixes calibration, not classification.**
   * R11 is the same model as R01 (identical tree counts per year), with the spread rescaled by each month's observed volatility in the training rows.
   * ECE falls from 0.029 to 0.020.
   * Macro F1 falls slightly, from 0.578 to 0.571, and Normal precision from 0.515 to 0.474.
7. **The ensemble** of R01 and E00, averaged with the classifier's training weights divided out (fixed in advance), is worse than either member: 0.541.
8. **Training accuracy** across the tree models is 0.78–0.83, against 0.75–0.77 on validation. No configuration shows a large accuracy gap; the overfitting found in round 1 is class-specific (Normal).

### 20.3 The Extreme class

**Why Extreme cannot occur.** The score is rebuilt from its components with 100% agreement on every development row, so the arithmetic is confirmed.

* NDVI is scaled over its theoretical range, −1 to +1.
* Pakistan's district NDVI never falls below 0.064, which scales to 53.2. Its 40% weight therefore contributes at least 21.3 points.
* The lowest score in ten years is 23, so Extreme (below 20) cannot occur.

**The standard alternative: VCI scaling.** Vegetation would be scaled relative to each district's own range for the month (VCI, already implemented in `preprocess/target.py`). On the development rows the class mix would change from the current to the VCI-scaled share:

| Class | Current | VCI-scaled |
|---|---|---|
| Normal | 0.6% | 3.8% |
| Watch | 34.0% | 28.2% |
| Moderate | 61.1% | 42.1% |
| Severe | 4.4% | 23.7% |
| Extreme | none | 2.2% |

**Not adopted.** With the current floors (80 / 60 / 40 / 20), VCI scaling would call almost a quarter of all district-days Severe. Adopting it needs the class floors recalibrated against independent drought evidence, such as Pakistan Meteorological Department drought bulletins or reported crop losses. That is a methodology decision, outside model tuning. The label is unchanged.

### 20.4 Stale inputs

* **Data lag.** The newest complete inputs are from 30 Sep 2026, because CHIRPS rainfall for 2026 ends there. The forecasts are therefore 65 days old.
* **The system already handles this honestly:**
  * Every forecast carries `data_as_of` (the input date) and `prediction_date`.
  * The forecast page shows "data as of" per district and for the whole set.
  * `services/ml/freshness.py` reports forecasts with inputs older than 21 days as not current.
  * The alert stage refuses to alert on them.
* **No changes were needed.** No missing value is filled forward beyond its product's publication cadence, and nothing is filled from later dates (truncation test, section 7).

### 20.5 Recommendation

* **Keep a4bf76ca in production.** Neither round produced a candidate that passes its pre-registered criteria, and the round-2 rule is stricter than round 1's.
* **The most promising formulation remains the score regression** (R01):
  * best macro F1 on the three-year mean, significantly above E00 when pooled;
  * Severe precision higher in every year;
  * a Normal weakness only in Normal-poor years, which no tested model handles well.
* **Two things could change the decision:**
  * a new untouched year of labels, available once CHIRPS completes 2026 and the year to 23 Sep 2027 is labelled;
  * a pre-registered, significance-based per-year guardrail.
* **The weekly retrain** keeps training score-regression candidates (`MODEL_KIND` in `retrain.py`). The class-wise `GATE` rejects them unless they pass on the newest holdout, so the live model cannot be replaced by a worse one.
