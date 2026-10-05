# packages/ml-pipeline/models/lightgbm_model.py
"""LightGBM gradient boosting, plus its random-forest mode.

Three configurations live here:

* ``build_lightgbm``: boosted trees, leaf-wise growth capped by num_leaves=31
  and max_depth=5, with L1/L2 and early stopping.
* ``build_random_forest``: LightGBM ``boosting_type="rf"``, a bagged forest of
  independent trees. Each tree sees a bootstrap-sized row sample (63.2%) and
  sqrt(n_features) columns, and the predictions are averaged. This is the
  Random Forest algorithm. It runs in LightGBM because this machine's
  application-control policy blocks scikit-learn's compiled ensemble
  modules (sklearn.ensemble fails to import).
* ``build_extratrees``: the same forest with ``extra_trees=True``. Split
  thresholds are drawn at random instead of optimised, which is the
  Extremely Randomised Trees algorithm (Geurts et al. 2006).

Bagging averages many de-correlated trees, so adding trees does not
overfit. max_depth=10 and min_child_samples=10 keep each tree from
memorising single districts.
"""
from __future__ import annotations

import math

from lightgbm import LGBMClassifier

BOOST_PARAMS = dict(
    n_estimators=1000,
    learning_rate=0.03,
    num_leaves=31,
    max_depth=5,
    min_child_samples=20,
    reg_alpha=0.1,
    reg_lambda=0.1,
    subsample=0.8,
    subsample_freq=1,
    colsample_bytree=0.8,
)
EARLY_STOPPING_ROUNDS = 50


def _forest_params(n_features: int) -> dict:
    return dict(
        boosting_type="rf",
        n_estimators=500,
        max_depth=10,
        num_leaves=2 ** 10,          # let depth, not leaf count, bound each tree
        min_child_samples=10,        # = min_samples_leaf
        subsample=0.632,             # bootstrap-sized row sample per tree
        subsample_freq=1,
        colsample_bytree=max(1, round(math.sqrt(n_features))) / n_features,  # max_features="sqrt"
        reg_lambda=0.0,
    )


def build_lightgbm(seed: int, **overrides) -> LGBMClassifier:
    return LGBMClassifier(**{**BOOST_PARAMS, **overrides}, random_state=seed, n_jobs=-1, verbose=-1)


def build_random_forest(seed: int, n_features: int, **overrides) -> LGBMClassifier:
    return LGBMClassifier(**{**_forest_params(n_features), **overrides}, random_state=seed,
                          n_jobs=-1, verbose=-1)


def build_extratrees(seed: int, n_features: int, **overrides) -> LGBMClassifier:
    return LGBMClassifier(**{**_forest_params(n_features), "extra_trees": True, **overrides},
                          random_state=seed, n_jobs=-1, verbose=-1)
