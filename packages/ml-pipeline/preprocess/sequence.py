# packages/ml-pipeline/preprocess/sequence.py
"""Stage 9: sliding 30-day windows for the recurrent models (LSTM / GRU).

A full window tensor is large: 446k labelled rows x 30 days x 30 features is
about 1.6 GB of float32. Storing every window on disk would mostly repeat
the same days, so this stage stores a compact form instead:

* ``X_flat``: one row per region-day (float32, standardised, NaN -> 0). Each
  region is a contiguous block, with ``window - 1`` zero rows in front of it
  so its earliest days still get a full-length (zero-padded) window.
* ``end_<split>``: for every labelled row of a split, its position in X_flat.
  The window for that row is ``X_flat[end - window + 1 : end + 1]``.
* ``y_<split>``: the target class for those rows.

``gather_windows`` turns end positions into a (n, window, features) batch,
so training can build windows one batch at a time.

The windows end on the row's own date and only look backwards. A validation
row from early January can see late-December *features*. That is not a
leak: those values were known on that day, and the split purge in split.py
already keeps a label from crossing a split boundary. The standardisation
statistics come from training rows only.

Row order in every split matches the Parquet files exactly, so XGBoost and
the recurrent models are scored on the same rows.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess.config import TARGET_COLUMN

DEFAULT_WINDOW = 30
# A recurrent model needs a value on every step. Columns that are mostly
# empty after forward-fill (Sentinel-1/2 at >90% null) would be close to
# constant zero after imputation, so they are left out of the sequences.
MAX_NULL_FRACTION = 0.5
# `year` only increases. A test year never appears in training, so a model
# can only extrapolate on it. Month, season and day_of_year carry the
# seasonality without that problem.
EXCLUDED_FEATURES = ("year",)
SPLITS = ("training", "validation", "test")


@dataclass
class SequenceData:
    X_flat: np.ndarray                 # (rows, features) float32
    ends: dict[str, np.ndarray]        # split -> (n,) int64 positions in X_flat
    targets: dict[str, np.ndarray]     # split -> (n,) int64 class labels
    features: list[str]
    mean: np.ndarray
    std: np.ndarray
    window: int

    def save(self, path: Path) -> None:
        arrays = {
            "X_flat": self.X_flat,
            "features": np.array(self.features),
            "mean": self.mean,
            "std": self.std,
            "window": np.array(self.window),
        }
        for split in self.ends:
            arrays[f"end_{split}"] = self.ends[split]
            arrays[f"y_{split}"] = self.targets[split]
        np.savez_compressed(path, **arrays)

    @classmethod
    def load(cls, path: Path) -> "SequenceData":
        with np.load(path, allow_pickle=False) as z:
            splits = [k[4:] for k in z.files if k.startswith("end_")]
            return cls(
                X_flat=z["X_flat"],
                ends={s: z[f"end_{s}"] for s in splits},
                targets={s: z[f"y_{s}"] for s in splits},
                features=[str(f) for f in z["features"]],
                mean=z["mean"],
                std=z["std"],
                window=int(z["window"]),
            )

    def windows(self, split: str) -> np.ndarray:
        """Every window of a split at once, (n, window, features)."""
        return gather_windows(self.X_flat, self.ends[split], self.window)


def select_sequence_features(training: pd.DataFrame, candidates: list[str]) -> list[str]:
    """Candidates minus excluded and mostly-empty columns (null share measured on training)."""
    return [
        c for c in candidates
        if c not in EXCLUDED_FEATURES and training[c].isna().mean() <= MAX_NULL_FRACTION
    ]


def gather_windows(X_flat: np.ndarray, ends: np.ndarray, window: int) -> np.ndarray:
    offsets = np.arange(-window + 1, 1)
    return X_flat[ends[:, None] + offsets]


def build_sequences(
    splits: dict[str, pd.DataFrame], features: list[str], window: int = DEFAULT_WINDOW
) -> SequenceData:
    """Stack the splits, put each region on a gap-free daily grid, and index the labelled rows."""
    parts = []
    for name in SPLITS:
        part = splits[name][["region_id", "observation_date", *features, TARGET_COLUMN]].copy()
        part["_split"] = name
        part["_row"] = np.arange(len(part))  # position in that split's Parquet file
        parts.append(part)
    stacked = pd.concat(parts, ignore_index=True)

    train = stacked["_split"] == "training"
    values = stacked[features].to_numpy(dtype="float64")
    mean = np.nanmean(values[train.to_numpy()], axis=0)
    std = np.nanstd(values[train.to_numpy()], axis=0)
    std[~np.isfinite(std) | (std < 1e-9)] = 1.0
    mean[~np.isfinite(mean)] = 0.0
    scaled = np.nan_to_num((values - mean) / std, nan=0.0).astype("float32")

    blocks: list[np.ndarray] = []
    positions = np.empty(len(stacked), dtype=np.int64)
    offset = 0
    pad = np.zeros((window - 1, len(features)), dtype="float32")
    for region, rows in stacked.groupby("region_id", sort=True).indices.items():
        dates = stacked["observation_date"].to_numpy()[rows]
        start, stop = dates.min(), dates.max()
        calendar = pd.date_range(start, stop, freq="D")
        # Days with no labelled row (e.g. a purged split edge) are zeros:
        # the scaled training mean, which is what "unknown" means after imputation.
        grid = np.zeros((len(calendar), len(features)), dtype="float32")
        day_index = ((dates - start) / np.timedelta64(1, "D")).astype(np.int64)
        grid[day_index] = scaled[rows]
        blocks.append(pad)
        blocks.append(grid)
        positions[rows] = offset + (window - 1) + day_index
        offset += (window - 1) + len(calendar)
    X_flat = np.concatenate(blocks, axis=0)

    ends, targets = {}, {}
    for name in SPLITS:
        mask = (stacked["_split"] == name).to_numpy()
        order = np.argsort(stacked["_row"].to_numpy()[mask])
        ends[name] = positions[mask][order]
        targets[name] = stacked[TARGET_COLUMN].to_numpy()[mask][order].astype(np.int64)
    return SequenceData(X_flat, ends, targets, list(features), mean, std, window)
