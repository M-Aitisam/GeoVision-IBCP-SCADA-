# packages/ml-pipeline/models/random_forest_model.py
"""Random Forest: 500 bagged trees, max_depth 10, min 10 rows per leaf,
sqrt(n_features) columns per tree, balanced class weights.

Implemented with LightGBM's random-forest mode (see models/lightgbm_model.py
for why scikit-learn's RandomForestClassifier cannot be used on this machine).
"""
from models.lightgbm_model import build_random_forest

__all__ = ["build_random_forest"]
