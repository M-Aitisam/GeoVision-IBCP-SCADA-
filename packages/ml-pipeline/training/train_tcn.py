# packages/ml-pipeline/training/train_tcn.py
"""Train the Temporal Convolutional Network on the 30-day windows.

    python -m training.train_tcn [--seeds 42 43 44]

Same training set-up as the 1D CNN (training/train_cnn1d.py).
"""
from __future__ import annotations

from models.tcn_model import build_tcn
from training.train_cnn1d import train_sequence_model


def main(argv=None) -> None:
    train_sequence_model("tcn", "TCN", build_tcn, argv)


if __name__ == "__main__":
    main()
