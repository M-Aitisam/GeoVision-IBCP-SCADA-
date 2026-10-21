# packages/ml-pipeline/models/lstm_model.py
"""Primary deep-learning model: stacked LSTM over a 30-day window.

Defaults are the original specification:

    Input (batch, 30, n_features)
    LSTM(128, return_sequences=True) -> Dropout(0.2)
    LSTM(64)                         -> Dropout(0.2)
    Dense(32, relu) -> Dense(5, softmax)

Loss sparse_categorical_crossentropy (or focal loss, see models/losses.py),
optimizer Adam(lr=0.001). Width, dropout, recurrent dropout, L2 and batch
normalisation can be overridden (see models/recurrent.py and
training/params.py).
"""
from __future__ import annotations

import keras

from models.recurrent import N_CLASSES, build_recurrent


def build_lstm(timesteps: int, n_features: int, n_classes: int = N_CLASSES, **kwargs) -> keras.Model:
    return build_recurrent("lstm", timesteps, n_features, n_classes, **kwargs)
