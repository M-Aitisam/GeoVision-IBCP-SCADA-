# packages/ml-pipeline/training/train_gru.py
"""Train the alternative deep-learning model (stacked GRU).

    python -m training.train_gru
    python -m training.train_gru --train-stride 2      # half the windows, ~2x faster
"""
from __future__ import annotations

from models.gru_model import build_gru
from training.rnn import train_recurrent


def main(argv=None) -> None:
    train_recurrent("gru", "GRU", build_gru, argv)


if __name__ == "__main__":
    main()
