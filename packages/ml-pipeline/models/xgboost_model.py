# packages/ml-pipeline/models/xgboost_model.py
"""XGBoost baseline: the proposal's original model.

It sees one row (one district-day) at a time. Its temporal context comes
only from the engineered lags and rolling means, which makes it the
reference for what the 30-day recurrent models add.

Hyperparameter sets (baseline / regularised default / tuned) live in
training/params.py.
"""
from __future__ import annotations

from xgboost import XGBClassifier

# `year` only increases, so in the test years it is outside anything seen in
# training. A tree can only treat it as "the latest year", which is not a
# drought signal.
EXCLUDED_FEATURES = ("year",)

FIXED = dict(
    tree_method="hist",
    objective="multi:softprob",
    eval_metric="mlogloss",
    n_jobs=-1,
)


def select_features(features: list[str]) -> list[str]:
    return [f for f in features if f not in EXCLUDED_FEATURES]


def build_xgboost(params: dict, random_state: int = 42) -> XGBClassifier:
    """XGBClassifier with the given hyperparameters. NaN is handled natively."""
    return XGBClassifier(**FIXED, **params, random_state=random_state)
