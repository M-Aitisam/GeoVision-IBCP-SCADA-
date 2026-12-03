# packages/ml-pipeline/serving/fit_state_cli.py
"""Attach a fit state (preprocess/fit_state.py) to an exported model artifact.

    python -m serving.fit_state_cli --input path/to/gee_satellite_observations.csv.gz
    python -m serving.fit_state_cli --input ... --artifact path/to/artifact.json --check-only

Fits every training-period statistic from the observation history with the
settings the model was trained with (horizon from the artifact; the other
settings from PipelineConfig, or --train-end etc. when they differ), and
stores it in the artifact as `fit_state`. The trees, features and
model_version are not touched: the model is the same model, it just no
longer needs the history to be served.

Run once per exported model, by whoever holds the 2016-2023 history. The
retraining pipeline (training/retrain.py) does this automatically.
"""
from __future__ import annotations

import argparse
import json
from dataclasses import replace
from datetime import date
from pathlib import Path

from preprocess import fit_state
from preprocess.config import DEFAULT_INPUT, PipelineConfig
from preprocess.load import load_observations
from serving.export_model import ARTIFACT


def attach(artifact_path: Path, state: dict) -> dict:
    artifact = json.loads(artifact_path.read_text())
    artifact["fit_state"] = state
    artifact_path.write_text(json.dumps(artifact, separators=(",", ":")))
    return artifact


def config_for_artifact(artifact: dict, base: PipelineConfig | None = None) -> PipelineConfig:
    """The pipeline settings this artifact was trained with."""
    if isinstance(artifact.get("fit_state"), dict):
        return fit_state.config_from_state(artifact["fit_state"], base)
    return replace(base or PipelineConfig(), horizon_days=int(artifact.get("horizon_days", 14)))


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT, help="observation history (CSV export)")
    parser.add_argument("--artifact", type=Path, default=ARTIFACT)
    parser.add_argument("--train-end", type=date.fromisoformat, default=None)
    parser.add_argument("--lst-drift-window", type=int, default=None)
    parser.add_argument("--check-only", action="store_true", help="fit and report, do not write")
    args = parser.parse_args(argv)

    artifact = json.loads(args.artifact.read_text())
    config = replace(PipelineConfig(), horizon_days=int(artifact.get("horizon_days", 14)))
    if args.train_end:
        config = replace(config, train_end=args.train_end)
    if args.lst_drift_window is not None:
        config = replace(config, lst_drift_window_days=args.lst_drift_window)

    observations, _ = load_observations(args.input, log=lambda _m: None)
    state = fit_state.fit(observations, config)
    print(f"model {artifact.get('model_version')}: fit state {state['checksum']} "
          f"({len(state['spi'])} SPI groups, {len(state['lst_climatology'])} LST climatology cells, "
          f"history {state['history']['first_observation']}..{state['history']['last_observation']})")
    if args.check_only:
        print("check only: artifact not written")
        return
    attach(args.artifact, state)
    print(f"wrote fit_state into {args.artifact} ({args.artifact.stat().st_size / 1e6:.2f} MB)")


if __name__ == "__main__":
    main()
