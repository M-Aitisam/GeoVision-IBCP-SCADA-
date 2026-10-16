# packages/ml-pipeline/training/train_lstm.py
"""Train the primary deep-learning model (stacked LSTM).

    python -m training.train_lstm
    python -m training.train_lstm --train-stride 2     # half the windows, ~2x faster
"""
from __future__ import annotations

from models.lstm_model import build_lstm
from training.rnn import train_recurrent


def main(argv=None) -> None:
    train_recurrent("lstm", "LSTM", build_lstm, argv)


if __name__ == "__main__":
    main()
