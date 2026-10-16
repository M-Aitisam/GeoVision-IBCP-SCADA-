# Drought forecast: model comparison

Task: predict each district's drought class **14 days ahead** (0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme).
Data: 292,446 training rows (2016-2022), 41,668 validation (2023), 112,276 test (2024 onward), 119 districts. Split is chronological.

Test metrics use per-class decision offsets fitted on validation (see `training/evaluate.py`). Macro averages cover the classes present in test (Normal, Watch, Moderate, Severe). Extreme never occurs in the data.

## Test set results

| Model | Accuracy | F1 macro | F1 weighted | Precision (macro) | Recall (macro) | ROC-AUC (macro) | Train time | Inference / 1k rows |
|---|---|---|---|---|---|---|---|---|
| Persistence | 0.6852 | 0.5239 | 0.6856 | 0.5236 | 0.5245 | 0.6866 | 0.0 min | - |
| XGBoost | 0.6788 | 0.4345 | 0.6832 | 0.4313 | 0.4673 | 0.8443 | 3.3 min | 52.4 ms |
| LSTM | 0.6684 | 0.4669 | 0.6738 | 0.4401 | 0.5324 | 0.8414 | 23.0 min | 189.7 ms |
| Ensemble | 0.6788 | 0.4407 | 0.6844 | 0.4349 | 0.4781 | 0.8513 | 0.0 min | - |

Plain argmax, without calibration:

| Model | Accuracy | F1 macro | F1 weighted |
|---|---|---|---|
| XGBoost | 0.6691 | 0.4285 | 0.6761 |
| LSTM | 0.6147 | 0.4410 | 0.6355 |
| Ensemble | 0.6715 | 0.4320 | 0.6785 |

## Per-class F1 (test)

| Model | Normal | Watch | Moderate | Severe |
|---|---|---|---|---|
| Persistence | 0.511 | 0.729 | 0.647 | 0.209 |
| XGBoost | 0.178 | 0.735 | 0.648 | 0.177 |
| LSTM | 0.328 | 0.720 | 0.639 | 0.180 |
| Ensemble | 0.188 | 0.725 | 0.663 | 0.187 |

Test support: Normal 1,844, Watch 62,084, Moderate 47,138, Severe 1,210

## ROC-AUC per class (test, one-vs-rest)

| Model | Normal | Watch | Moderate | Severe |
|---|---|---|---|---|
| XGBoost | 0.906 | 0.783 | 0.776 | 0.913 |
| LSTM | 0.925 | 0.763 | 0.767 | 0.910 |
| Ensemble | 0.930 | 0.787 | 0.774 | 0.914 |

## Confusion matrices (test; rows = actual, columns = predicted)

**Persistence**

| | Normal | Watch | Moderate | Severe | Extreme |
|---|---|---|---|---|---|
| Normal | 933 | 844 | 67 | 0 | 0 |
| Watch | 872 | 44,944 | 16,190 | 78 | 0 |
| Moderate | 5 | 15,397 | 30,791 | 945 | 0 |
| Severe | 0 | 27 | 923 | 260 | 0 |
| Extreme | 0 | 0 | 0 | 0 | 0 |

**XGBoost**

| | Normal | Watch | Moderate | Severe | Extreme |
|---|---|---|---|---|---|
| Normal | 282 | 1,548 | 14 | 0 | 0 |
| Watch | 975 | 44,933 | 15,908 | 268 | 0 |
| Moderate | 72 | 13,688 | 30,581 | 2,797 | 0 |
| Severe | 0 | 75 | 719 | 416 | 0 |
| Extreme | 0 | 0 | 0 | 0 | 0 |

**LSTM**

| | Normal | Watch | Moderate | Severe | Extreme |
|---|---|---|---|---|---|
| Normal | 1,029 | 795 | 20 | 0 | 0 |
| Watch | 3,035 | 44,377 | 14,530 | 142 | 0 |
| Moderate | 362 | 15,915 | 29,357 | 1,504 | 0 |
| Severe | 0 | 35 | 892 | 283 | 0 |
| Extreme | 0 | 0 | 0 | 0 | 0 |

**Ensemble**

| | Normal | Watch | Moderate | Severe | Extreme |
|---|---|---|---|---|---|
| Normal | 310 | 1,518 | 16 | 0 | 0 |
| Watch | 1,067 | 42,834 | 17,924 | 259 | 0 |
| Moderate | 76 | 11,647 | 32,628 | 2,787 | 0 |
| Severe | 0 | 70 | 702 | 438 | 0 |
| Extreme | 0 | 0 | 0 | 0 | 0 |

## Recommendation

**LSTM** has the best test macro F1 (0.467), with accuracy 0.668 against the persistence baseline's 0.685.

The proposal target (F1 >= 0.7) is **not** met on macro F1 (0.467). The best weighted F1 is 0.684. Macro F1 is held down by the rare Normal and Severe classes (about 1-2% of test rows each) and by scores sitting on the Watch/Moderate boundary (score 60), where a two-week forecast is close to a coin flip.

Figures: `figures/model_comparison.png`, `figures/confusion_<model>.png`.
