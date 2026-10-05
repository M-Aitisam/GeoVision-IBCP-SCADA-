# packages/ml-pipeline/training/train_extended.py
"""Train all seven extended models in priority order, then build the comparison.

    python -m training.train_extended                       # all, 3 seeds each
    python -m training.train_extended --only catboost tcn   # a subset
    python -m training.train_extended --skip-existing       # skip models that already have metrics
    python -m training.train_extended --seeds 42            # one seed (fast)

Order: Tier 1 (CatBoost, LightGBM, Random Forest, ExtraTrees), Tier 2
(TabNet), Tier 3 (1D CNN, TCN). Each model runs in its own process and logs
to results/after_fix_extended/logs/<model>.log. A failure is recorded and
the run moves on to the next model.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time

from training.extended_common import EXT_DIR

ORDER = ["catboost", "lightgbm", "random_forest", "extratrees", "tabnet", "cnn1d", "tcn"]


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", nargs="+", choices=ORDER, default=ORDER)
    parser.add_argument("--seeds", type=int, nargs="+", default=None)
    parser.add_argument("--skip-existing", action="store_true")
    parser.add_argument("--no-compare", action="store_true")
    args = parser.parse_args(argv)
    logs = EXT_DIR / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    status_path = EXT_DIR / "train_extended_status.json"
    status = json.loads(status_path.read_text()) if status_path.exists() else {}

    for model in [m for m in ORDER if m in args.only]:
        if args.skip_existing and (EXT_DIR / f"{model}_metrics.json").exists():
            print(f"skip {model} (metrics exist)")
            continue
        cmd = [sys.executable, "-m", f"training.train_{model}"]
        if args.seeds:
            cmd += ["--seeds", *map(str, args.seeds)]
        started = time.perf_counter()
        print(f"[{time.strftime('%H:%M:%S')}] {model} ...", flush=True)
        with open(logs / f"{model}.log", "w", encoding="utf-8") as log:
            code = subprocess.call(cmd, stdout=log, stderr=subprocess.STDOUT)
        status[model] = {"exit_code": code, "seconds": round(time.perf_counter() - started, 1),
                         "finished": time.strftime("%Y-%m-%d %H:%M:%S")}
        status_path.write_text(json.dumps(status, indent=2))
        print(f"    {'done' if code == 0 else 'FAILED (see log)'} in {status[model]['seconds'] / 60:.1f} min",
              flush=True)

    if not args.no_compare:
        subprocess.call([sys.executable, "-m", "training.compare_extended"])


if __name__ == "__main__":
    main()
