"""File layout and crash-safe writes.

Every file is written under a temporary name and renamed only when complete,
so a power cut never leaves a half-written file that looks finished. A run
that is interrupted simply redoes the piece it was on.
"""
from __future__ import annotations

import os
from pathlib import Path

import pandas as pd

from . import config


def grid_path(code: int) -> Path:
    return config.DATA_DIR / "grid" / f"cells_{code}.parquet"


def piece_path(dataset: str, code: int, label: str, partial: bool) -> Path:
    suffix = ".partial.parquet" if partial else ".parquet"
    return config.DATA_DIR / "raw" / dataset / str(code) / f"{label}{suffix}"


def write_atomic(df: pd.DataFrame, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    df.to_parquet(tmp, index=False, compression="zstd")
    os.replace(tmp, path)


def farmland_ids(code: int) -> list[str]:
    df = pd.read_parquet(grid_path(code))
    return df.loc[df["farmland"], "cell_id"].astype(str).tolist()
