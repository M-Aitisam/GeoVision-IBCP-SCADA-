# Overfitting diagnosis

Plain-argmax metrics (no post-hoc calibration), so the gaps reflect the model itself. **Gap = train − test**; above 0.10 counts as overfitting. Train − validation is the cleaner overfitting measure, because validation − test also contains year-to-year drift (2024-26 behaves differently from 2016-23).

## Train vs validation vs test

| Model | Params | Train F1 macro | Val F1 macro | Test F1 macro | Train F1 w | Val F1 w | Test F1 w | Train−Val (macro) | Train−Test (macro) | Train−Test (weighted) | Val−Test (drift) | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| XGBoost | baseline (baseline) | 0.751 | 0.434 | 0.406 | 0.835 | 0.666 | 0.666 | +0.317 | +0.345 | +0.169 | +0.028 | **overfitting** |
| LSTM | baseline (baseline) | 0.492 | 0.367 | 0.398 | 0.683 | 0.592 | 0.631 | +0.125 | +0.094 | +0.052 | -0.031 | **overfitting** |

Log-loss (lower is better; class-unweighted):

| Model | Params | Train | Val | Test |
|---|---|---|---|---|
| XGBoost | baseline (baseline) | 0.411 | 0.684 | 0.711 |
| LSTM | baseline (baseline) | 0.784 | 0.969 | 0.899 |

## Learning curves

![learning curves](figures/learning_curves.png)

- **XGBoost (baseline)**: 427 rounds, best validation loss 0.6838 at 397; training loss then 0.4106, validation loss rose to 0.6848 afterwards (training kept falling to 0.3970). The kept model is the best-validation point.
- **LSTM (baseline)**: 7 epochs, best validation loss 1.2425 at 2; training loss then 0.5219, validation loss rose to 2.8754 afterwards (training kept falling to 0.2997). The kept model is the best-validation point.
## Data leakage

Automated audit (`python -m training.leakage_audit`):

| Check | Result | Detail |
|---|---|---|
| No feature uses data from after its own date | PASS | {"rows_checked": 17964, "cutoff": "2024-06-30", "features_changed": {}, "clip_bounds_unchanged": true, "target_rows_changed_before_cutoff": 14} |
| Target equals drought_class 14 days later (same district) | PASS | {"rows_checked": 439891, "mismatches": 0} |
| Chronological split; no target date crosses its split end | PASS | {"train_rows_crossing": 0, "val_rows_crossing": 0, "ordered": true} |
| Sequence standardisation fitted on training rows only | PASS | {} |
| Code: trailing windows only, no backward fill, negative shift only for the target | PASS | {"centered_rolling": [], "bfill": [], "negative_shifts": ["target.py: shift(-horizon_days)"]} |

Design review:

| Item | Status |
|---|---|
| Rolling means are trailing | pandas `rolling(w)` with the default `center=False`; no `center=True` anywhere (audited in code). |
| Lag features look backwards | `shift(+k)` per district on a gap-free daily grid, so lag k = k days earlier. |
| SPI-3 uses only past rainfall | 90-day trailing rainfall sum; gamma parameters fitted per district-month on training years only, then frozen. |
| MODIS composites are dated when knowable | 16-day / 8-day composites moved to the last day of their window (as-of dating). |
| Target is t+14, features at t | `target = drought_class.shift(-14)` per district; verified row by row on the saved splits. |
| Splits are chronological and purged | Train 2016-2022, val 2023, test 2024+; rows whose 14-day-ahead label crosses a split end are dropped. |
| Fitted statistics use training only | Clip bounds, SPI gamma, LST climatology, VCI bounds, sequence scaler: fitted on rows up to 2022-12-31. |
| Climatology features (fixed in this round) | `score_clim_*` and `rain_clim_next` for training rows previously averaged in the row's own year, which includes the row's actual future score (its target, ~1% weight). Now leave-one-year-out (`loyo_climatology=True`). Validation/test were never affected. |
| Known caveat, not leakage | SPI and the LST climatology for training rows are fitted on all training years, including the row's own year. This is the standard climatology definition and part of the label itself, so it is kept. |
| Operational caveat | Features assume each product is available on its as-of date. In real time CHIRPS final has a few weeks' latency, so a live system would use CHIRPS-preliminary or shift rainfall features. |
