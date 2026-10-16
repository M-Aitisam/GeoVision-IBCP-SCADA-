# Extended model comparison

Seven additional models, trained on the same splits (train 2016-2022, validation 2023, test 2024-2026), the same features (47 tabular / 42 per day in 30-day windows) and the same balanced class weights as the earlier XGBoost/LSTM/GRU, scored by the same evaluation code. Metrics are plain argmax. Early stopping and every choice below use validation only. Test is reported, never used to choose.

**Overfitting flag:** train−validation macro F1, train−test macro F1 or train−test weighted F1 above 0.10.

## All models

| Model | Family | Train F1 m / w | Val F1 m / w | Test F1 m / w | Train−Val (macro) | Train−Test (macro / weighted) | Test ROC-AUC | Overfits? | Train time | Inference / 1k | Size |
|---|---|---|---|---|---|---|---|---|---|---|---|
| XGBoost (earlier) | reference · boosting | 0.751 / 0.835 | 0.434 / 0.666 | 0.406 / 0.666 | +0.317 | +0.345 / +0.169 | 0.829 | **yes** | 7.2 min | 71.8 ms | 6.95 MB |
| CatBoost | Tier 1 · boosting | 0.522 / 0.693 | 0.448 / 0.642 | 0.439 / 0.660 | +0.074 | +0.083 / +0.033 | 0.845 | no | 1.7 min | 1.3 ms | 1.09 MB |
| LightGBM | Tier 1 · boosting | 0.709 / 0.809 | 0.429 / 0.663 | 0.401 / 0.660 | +0.279 | +0.308 / +0.149 | 0.823 | **yes** | 1.4 min | 77.1 ms | 7.43 MB |
| TabNet | Tier 2 · DL tabular | 0.498 / 0.672 | 0.420 / 0.641 | 0.426 / 0.641 | +0.078 | +0.072 / +0.031 | 0.806 | no | 20.9 min | 70.8 ms | 0.51 MB |
| LSTM (earlier) | reference · DL sequence | 0.492 / 0.683 | 0.367 / 0.592 | 0.398 / 0.631 | +0.125 | +0.094 / +0.052 | 0.813 | **yes** | 22.8 min | 191.5 ms | 1.71 MB |
| Random Forest | Tier 1 · bagging | 0.601 / 0.740 | 0.421 / 0.600 | 0.389 / 0.621 | +0.179 | +0.212 / +0.119 | 0.807 | **yes** | 1.8 min | 242.1 ms | 114.71 MB |
| Random Forest (regularised) | Tier 1 · bagging, gap-constrained | 0.486 / 0.660 | 0.394 / 0.564 | 0.411 / 0.595 | +0.092 | +0.075 / +0.066 | 0.812 | no | 1.0 min | 143.0 ms | 29.53 MB |
| GRU (earlier) | reference · DL sequence | 0.487 / 0.678 | 0.384 / 0.589 | 0.408 / 0.593 | +0.103 | +0.080 / +0.085 | 0.806 | **yes** | 17.6 min | 156.5 ms | 1.31 MB |
| 1D CNN | Tier 3 · DL sequence | 0.454 / 0.642 | 0.361 / 0.574 | 0.385 / 0.569 | +0.092 | +0.068 / +0.073 | 0.757 | no | 2.0 min | 12.6 ms | 0.22 MB |
| ExtraTrees | Tier 1 · bagging | 0.389 / 0.562 | 0.334 / 0.500 | 0.328 / 0.515 | +0.055 | +0.061 / +0.047 | 0.801 | no | 1.4 min | 245.3 ms | 46.85 MB |
| Persistence (today's class) | reference | 0.436 / 0.675 | 0.400 / 0.627 | 0.524 / 0.686 | - | - | - | - | - | - | - |

Spread across seeds (test, mean of the kept seed ± std across seeds):

| Model | Seeds | Test F1 weighted | Test F1 macro |
|---|---|---|---|
| CatBoost | [42, 43, 44] | 0.660 ± 0.002 | 0.439 ± 0.006 |
| LightGBM | [42, 43, 44] | 0.660 ± 0.002 | 0.401 ± 0.002 |
| Random Forest | [42, 43, 44] | 0.621 ± 0.001 | 0.389 ± 0.002 |
| ExtraTrees | [42, 43, 44] | 0.515 ± 0.005 | 0.328 ± 0.006 |
| Random Forest (regularised) | [42, 43, 44] | 0.595 ± 0.005 | 0.411 ± 0.010 |
| TabNet | [42, 43, 44] | 0.641 ± 0.004 | 0.426 ± 0.020 |
| 1D CNN | [42, 43, 44] | 0.569 ± 0.012 | 0.385 ± 0.007 |

![comparison](figures/model_comparison_extended.png)

## Rankings

**By test F1 (weighted)**

1. XGBoost (earlier): 0.666  *(overfits)*
2. CatBoost: 0.660
3. LightGBM: 0.660  *(overfits)*
4. TabNet: 0.641
5. LSTM (earlier): 0.631  *(overfits)*
6. Random Forest: 0.621  *(overfits)*
7. Random Forest (regularised): 0.595
8. GRU (earlier): 0.593  *(overfits)*
9. 1D CNN: 0.569
10. ExtraTrees: 0.515
   Persistence: 0.686

**By overfitting gap (train − validation macro F1, lower is better)**

1. ExtraTrees: +0.055
2. CatBoost: +0.074
3. TabNet: +0.078
4. Random Forest (regularised): +0.092
5. 1D CNN: +0.092
6. GRU (earlier): +0.103
7. LSTM (earlier): +0.125
8. Random Forest: +0.179
9. LightGBM: +0.279
10. XGBoost (earlier): +0.317

**By test ROC-AUC (macro, one-vs-rest)**

1. CatBoost: 0.845
2. XGBoost (earlier): 0.829
3. LightGBM: 0.823
4. LSTM (earlier): 0.813
5. Random Forest (regularised): 0.812
6. Random Forest: 0.807
7. TabNet: 0.806
8. GRU (earlier): 0.806
9. ExtraTrees: 0.801
10. 1D CNN: 0.757

## Learning curves

![learning curves](figures/learning_curves_all.png)

## Confusion matrices (test)

![confusion](figures/confusion_matrices_all.png)

## Recommendation

- **Models that do not overfit:** CatBoost, ExtraTrees, Random Forest (regularised), TabNet, 1D CNN.
- **Models that overfit (gap > 0.10):** LightGBM, Random Forest, XGBoost (earlier), LSTM (earlier), GRU (earlier).
- **Recommended model:** **CatBoost**, the best validation weighted F1 (0.642) among the models that do not overfit. Test: weighted F1 0.660, macro F1 0.439, train−val gap +0.074.
- **Recommended deep-learning model:** **TabNet** (validation weighted F1 0.641; test weighted 0.641, macro 0.426; gap +0.078).
- Against persistence (test weighted 0.686, macro 0.524): the recommended model does not beat it on weighted F1 and does not beat it on macro F1.
- Against persistence (test weighted 0.686, macro 0.524): the deep-learning model does not beat it on weighted F1 and does not beat it on macro F1.

### Honest assessment

- Boosted trees (XGBoost, LightGBM, CatBoost) fit the training years far better than any later year. Early stopping limits this but does not remove it: the training rows are 7 years of 119 districts, and consecutive days are near-duplicates, so a flexible model can memorise them.
- Bagged forests and small convolutional models have the smallest gaps, as expected: averaging de-correlated trees, and a few thousand convolution weights, leave little room to memorise.
- Persistence stays hard to beat on test because 2024-26 behaves differently from 2016-23 (Normal districts stay Normal far more often). No model trained on earlier years can learn that from its training data.

### If nothing beats persistence: next steps

1. Predict the *change* in class (worse / same / better) or the 14-day-ahead score, and add it to today's class. Persistence then becomes the starting point instead of the competitor.
2. A shorter lead time (7 days) or a 3-class label (Normal+Watch / Moderate / Severe+), so fewer forecasts depend on scores sitting at the Watch/Moderate boundary of 60.
3. Weather-forecast inputs (14-day precipitation outlook): the rain still to fall is the main unknown in a 14-day drought forecast.
4. More history (2000-2015 MODIS/CHIRPS) for the rare classes, and yearly retraining with drift monitoring.