# packages/ml-pipeline/models/tcn_model.py
"""Temporal Convolutional Network (Bai et al. 2018) via keras-tcn.

    Input (30, n_features)
    TCN(nb_filters=64, kernel_size=3, nb_stacks=2, dilations=[1, 2, 4, 8],
        padding="causal", use_skip_connections=True, dropout_rate=0.2,
        return_sequences=False)
    Dense(5, softmax)

Dilated causal convolutions: each output step sees only past days, and the
receptive field doubles per layer. Two stacks of dilations 1-8 with kernel
3 (two convolutions per residual block) cover 1 + 2·(3−1)·2·(1+2+4+8) =
121 steps, more than the whole 30-day window. Unlike an
LSTM, there is no recurrent state to carry, so gradients are stable and
training parallelises over time.
"""
from __future__ import annotations

import keras
from keras import layers
from tcn import TCN

N_CLASSES = 5


def build_tcn(timesteps: int, n_features: int, n_classes: int = N_CLASSES, *,
              learning_rate: float = 1e-3, dropout: float = 0.2,
              loss="sparse_categorical_crossentropy", **_ignored) -> keras.Model:
    model = keras.Sequential([
        keras.Input(shape=(timesteps, n_features)),
        TCN(nb_filters=64, kernel_size=3, nb_stacks=2, dilations=[1, 2, 4, 8], padding="causal",
            use_skip_connections=True, dropout_rate=dropout, return_sequences=False),
        layers.Dense(n_classes, activation="softmax"),
    ], name="drought_tcn")
    model.compile(optimizer=keras.optimizers.Adam(learning_rate=learning_rate), loss=loss,
                  metrics=["accuracy"])
    return model
