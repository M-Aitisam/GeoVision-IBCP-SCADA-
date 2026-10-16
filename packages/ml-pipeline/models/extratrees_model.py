# packages/ml-pipeline/models/extratrees_model.py
"""ExtraTrees (Extremely Randomised Trees): the Random Forest set-up with
random split thresholds, which de-correlates the trees further.

Implemented with LightGBM's random-forest mode plus ``extra_trees=True``
(see models/lightgbm_model.py for why scikit-learn's ExtraTreesClassifier
cannot be used on this machine).
"""
from models.lightgbm_model import build_extratrees

__all__ = ["build_extratrees"]
