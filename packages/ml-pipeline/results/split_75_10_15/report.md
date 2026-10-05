# XGBoost and CatBoost, 75 / 10 / 15 chronological split

Generated 2026-10-05T20:09 UTC by `python -m training.train_75_10_15`. Target: drought class 14 days ahead (0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme).

## Data split

| Split | Rows | Share | Dates | Normal | Watch | Moderate | Severe | Extreme |
|---|---:|---:|---|---:|---:|---:|---:|---:|
| training | 335,661 | 75.2% | 2016-03-16 to 2023-12-16 | 1,797 | 118,405 | 199,339 | 16,120 | 0 |
| validation | 43,266 | 9.7% | 2023-12-31 to 2024-12-31 | 174 | 22,532 | 20,031 | 529 | 0 |
| test | 67,441 | 15.1% | 2025-01-15 to 2026-08-05 | 1,667 | 39,828 | 25,167 | 779 | 0 |

47 input features, 119 districts. Purged at the cuts (label crosses the boundary): 3,248 rows.

## Results

| Model | Split | Accuracy | Precision (macro) | Recall (macro) | F1 macro | F1 weighted | Log-loss | ROC-AUC |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| XGBoost | training | 0.8259 | 0.6834 | 0.9094 | 0.7559 | 0.8313 | 0.4130 | 0.9672 |
| XGBoost | validation | 0.6825 | 0.4154 | 0.4541 | 0.4293 | 0.6856 | 0.6493 | 0.8412 |
| XGBoost | test | 0.6758 | 0.5090 | 0.4704 | 0.4341 | 0.6788 | 0.7005 | 0.8579 |
| CatBoost | training | 0.6799 | 0.4941 | 0.8139 | 0.5350 | 0.7002 | 0.6918 | 0.9104 |
| CatBoost | validation | 0.6426 | 0.3916 | 0.5923 | 0.4093 | 0.6611 | 0.7409 | 0.8457 |
| CatBoost | test | 0.6608 | 0.4574 | 0.5974 | 0.4748 | 0.6831 | 0.7232 | 0.8620 |
| Persistence baseline | training | 0.6781 | | | 0.4438 | 0.6781 | | |
| Persistence baseline | validation | 0.6306 | | | 0.3928 | 0.6304 | | |
| Persistence baseline | test | 0.7068 | | | 0.5283 | 0.7077 | | |

## Training details

| | XGBoost | CatBoost |
|---|---:|---:|
| Best iteration | 1384 | 468 |
| Trees kept | 1385 | 469 |
| Training time (s) | 985.7 | 243.8 |
| Overfitting gap (train − val F1 macro) | 0.3266 | 0.1257 |
| Temperature (fitted on validation) | 1.224 | 0.893 |
| Test ECE before → after | 0.0615 → 0.0318 | 0.0325 → 0.0244 |

**XGBoost hyperparameters:** `tree_method=hist`, `objective=multi:softprob`, `eval_metric=mlogloss`, `n_jobs=-1`, `n_estimators=4000`, `learning_rate=0.03`, `max_depth=5`, `min_child_weight=20`, `subsample=0.8`, `colsample_bytree=0.8`, `reg_alpha=0.1`, `reg_lambda=5.0`, `gamma=0.5`, `early_stopping_rounds=100`, `random_state=42`

**CatBoost hyperparameters:** `depth=6`, `learning_rate=0.03`, `l2_leaf_reg=3.0`, `iterations=1000`, `early_stopping_rounds=50`, `loss_function=MultiClass`, `eval_metric=TotalF1:average=Macro`, `use_best_model=True`, `random_seed=42`

## 14-day forecast

119 districts. Data as of 2026-07-27 to 2026-08-19; forecast covers 2026-07-28 to 2026-09-02. The two models agree on 78.5% of district-days. Full table: `forecast_14d.csv`.

| Class | XGBoost (day 14) | CatBoost (day 14) |
|---|---:|---:|
| Normal | 0 | 23 |
| Watch | 59 | 51 |
| Moderate | 60 | 44 |
| Severe | 0 | 1 |
| Extreme | 0 | 0 |

Figures: `figures/learning_curves.png`, `figures/confusion_matrices.png`, `figures/feature_importance.png`, `figures/forecast_14d.png`
