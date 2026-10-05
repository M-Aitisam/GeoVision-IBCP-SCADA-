# packages/ml-pipeline/models/losses.py
"""Sparse categorical focal loss (Lin et al. 2017) for the recurrent models.

    FL(p_t) = -(1 - p_t)^gamma * log(p_t)

The (1 - p_t)^gamma factor shrinks the loss on examples the model already
gets right, so training effort shifts to the hard, often rare-class rows.
Class balance (the alpha term) is not built in. It comes from the per-row
sample weights, as with cross-entropy, so the two losses differ only in
the focusing term.

Registered as serialisable, so a saved .keras model loads without
custom_objects once this module is imported.
"""
from __future__ import annotations

import keras
from keras import ops


@keras.saving.register_keras_serializable(package="drought")
class SparseFocalLoss(keras.losses.Loss):
    def __init__(self, gamma: float = 2.0, name: str = "sparse_focal_loss", **kwargs):
        super().__init__(name=name, **kwargs)
        self.gamma = gamma

    def call(self, y_true, y_pred):
        y_true = ops.cast(ops.reshape(y_true, (-1, 1)), "int32")
        p = ops.clip(y_pred, 1e-7, 1.0 - 1e-7)
        p_t = ops.take_along_axis(p, y_true, axis=-1)[:, 0]
        return -ops.power(1.0 - p_t, self.gamma) * ops.log(p_t)

    def get_config(self):
        return {**super().get_config(), "gamma": self.gamma}


def make_loss(name: str, gamma: float = 2.0):
    if name == "crossentropy":
        return "sparse_categorical_crossentropy"
    if name == "focal":
        return SparseFocalLoss(gamma=gamma)
    raise ValueError(f"unknown loss {name!r}")
