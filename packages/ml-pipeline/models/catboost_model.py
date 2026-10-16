# packages/ml-pipeline/models/catboost_model.py
"""CatBoost: gradient boosting with ordered boosting and symmetric (oblivious) trees.

Ordered boosting computes each row's gradient from a model that has not
seen that row, which limits the target leakage that makes ordinary boosting
overfit. Symmetric trees are a strong built-in regulariser. Early stopping
uses validation macro F1 (TotalF1:average=Macro).

All inputs are numeric. region_id / province are deliberately not used, as
for every other model: a district-identity feature would let the model
memorise districts instead of learning drought dynamics.
"""
from __future__ import annotations

from catboost import CatBoostClassifier

PARAMS = dict(
    depth=6,
    learning_rate=0.03,
    l2_leaf_reg=3.0,
    iterations=1000,
    early_stopping_rounds=50,
    loss_function="MultiClass",
    eval_metric="TotalF1:average=Macro",
    custom_metric=["MultiClass"],  # recorded for the learning curve
    use_best_model=True,
    thread_count=-1,
)


def build_catboost(seed: int, **overrides) -> CatBoostClassifier:
    return CatBoostClassifier(**{**PARAMS, **overrides}, random_seed=seed, verbose=100)
