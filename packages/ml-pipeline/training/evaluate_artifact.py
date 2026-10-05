"""Score an exported (deployed) model on the CURRENT processed splits.

    ML_RESULTS_SUBDIR=db_2024_2026 python -m training.evaluate_artifact

Answers "is a newly trained model better than the one already serving?" on
identical rows. The deployed artifact is evaluated through the backend's own
runtime (the code the API serves with), with both its raw argmax and its
served decision rule, using training.evaluate.classification_metrics — the
same metric code the training scripts use, so the numbers are comparable.
Writes <results>/deployed_on_current_split.json.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from preprocess.config import PACKAGE_DIR, TARGET_COLUMN
from training import evaluate
from training.data import RESULTS_ROOT, load_metadata, load_splits

ARTIFACT = PACKAGE_DIR.parents[1] / "packages" / "backend" / "app" / "services" / "ml" / "artifacts" / "drought_catboost_v2.json"
RUNTIME = ARTIFACT.parents[1] / "catboost_runtime.py"


def _runtime_class():
    spec = importlib.util.spec_from_file_location("catboost_runtime", RUNTIME)
    module = importlib.util.module_from_spec(spec)
    sys.modules["catboost_runtime"] = module
    spec.loader.exec_module(module)
    return module.CatBoostRuntime


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--artifact", type=Path, default=ARTIFACT)
    args = parser.parse_args(argv)

    runtime = _runtime_class().from_file(args.artifact)
    splits = load_splits()
    out = {
        "model_version": runtime.model_version,
        "evaluated_at": datetime.now(timezone.utc).isoformat(),
        "split_config": load_metadata()["config"],
        "splits": {},
    }
    for split, frame in splits.items():
        y = frame[TARGET_COLUMN].to_numpy().astype(int)
        rows = [[None if np.isnan(v) else float(v) for v in r] for r in frame[runtime.features].to_numpy("float64")]
        raw = np.array([runtime.predict_proba_raw(r) for r in rows])
        served = np.array([runtime.predict_proba(r) for r in rows])
        out["splits"][split] = {
            "argmax": evaluate.classification_metrics(y, raw),
            "served": evaluate.classification_metrics(y, served),
        }
        m = out["splits"][split]["served"]
        print(f"{split:<11} served acc {m['accuracy']:.4f}  F1 macro {m['f1_macro']:.4f}  F1 weighted {m['f1_weighted']:.4f}")

    path = RESULTS_ROOT / "deployed_on_current_split.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(out, indent=1, default=float))
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
