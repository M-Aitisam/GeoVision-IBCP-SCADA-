# packages/ml-pipeline/preprocess/run.py
"""Orchestrates the preprocessing stages and writes the Parquet splits.

    cd packages/ml-pipeline
    python -m preprocess.run                      # full export, all districts
    python -m preprocess.run --regions 5          # quick run on 5 districts
    python -m preprocess.run --input path/to/gee_satellite_observations.csv.gz

Outputs (in --output-dir, default Data/processed/):
    training_data.parquet, validation_data.parquet, test_data.parquet
    preprocess_metadata.json   feature list, fitted clip bounds, split stats
    sequences.npz              30-day windows for LSTM/GRU (see sequence.py)
"""
from __future__ import annotations

import argparse
import json
import time
from dataclasses import asdict, replace
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Callable

import pandas as pd

from preprocess import clean, features, horizon, pivot, sequence, split, target
from preprocess.config import (
    ID_COLUMNS,
    META_COLUMNS,
    TARGET_COLUMN,
    PipelineConfig,
)
from preprocess.load import load_observations

# Columns that identify or label a row and must never be fed to the model.
NON_FEATURE_COLUMNS = set(ID_COLUMNS) | set(META_COLUMNS) | {TARGET_COLUMN}


def feature_columns(frame: pd.DataFrame) -> list[str]:
    return [c for c in frame.columns if c not in NON_FEATURE_COLUMNS]


def rainfall_coverage_by_year(daily: pd.DataFrame) -> dict[int, float]:
    """Share of region-days per year that have a CHIRPS value."""
    years = daily.index.get_level_values("observation_date").year
    return daily["rainfall_mm"].notna().groupby(years).mean().round(3).to_dict()


def run_pipeline(
    observations: pd.DataFrame,
    config: PipelineConfig,
    log: Callable[[str], None] = print,
) -> tuple[dict[str, pd.DataFrame], dict]:
    """Stages 3-8 on an already-loaded long table. Pure: writes nothing."""
    step = _Stepper(log)

    step("3/8 pivot long -> wide (as-of dated, same-day mean)")
    meta = pivot.region_metadata(observations)
    wide = pivot.to_wide(observations)
    log(f"  {wide.shape[0]:,} region-days with at least one observation")

    step("4/8 clip outliers (bounds fitted on training period)")
    bounds = clean.fit_clip_bounds(wide, config.fit_end, config.clip_quantiles)
    for column, (low, high) in bounds.items():
        log(f"  {column:<16} [{low:10.4f}, {high:10.4f}]")
    wide = clean.apply_clip(wide, bounds)

    step("5/8 daily timeline + cadence-bounded forward-fill")
    daily = clean.reindex_daily(wide)
    before = clean.null_fractions(daily)
    daily = clean.forward_fill(daily)
    after = clean.null_fractions(daily)
    log(f"  {daily.shape[0]:,} rows = {daily.index.get_level_values(0).nunique()} regions x "
        f"{daily.index.get_level_values(1).nunique():,} days")
    for column in before:
        log(f"  {column:<16} null {before[column]:6.1%} -> {after[column]:6.1%}")
    rain_coverage = rainfall_coverage_by_year(daily)
    log("  rainfall_mm coverage by year: "
        + ", ".join(f"{y} {c:.0%}" for y, c in rain_coverage.items()))
    thin = [y for y, c in rain_coverage.items() if c < 0.9 and y <= config.fit_end.year]
    if thin:
        log(f"  WARNING: CHIRPS rainfall is incomplete for training years {thin}. SPI-3 "
            "needs 3+ complete years, so the drought label will be missing there. "
            "Finish the CHIRPS backfill (gee-backfill-automation.yml, datasets=chirps), "
            "re-export, and re-run.")

    step("6/8 features (lags, rolling, anomalies, SPI-3, temporal)")
    frame = features.build_features(
        daily, spi_window_days=config.spi_window_days, fit_end=config.fit_end,
        spi_fit_end=config.spi_fit_end, lst_drift_window_days=config.lst_drift_window_days,
    )
    if config.spi_fit_end and config.spi_fit_end > config.fit_end:
        log(f"  NOTE SPI fitted on rainfall up to {config.spi_fit_end} (beyond training end "
            f"{config.fit_end}): validation/test rainfall informs the SPI distribution")
    frame = frame.merge(meta, left_on="region_id", right_index=True, how="left")
    log(f"  spi_3month available on {frame['spi_3month'].notna().mean():.1%} of rows")

    step(f"7/8 drought label + {config.horizon_days}-day-ahead target")
    frame = target.add_target(
        frame, config.horizon_days, use_vci=config.use_vci_for_ndvi, fit_end=config.fit_end
    )
    if config.use_vci_for_ndvi:
        log(f"  NDVI component = VCI (per-district monthly bounds, training years); "
            f"VCI available on {frame['vci'].notna().mean():.1%} of rows")
    else:
        log("  NDVI component = backend fixed [-1, 1] scaling (--no-vci)")
    log(f"  drought_class available on {frame['drought_class'].notna().mean():.1%} of rows")
    frame = horizon.add_horizon_features(
        frame,
        horizon_days=config.horizon_days,
        spi_window_days=config.spi_window_days,
        fit_end=config.fit_end,
        leave_one_year_out=config.loyo_climatology,
    )
    log("  + horizon features (score/SPI momentum, seasonal score climatology, rain outlook)")

    step("8/8 chronological split")
    splits = split.split_by_date(
        frame,
        train_end=config.train_end,
        val_end=config.val_end,
        horizon_days=config.horizon_days,
    )
    stats = split.describe(splits)
    for name, s in stats.items():
        log(f"  {name:<10} {s['rows']:>9,} rows  {s['start']} .. {s['end']}  {s['class_counts']}")

    ordered = list(ID_COLUMNS) + list(META_COLUMNS) + feature_columns(frame) + [TARGET_COLUMN]
    splits = {name: df[ordered] for name, df in splits.items()}

    metadata = {
        "created_at": datetime.now(timezone.utc).isoformat(),
        "config": {k: str(v) if isinstance(v, (Path, date)) else v for k, v in asdict(config).items()},
        "target": TARGET_COLUMN,
        "target_description": (
            f"drought_class {config.horizon_days} days after observation_date; "
            "0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme"
        ),
        "ndvi_component": "vci" if config.use_vci_for_ndvi else "backend_fixed_scale",
        "class_names": list(target.CLASS_NAMES),
        "id_columns": list(ID_COLUMNS),
        "meta_columns": list(META_COLUMNS),
        "features": feature_columns(splits["training"]),
        "clip_bounds": bounds,
        "null_fraction_before_ffill": before,
        "null_fraction_after_ffill": after,
        "rainfall_coverage_by_year": rain_coverage,
        "splits": stats,
        "persistence_baseline_accuracy": {
            name: split.persistence_accuracy(df) for name, df in splits.items()
        },
    }
    return splits, metadata


def save(splits: dict[str, pd.DataFrame], metadata: dict, output_dir: Path) -> list[Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    written = []
    for name, frame in splits.items():
        path = output_dir / f"{name}_data.parquet"
        frame.to_parquet(path, index=False, compression="snappy")
        written.append(path)
    meta_path = output_dir / "preprocess_metadata.json"
    meta_path.write_text(json.dumps(metadata, indent=2, default=str))
    written.append(meta_path)
    return written


class _Stepper:
    def __init__(self, log: Callable[[str], None]):
        self.log = log
        self.started = time.perf_counter()

    def __call__(self, title: str) -> None:
        self.log(f"\n[{time.perf_counter() - self.started:7.1f}s] {title}")


def parse_args(argv=None) -> PipelineConfig:
    defaults = PipelineConfig()
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, default=defaults.input_path)
    parser.add_argument("--output-dir", type=Path, default=defaults.output_dir)
    parser.add_argument("--regions", type=int, default=None, help="Limit to the first N districts")
    parser.add_argument("--horizon-days", type=int, default=defaults.horizon_days)
    parser.add_argument("--train-end", type=date.fromisoformat, default=defaults.train_end)
    parser.add_argument("--val-end", type=date.fromisoformat, default=defaults.val_end)
    parser.add_argument("--vci", dest="use_vci", action=argparse.BooleanOptionalAction,
                        default=defaults.use_vci_for_ndvi,
                        help="NDVI component of the label: VCI (--vci) or backend scaling (--no-vci)")
    parser.add_argument("--spi-fit-end", type=date.fromisoformat, default=None,
                        help="Fit SPI on rainfall up to this date (default: --train-end). "
                             "Later than --train-end shares val/test RAINFALL with the fit; opt-in.")
    parser.add_argument("--loyo-climatology", action=argparse.BooleanOptionalAction,
                        default=defaults.loyo_climatology,
                        help="Leave-one-year-out climatology features for training rows")
    parser.add_argument("--lst-drift-window", type=int, default=defaults.lst_drift_window_days,
                        help="Days of country-wide LST drift removed from the label's LST "
                             "anomaly (0 = off, the pre-fix behaviour)")
    args = parser.parse_args(argv)
    if args.val_end <= args.train_end:
        parser.error("--val-end must be after --train-end")
    return replace(
        defaults,
        input_path=args.input,
        output_dir=args.output_dir,
        region_limit=args.regions,
        horizon_days=args.horizon_days,
        train_end=args.train_end,
        val_end=args.val_end,
        use_vci_for_ndvi=args.use_vci,
        loyo_climatology=args.loyo_climatology,
        spi_fit_end=args.spi_fit_end,
        lst_drift_window_days=args.lst_drift_window,
    )


def main(argv=None) -> None:
    config = parse_args(argv)
    started = time.perf_counter()
    print(f"[    0.0s] 1-2/8 load + filter {config.input_path}")
    observations, report = load_observations(config.input_path, region_limit=config.region_limit)
    print(report.render())

    splits, metadata = run_pipeline(observations, config)
    metadata["load_report"] = {
        "rows_read": report.rows_read,
        "dropped_unmapped": report.dropped_unmapped,
        "dropped_null_value": report.dropped_null_value,
        "dropped_unusable": report.dropped_unusable,
        "kept": report.kept,
        "kept_per_column": dict(report.kept_per_column),
    }

    print(f"\n9 sequences ({sequence.DEFAULT_WINDOW}-day windows for LSTM/GRU)")
    seq_features = sequence.select_sequence_features(splits["training"], metadata["features"])
    seqs = sequence.build_sequences(splits, seq_features)
    for name, ends in seqs.ends.items():
        print(f"  {name:<10} windows {(len(ends), seqs.window, len(seq_features))}")
    metadata["sequence"] = {
        "window": seqs.window,
        "features": seq_features,
        "excluded": sorted(set(metadata["features"]) - set(seq_features)),
    }

    written = save(splits, metadata, config.output_dir)
    seq_path = config.output_dir / "sequences.npz"
    seqs.save(seq_path)
    written.append(seq_path)

    print(f"\nPersistence baseline accuracy (target == today's class): "
          f"{metadata['persistence_baseline_accuracy']}")
    print(f"{len(metadata['features'])} feature columns + target '{TARGET_COLUMN}'")
    for path in written:
        print(f"  wrote {path} ({path.stat().st_size / 1e6:.1f} MB)")
    print(f"Done in {time.perf_counter() - started:.1f}s")


if __name__ == "__main__":
    main()
