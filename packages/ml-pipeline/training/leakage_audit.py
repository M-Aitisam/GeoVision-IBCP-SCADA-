# packages/ml-pipeline/training/leakage_audit.py
"""Data-leakage audit on the real export.

    python -m training.leakage_audit [--regions 6]

Checks, each pass/fail:

1. **No look-ahead in any feature.** Every raw observation dated after a
   cut-off D is replaced with noise and the pipeline is re-run. Every
   feature on every row dated on or before D must come out identical. This
   catches centred rolling windows, backward fills, wrong-sign lags, SPI
   windows reaching forward, and any statistic fitted on test-period data.
   D is inside the test period, so it covers training, validation and the
   start of test.
2. **Fitted statistics use training years only.** The same run must leave the
   fitted clip bounds unchanged.
3. **Target = drought_class 14 days later** for the same district (on the
   saved Parquet splits).
4. **Splits are chronological and purged**: no row's target date crosses its
   split's end.
5. **Sequence scaler is fitted on training rows only.**
6. **Static code checks**: no `center=True` rolling, no negative shift outside
   the target construction, no `bfill`.

Writes results/after_fix/leakage_audit.json, which the diagnosis report reads.
"""
from __future__ import annotations

import argparse
import json
import re
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess.config import DEFAULT_INPUT, PACKAGE_DIR, TARGET_COLUMN, PipelineConfig
from preprocess.load import load_observations
from preprocess.run import NON_FEATURE_COLUMNS, run_pipeline
from preprocess.sequence import build_sequences, select_sequence_features
from training.data import load_metadata, load_splits

OUT_DIR = PACKAGE_DIR / "results" / "after_fix"
CUTOFF = pd.Timestamp("2024-06-30")


def _same(a: pd.Series, b: pd.Series) -> bool:
    a, b = a.to_numpy(dtype="float64"), b.to_numpy(dtype="float64")
    both_nan = np.isnan(a) & np.isnan(b)
    return bool(np.all(both_nan | np.isclose(a, b, rtol=1e-9, atol=1e-9)))


def check_lookahead(observations: pd.DataFrame, config: PipelineConfig) -> dict:
    rng = np.random.default_rng(0)
    perturbed = observations.copy()
    late = perturbed["observation_date"] > CUTOFF
    perturbed.loc[late, "value"] = perturbed.loc[late, "value"] * rng.uniform(0.2, 3.0, late.sum())
    quiet = lambda _m: None  # noqa: E731
    base, base_meta = run_pipeline(observations, config, log=quiet)
    pert, pert_meta = run_pipeline(perturbed, config, log=quiet)

    changed: dict[str, int] = {}
    rows_checked = 0
    target_changed_rows = 0
    for split in base:
        a, b = base[split], pert[split]
        keep_a = a["observation_date"] <= CUTOFF
        keep_b = b["observation_date"] <= CUTOFF
        a, b = a[keep_a].reset_index(drop=True), b[keep_b].reset_index(drop=True)
        if len(a) != len(b):
            changed["__row_count__"] = abs(len(a) - len(b))
            continue
        rows_checked += len(a)
        for col in a.columns:
            if col in NON_FEATURE_COLUMNS:
                continue
            if not _same(a[col], b[col]):
                changed[col] = int((~np.isclose(a[col].astype(float), b[col].astype(float),
                                                equal_nan=True)).sum())
        target_changed_rows += int((a[TARGET_COLUMN].astype(float).fillna(-1)
                                    != b[TARGET_COLUMN].astype(float).fillna(-1)).sum())
    return {
        "name": "No feature uses data from after its own date",
        "passed": not changed and base_meta["clip_bounds"] == pert_meta["clip_bounds"],
        "rows_checked": rows_checked,
        "cutoff": str(CUTOFF.date()),
        "features_changed": changed,
        "clip_bounds_unchanged": base_meta["clip_bounds"] == pert_meta["clip_bounds"],
        "target_rows_changed_before_cutoff": target_changed_rows,
        "note": "Targets of rows within 14 days before the cut-off are expected to change "
                "(the target is the future by design); features must not.",
    }


def check_target_alignment(splits: dict[str, pd.DataFrame], horizon: int) -> dict:
    bad, checked = 0, 0
    for frame in splits.values():
        f = frame[["region_id", "observation_date", "drought_class", TARGET_COLUMN]]
        ahead = f[["region_id", "observation_date", "drought_class"]].copy()
        ahead["observation_date"] = ahead["observation_date"] - pd.Timedelta(days=horizon)
        merged = f.merge(ahead, on=["region_id", "observation_date"], suffixes=("", "_future"))
        merged = merged.dropna(subset=["drought_class_future"])
        checked += len(merged)
        bad += int((merged[TARGET_COLUMN].astype(int) != merged["drought_class_future"].astype(int)).sum())
    return {"name": f"Target equals drought_class {horizon} days later (same district)",
            "passed": bad == 0 and checked > 0, "rows_checked": checked, "mismatches": bad}


def check_split_purge(splits: dict[str, pd.DataFrame], metadata: dict) -> dict:
    horizon = int(metadata["config"]["horizon_days"])
    t_end = pd.Timestamp(metadata["config"]["train_end"])
    v_end = pd.Timestamp(metadata["config"]["val_end"])
    train_cross = int((splits["training"]["observation_date"] + pd.Timedelta(days=horizon) > t_end).sum())
    val_cross = int((splits["validation"]["observation_date"] + pd.Timedelta(days=horizon) > v_end).sum())
    order_ok = (splits["training"]["observation_date"].max() < splits["validation"]["observation_date"].min()
                and splits["validation"]["observation_date"].max() < splits["test"]["observation_date"].min())
    return {"name": "Chronological split; no target date crosses its split end",
            "passed": train_cross == 0 and val_cross == 0 and order_ok,
            "train_rows_crossing": train_cross, "val_rows_crossing": val_cross, "ordered": bool(order_ok)}


def check_scaler(splits: dict[str, pd.DataFrame], metadata: dict) -> dict:
    features = metadata["sequence"]["features"]
    shifted = {k: v.copy() for k, v in splits.items()}
    for name in ("validation", "test"):
        shifted[name][features] = shifted[name][features] * 3.0 + 10.0
    a = build_sequences(splits, features)
    b = build_sequences(shifted, features)
    ok = np.allclose(a.mean, b.mean) and np.allclose(a.std, b.std)
    return {"name": "Sequence standardisation fitted on training rows only", "passed": bool(ok)}


def check_code() -> dict:
    src = {p.name: p.read_text(encoding="utf-8") for p in (PACKAGE_DIR / "preprocess").glob("*.py")}
    centered = [n for n, s in src.items() if re.search(r"center\s*=\s*True", s)]
    bfill = [n for n, s in src.items() if re.search(r"\.(bfill|backfill)\(|method=['\"](bfill|backfill)", s)]
    neg_shift = [f"{n}: {m.group(0)}" for n, s in src.items()
                 for m in re.finditer(r"shift\(\s*-[^)]*\)", s)]
    allowed = [x for x in neg_shift if x.startswith("target.py")]
    return {"name": "Code: trailing windows only, no backward fill, negative shift only for the target",
            "passed": not centered and not bfill and len(neg_shift) == len(allowed),
            "centered_rolling": centered, "bfill": bfill, "negative_shifts": neg_shift}


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description="Leakage audit")
    parser.add_argument("--regions", type=int, default=6)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    args = parser.parse_args(argv)
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    metadata = load_metadata()
    splits = load_splits()
    print(f"loading {args.regions} districts for the perturbation test ...")
    observations, _ = load_observations(args.input, region_limit=args.regions, log=lambda _m: None)
    config = replace(PipelineConfig(), use_vci_for_ndvi=metadata.get("ndvi_component") == "vci")

    checks = [
        check_lookahead(observations, config),
        check_target_alignment(splits, int(metadata["config"]["horizon_days"])),
        check_split_purge(splits, metadata),
        check_scaler(splits, metadata),
        check_code(),
    ]
    for c in checks:
        print(f"[{'PASS' if c['passed'] else 'FAIL'}] {c['name']}")
        if not c["passed"]:
            print("       ", {k: v for k, v in c.items() if k not in ("name", "passed")})
    result = {"all_passed": all(c["passed"] for c in checks), "checks": checks,
              "regions_in_perturbation_test": args.regions}
    (OUT_DIR / "leakage_audit.json").write_text(json.dumps(result, indent=2, default=str))
    print(f"wrote {OUT_DIR / 'leakage_audit.json'}")


if __name__ == "__main__":
    main()
