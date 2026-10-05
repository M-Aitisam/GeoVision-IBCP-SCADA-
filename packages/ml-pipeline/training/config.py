# packages/ml-pipeline/training/config.py
"""Training switches, in one place so each can be rolled back.

Every script also exposes these as command-line flags. The defaults below
are what the reported results used. Each was chosen on validation (2023),
never on test.
"""
from __future__ import annotations

# "balanced" = inverse class frequency (n / (k * n_c)), applied as per-row
# sample weights. XGBoost's scale_pos_weight is binary-only, so per-row
# weights are its multi-class equivalent. "none" disables it.
CLASS_WEIGHT = "balanced"

# Recency weighting: weight = exp(-(years before train_end) / tau).
# None disables it. See training/weights.py.
TIME_DECAY_TAU_YEARS: float | None = None

# LSTM/GRU loss: "crossentropy" (sparse categorical) or "focal".
RNN_LOSS = "crossentropy"
FOCAL_GAMMA = 2.0

# Post-hoc probability calibration, both fitted on validation:
# temperature scaling (fixes over/under-confidence, never changes argmax)
# and per-class decision offsets (move thresholds for rare classes).
TEMPERATURE_SCALING = True
DECISION_BIAS = True
