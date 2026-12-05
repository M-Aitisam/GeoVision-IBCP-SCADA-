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

# Manual per-class weights, {class index: weight} (0 Normal, 1 Watch,
# 2 Moderate, 3 Severe, 4 Extreme). None = use CLASS_WEIGHT above. When set,
# the tabular trainers (training/extended_common.py) use these instead of
# "balanced"; override per run with --class-weights "0:20,1:1,2:1,3:5,4:1".
# Balanced gives Normal about x75 (0.49% of training rows), which overfits it
# (MODEL_INVESTIGATION_2026_12.md, section 1).
MANUAL_CLASS_WEIGHTS: dict[int, float] | None = None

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
