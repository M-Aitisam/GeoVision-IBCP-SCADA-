# packages/ml-pipeline/models/cnn1d_model.py
"""1D convolutional network over the 30-day window.

    Input (30, n_features)
    Conv1D(64, 3, relu) -> MaxPool(2)
    Conv1D(32, 3, relu) -> GlobalAveragePooling
    Dropout(0.3) -> Dense(32, relu) -> Dense(5, softmax)

The convolutions learn short local patterns (a 3-day dip, a rainfall pulse),
and global pooling makes the model insensitive to exactly where in the
window they happen. It has far fewer parameters than the LSTM and no
recurrence, so it is fast and less prone to memorising sequences.
"""
from __future__ import annotations

import keras
from keras import layers

N_CLASSES = 5


def build_cnn1d(timesteps: int, n_features: int, n_classes: int = N_CLASSES, *,
                learning_rate: float = 1e-3, dropout: float = 0.3,
                loss="sparse_categorical_crossentropy", **_ignored) -> keras.Model:
    model = keras.Sequential([
        keras.Input(shape=(timesteps, n_features)),
        layers.Conv1D(64, 3, activation="relu"),
        layers.MaxPooling1D(2),
        layers.Conv1D(32, 3, activation="relu"),
        layers.GlobalAveragePooling1D(),
        layers.Dropout(dropout),
        layers.Dense(32, activation="relu"),
        layers.Dense(n_classes, activation="softmax"),
    ], name="drought_cnn1d")
    model.compile(optimizer=keras.optimizers.Adam(learning_rate=learning_rate), loss=loss,
                  metrics=["accuracy"])
    return model
