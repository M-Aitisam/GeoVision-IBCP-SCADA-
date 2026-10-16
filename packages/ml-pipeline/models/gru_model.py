# packages/ml-pipeline/models/gru_model.py
"""Alternative deep-learning model: the LSTM architecture with GRU cells.

A GRU has two gates instead of three, so it has about 25% fewer parameters
and trains faster. On 30-step windows it usually matches an LSTM. Training
both shows whether the extra LSTM gate earns its cost on this data.
Same overridable knobs as the LSTM (models/recurrent.py).
"""
from __future__ import annotations

import keras

from models.recurrent import N_CLASSES, build_recurrent


def build_gru(timesteps: int, n_features: int, n_classes: int = N_CLASSES, **kwargs) -> keras.Model:
    return build_recurrent("gru", timesteps, n_features, n_classes, **kwargs)
