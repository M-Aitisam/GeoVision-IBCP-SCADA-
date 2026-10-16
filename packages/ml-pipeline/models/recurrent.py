# packages/ml-pipeline/models/recurrent.py
"""Shared builder for the stacked recurrent classifiers (LSTM and GRU).

    Input (batch, timesteps, n_features)
    RNN(units[0], return_sequences=True) -> Dropout
    RNN(units[1])                        -> [BatchNorm] -> Dropout
    Dense(dense_units, relu) -> Dense(n_classes, softmax)

Regularisation knobs, all searchable by training/tune.py:
dropout between layers, recurrent dropout inside the cells, L2 on every
kernel, optional batch normalisation after the last recurrent layer, and
model width.
"""
from __future__ import annotations

import keras
from keras import layers, regularizers

N_CLASSES = 5
CELLS = {"lstm": layers.LSTM, "gru": layers.GRU}


def build_recurrent(
    cell: str,
    timesteps: int,
    n_features: int,
    n_classes: int = N_CLASSES,
    *,
    units=(128, 64),
    dense_units: int = 32,
    dropout: float = 0.2,
    recurrent_dropout: float = 0.0,
    l2: float = 0.0,
    batch_norm: bool = False,
    learning_rate: float = 1e-3,
    loss="sparse_categorical_crossentropy",
) -> keras.Model:
    rnn = CELLS[cell]
    reg = regularizers.l2(l2) if l2 else None
    stack: list = [keras.Input(shape=(timesteps, n_features))]
    for i, n in enumerate(units):
        last = i == len(units) - 1
        stack.append(rnn(n, return_sequences=not last, recurrent_dropout=recurrent_dropout,
                         kernel_regularizer=reg, recurrent_regularizer=reg))
        if last and batch_norm:
            stack.append(layers.BatchNormalization())
        stack.append(layers.Dropout(dropout))
    stack += [
        layers.Dense(dense_units, activation="relu", kernel_regularizer=reg),
        layers.Dense(n_classes, activation="softmax"),
    ]
    model = keras.Sequential(stack, name=f"drought_{cell}")
    model.compile(
        optimizer=keras.optimizers.Adam(learning_rate=learning_rate),
        loss=loss,
        metrics=["accuracy"],
    )
    return model
