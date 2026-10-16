# packages/ml-pipeline/preprocess/split.py
"""Stage 8: chronological train / validation / test split.

Split on the row's date, never at random: neighbouring days of one district
are nearly identical, so a random split would put near-copies of test rows in
training.

A row is labelled by the class `horizon` days later. A train row from late
December 2022 would therefore carry a January 2023 (validation) label, so
rows whose TARGET date crosses their split's end are purged.
"""
from __future__ import annotations

from datetime import date

import pandas as pd

from preprocess.config import TARGET_COLUMN
from preprocess.target import CLASS_NAMES


def split_by_date(
    df: pd.DataFrame, *, train_end: date, val_end: date, horizon_days: int
) -> dict[str, pd.DataFrame]:
    labelled = df[df[TARGET_COLUMN].notna()]
    obs = labelled["observation_date"]
    target_date = obs + pd.Timedelta(days=horizon_days)
    t_end, v_end = pd.Timestamp(train_end), pd.Timestamp(val_end)

    train = labelled[(obs <= t_end) & (target_date <= t_end)]
    val = labelled[(obs > t_end) & (obs <= v_end) & (target_date <= v_end)]
    test = labelled[obs > v_end]
    return {
        "training": train.reset_index(drop=True),
        "validation": val.reset_index(drop=True),
        "test": test.reset_index(drop=True),
    }


def describe(splits: dict[str, pd.DataFrame]) -> dict[str, dict]:
    stats: dict[str, dict] = {}
    for name, frame in splits.items():
        counts = frame[TARGET_COLUMN].value_counts().reindex(range(len(CLASS_NAMES)), fill_value=0)
        stats[name] = {
            "rows": int(len(frame)),
            "regions": int(frame["region_id"].nunique()),
            "start": frame["observation_date"].min().date().isoformat() if len(frame) else None,
            "end": frame["observation_date"].max().date().isoformat() if len(frame) else None,
            "class_counts": {CLASS_NAMES[i]: int(c) for i, c in counts.items()},
        }
    return stats


def persistence_accuracy(frame: pd.DataFrame) -> float | None:
    """Accuracy of 'the class in 14 days equals today's class'.

    The baseline a forecast model has to beat. Drought classes change slowly,
    so this is usually high, and a model that does not clear it adds nothing.
    """
    known = frame[frame["drought_class"].notna()]
    if known.empty:
        return None
    return float((known["drought_class"] == known[TARGET_COLUMN]).mean())
