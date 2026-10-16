# packages/ml-pipeline/training/render_75_10_15.py
"""Turn results/split_75_10_15/ into one self-contained HTML report.

    python -m training.render_75_10_15

Reads metrics.json and forecast_14d.csv (written by training.train_75_10_15),
embeds them into training/report_75_10_15.html and writes
results/split_75_10_15/report.html. The page needs no server: open it in a
browser, or put it on a slide.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import pandas as pd

from preprocess.config import PACKAGE_DIR
from training.train_75_10_15 import OUT_DIR

TEMPLATE = PACKAGE_DIR / "training" / "report_75_10_15.html"
# Curves are thinned to at most this many points per line; the page plots
# trends, and thousands of rounds would only make the file heavy.
MAX_CURVE_POINTS = 300
HEAD = ('<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n</head>\n<body>\n')
TAIL = "\n</body>\n</html>\n"


def thin(values: list[float]) -> list[list[float]]:
    step = max(1, len(values) // MAX_CURVE_POINTS)
    points = [[i, round(v, 5)] for i, v in enumerate(values) if i % step == 0]
    if points[-1][0] != len(values) - 1:
        points.append([len(values) - 1, round(values[-1], 5)])
    return points


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fragment", type=Path, default=None,
                        help="Also write the page body alone (no <html>/<head>), for hosts that add their own")
    args = parser.parse_args(argv)
    metrics = json.loads((OUT_DIR / "metrics.json").read_text())
    for m in metrics["models"].values():
        lc = m["learning_curve"]
        lc["training"], lc["validation"] = thin(lc["training"]), thin(lc["validation"])
        lc.pop("validation_f1_macro", None)
        m.pop("feature_importance", None)  # the top 15 is kept
    metrics["features"].pop("names", None)
    fc = pd.read_csv(OUT_DIR / "forecast_14d.csv")
    keep = ["region_id", "district", "province", "data_as_of", "forecast_date", "day_ahead", "current_class",
            "xgboost_class", "xgboost_confidence", "catboost_class", "catboost_confidence"]
    metrics["forecast_rows"] = fc[keep].to_dict("records")
    data = json.dumps(metrics, separators=(",", ":"), default=str).replace("</", "<\\/")
    body = TEMPLATE.read_text(encoding="utf-8").replace("/*__REPORT_DATA__*/null", data)
    if args.fragment:
        args.fragment.write_text(body, encoding="utf-8")
    out = OUT_DIR / "report.html"
    out.write_text(HEAD + body + TAIL, encoding="utf-8")
    print(f"wrote {out} ({out.stat().st_size / 1e3:.0f} kB)")


if __name__ == "__main__":
    main()
