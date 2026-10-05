# packages/ml-pipeline/training/data.py
"""Paths and loaders shared by the training scripts."""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess.config import DEFAULT_OUTPUT_DIR, PACKAGE_DIR, TARGET_COLUMN
from preprocess.sequence import SequenceData

PROCESSED_DIR = DEFAULT_OUTPUT_DIR
# ML_RESULTS_SUBDIR=<name> sends a run's models and results to their own
# folders (models/trained/<name>/, results/<name>/...), so a run on a different
# dataset never overwrites the committed research results.
RESULTS_SUBDIR = os.getenv("ML_RESULTS_SUBDIR") or None
RESULTS_ROOT = PACKAGE_DIR / "results" / RESULTS_SUBDIR if RESULTS_SUBDIR else PACKAGE_DIR / "results"
TRAINED_DIR = PACKAGE_DIR / "models" / "trained" / (RESULTS_SUBDIR or "")
# results/after_fix/ holds the reports, figures and best_params_*.json.
# results/after_fix/runs/ holds each training run's metrics and saved probabilities.
REPORT_DIR = RESULTS_ROOT / "after_fix"
RESULTS_DIR = REPORT_DIR / "runs"
SPLITS = ("training", "validation", "test")


def _require(path: Path) -> Path:
    if not path.exists():
        raise FileNotFoundError(f"{path} not found. Run `python -m preprocess.run` first.")
    return path


def load_metadata() -> dict:
    return json.loads(_require(PROCESSED_DIR / "preprocess_metadata.json").read_text())


def load_splits() -> dict[str, pd.DataFrame]:
    return {s: pd.read_parquet(_require(PROCESSED_DIR / f"{s}_data.parquet")) for s in SPLITS}


def load_sequences() -> SequenceData:
    return SequenceData.load(_require(PROCESSED_DIR / "sequences.npz"))


def targets(frame: pd.DataFrame) -> np.ndarray:
    return frame[TARGET_COLUMN].to_numpy().astype(np.int64)


def ensure_output_dirs() -> None:
    TRAINED_DIR.mkdir(parents=True, exist_ok=True)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)


def file_size_mb(path: Path) -> float:
    return round(path.stat().st_size / 1e6, 3) if path.exists() else float("nan")
