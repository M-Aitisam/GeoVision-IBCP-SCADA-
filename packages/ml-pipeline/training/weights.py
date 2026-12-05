# packages/ml-pipeline/training/weights.py
"""Per-row training weights: class balance x recency.

Both factors are multiplied, then rescaled to mean 1 so the effective
learning rate stays the same whichever factors are on.
"""
from __future__ import annotations

from collections.abc import Mapping

import numpy as np
import pandas as pd
from sklearn.utils.class_weight import compute_class_weight


def class_weight_map(y: np.ndarray, mode: str | Mapping[int, float]) -> dict[int, float]:
    """Weight per class present in y. `mode` is "balanced", "none", or a
    manual {class index: weight} mapping (classes it leaves out get 1)."""
    classes = np.unique(y)
    if isinstance(mode, Mapping):
        if any(float(w) <= 0 for w in mode.values()):
            raise ValueError(f"class weights must be positive, got {dict(mode)!r}")
        return {int(c): float(mode.get(int(c), 1.0)) for c in classes}
    if mode == "none":
        return {int(c): 1.0 for c in classes}
    if mode != "balanced":
        raise ValueError(f"unknown class weight mode {mode!r}")
    weights = compute_class_weight("balanced", classes=classes, y=y)
    return {int(c): float(w) for c, w in zip(classes, weights)}


def time_decay(dates: pd.Series | np.ndarray, reference: pd.Timestamp, tau_years: float | None) -> np.ndarray:
    """exp(-(years before reference) / tau). A row on `reference` gets 1.

    With tau = 2, a row from 2 years earlier counts 0.37 and one from 6 years
    earlier 0.05, so the model leans towards recent behaviour (concept drift).
    """
    dates = pd.to_datetime(pd.Series(dates))
    if tau_years is None or tau_years <= 0:
        return np.ones(len(dates))
    years_back = (reference - dates).dt.days.to_numpy() / 365.25
    return np.exp(-np.clip(years_back, 0, None) / tau_years)


def sample_weights(
    y: np.ndarray,
    dates,
    *,
    class_weight: str | Mapping[int, float],
    tau_years: float | None,
    reference: pd.Timestamp,
) -> tuple[np.ndarray, dict[int, float]]:
    cw = class_weight_map(y, class_weight)
    w = np.vectorize(cw.get)(y).astype("float64") * time_decay(dates, reference, tau_years)
    return (w / w.mean()).astype("float32"), cw
