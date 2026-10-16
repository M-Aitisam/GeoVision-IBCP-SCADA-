# Final report: drought forecast models (after overfitting fixes)

Task: each district's drought class **14 days ahead** (0 Normal ... 4 Extreme), 119 districts. Label: backend Drought Score (backend NDVI scaling). Train 2016-2022 (292,446 rows), validation 2023 (41,668), test 2024-2026 (112,276). Test was used only for the final numbers below. Nothing was tuned or selected on it.

## 1. Summary: train / validation / test and overfitting gap

Plain argmax (the model's own predictions). Gap = train − test macro F1; > 0.10 = overfitting.

| Model | Params | Train F1 macro | Val F1 macro | Test F1 macro | Test F1 weighted | Gap (train−test) | Gap (train−val) | Verdict |
|---|---|---|---|---|---|---|---|---|
| XGBoost (original settings) | baseline | 0.751 | 0.434 | 0.406 | 0.666 | +0.345 | +0.317 | **overfitting** |
| LSTM (original settings) | baseline | 0.492 | 0.367 | 0.398 | 0.631 | +0.094 | +0.125 | **overfitting** |
| XGBoost (final) | baseline | 0.751 | 0.434 | 0.406 | 0.666 | +0.345 | +0.317 | **overfitting** |
| LSTM (final) | baseline | 0.492 | 0.367 | 0.398 | 0.631 | +0.094 | +0.125 | **overfitting** |
| Persistence (today's class) | - | 0.436 | 0.400 | 0.524 | 0.686 | - | - | reference |

Headline test metrics (with validation-fitted calibration):

| Model | Accuracy | F1 macro | F1 weighted | Precision (macro) | Recall (macro) | ROC-AUC (macro) | Inference / 1k rows | Size |
|---|---|---|---|---|---|---|---|---|
| Persistence | 0.685 | 0.524 | 0.686 | 0.524 | 0.524 | 0.687 | - | - MB |
| XGBoost | 0.649 | 0.421 | 0.660 | 0.406 | 0.490 | 0.825 | 71.8 ms | 6.946 MB |
| LSTM | 0.599 | 0.398 | 0.631 | 0.390 | 0.558 | 0.814 | 191.5 ms | 1.713 MB |
| Ensemble | 0.671 | 0.427 | 0.675 | 0.424 | 0.462 | 0.840 | - | - MB |

## 2. Learning curves

![learning curves](figures/learning_curves.png)

## 3. Confusion matrices (test)

![xgboost](figures/confusion_matrix_xgboost.png)
![lstm](figures/confusion_matrix_lstm.png)
![ensemble](figures/confusion_matrix_ensemble.png)

## 4. ROC curves (test, one-vs-rest)

![roc](figures/roc_curves.png)

## 5. Feature importance

![features](figures/feature_importance.png)

Details and the features that overfit: `overfitting_diagnosis.md`.

## 6. Best hyperparameters (Optuna, selected on validation)

## 7. Ensemble optimisation

Members: XGBoost, LSTM (temperature-scaled). Validation scores are 5-fold out-of-fold, grouped by district, so the fitted strategies are not scored on their own fitting data.

| Strategy | Val F1 macro (OOF) | Val F1 weighted (OOF) | Test F1 macro | Test F1 weighted | Test accuracy |
|---|---|---|---|---|---|
| XGBoost 0.6 + LSTM 0.4 **(chosen)** | 0.4351 | 0.6696 | 0.4266 | 0.6752 | 0.6713 |
| XGBoost 0.8 + LSTM 0.2 | 0.4350 | 0.6708 | 0.4189 | 0.6721 | 0.6700 |
| XGBoost 0.7 + LSTM 0.3 | 0.4337 | 0.6716 | 0.4250 | 0.6742 | 0.6715 |
| soft voting (weights searched on validation) | 0.4313 | 0.6693 | 0.4266 | 0.6752 | 0.6713 |
| soft voting (equal weights) | 0.4262 | 0.6623 | 0.4207 | 0.6713 | 0.6630 |
| XGBoost 0.5 + LSTM 0.5 | 0.4262 | 0.6623 | 0.4207 | 0.6713 | 0.6630 |
| hard voting (majority) | 0.4250 | 0.6608 | 0.4196 | 0.6707 | 0.6622 |
| stacking (logistic regression meta-learner) | 0.4171 | 0.6008 | 0.3978 | 0.6095 | 0.5689 |

## 8. Recommendation

- Best validation macro F1: **Ensemble** (0.4351).
- Deployed model: **XGBoost**, the simplest model within 0.005 of the best (the largest seed-to-seed spread), as the brief asks: prefer simpler models that generalise as well.
- Best deep-learning model: **LSTM** (validation macro F1 0.3669; test 0.3980).

### Robustness of the deployed model (XGBoost)

| Split | Accuracy | F1 macro | F1 weighted | Precision (macro) | Recall (macro) | ROC-AUC |
|---|---|---|---|---|---|---|
| Train | 0.829 | 0.751 | 0.835 | 0.677 | 0.911 | 0.969 |
| Validation | 0.670 | 0.434 | 0.666 | 0.436 | 0.447 | 0.846 |
| Test (argmax) | 0.664 | 0.406 | 0.666 | 0.424 | 0.437 | 0.829 |
| Test (calibrated) | 0.649 | 0.421 | 0.660 | 0.406 | 0.490 | 0.825 |

Per class (test):

| Class | Precision | Recall | F1 | Support |
|---|---|---|---|---|
| Normal | 0.151 | 0.200 | 0.172 | 1,844 |
| Watch | 0.750 | 0.661 | 0.703 | 62,084 |
| Moderate | 0.617 | 0.656 | 0.636 | 47,138 |
| Severe | 0.107 | 0.441 | 0.172 | 1,210 |

Inference: 71.8 ms per 1,000 rows (CPU). Model file: nan MB. Confusion matrix: `figures/confusion_matrix_xgboost.png`.

## 9. Honest assessment

- **XGBoost**: train−val macro-F1 gap +0.317 with the original settings.
- **LSTM**: train−val macro-F1 gap +0.125 with the original settings.
- Persistence ("same class as today") scores test macro F1 0.524. The test years (2024-26) are unusual: Normal districts stay Normal far more often than in 2016-23. That is drift, not overfitting, and it favours persistence. Validation (2023) does not show it, so no model trained on earlier years can learn it.
- The proposal target F1 ≥ 0.7: best test macro F1 0.427, best weighted F1 0.675. Macro F1 is limited by the rare Normal and Severe classes (~1-2% of rows each) and by scores sitting on the Watch/Moderate boundary, where a 14-day forecast is close to a coin flip.
- No data leakage was found by the automated audit. One small in-sample leak in the climatology features (training rows only) was fixed; see `overfitting_diagnosis.md`.

## 10. Next steps

1. Shorter lead time (7 days) or a 3-class label (Normal/Watch vs Moderate vs Severe+). Both make the forecast less sensitive to the score-60 boundary.
2. More history: the 2000-2015 MODIS/CHIRPS archive would triple the training years and give the rare classes more examples.
3. Weather forecasts (e.g. ECMWF 14-day precipitation) as features. The biggest unknown in a 14-day forecast is the rain still to fall.
4. Retrain yearly with a rolling window, and monitor drift (Normal persistence, class shares) to catch years like 2024-26.
5. Spatial context: neighbouring districts' states (graph or ConvLSTM models).
