# packages/ml-pipeline/training/train_random_forest.py
"""Train the Random Forest (500 bagged trees; see models/random_forest_model.py).

    python -m training.train_random_forest [--seeds 42 43 44]

No early stopping: a bagged forest does not overfit as trees are added. The
learning curve (log-loss vs number of trees) shows this directly.
"""
from __future__ import annotations

from models.random_forest_model import build_random_forest
from training.train_lightgbm import train_lgbm_family


def main(argv=None) -> None:
    train_lgbm_family("random_forest", "Random Forest",
                      lambda seed, d: build_random_forest(seed, len(d.features)), False, argv)


if __name__ == "__main__":
    main()
