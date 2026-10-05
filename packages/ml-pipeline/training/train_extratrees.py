# packages/ml-pipeline/training/train_extratrees.py
"""Train ExtraTrees (500 extremely randomised trees; see models/extratrees_model.py).

    python -m training.train_extratrees [--seeds 42 43 44]
"""
from __future__ import annotations

from models.extratrees_model import build_extratrees
from training.train_lightgbm import train_lgbm_family


def main(argv=None) -> None:
    train_lgbm_family("extratrees", "ExtraTrees",
                      lambda seed, d: build_extratrees(seed, len(d.features)), False, argv)


if __name__ == "__main__":
    main()
