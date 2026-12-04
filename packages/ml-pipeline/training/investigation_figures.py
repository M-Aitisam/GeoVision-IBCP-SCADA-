# packages/ml-pipeline/training/investigation_figures.py
"""Figures for the December 2026 drought-model investigation report.

    python -m training.investigation_figures --audit <audit.json> --experiments <dir> \
        --curves <E00 result.json with learning curves> --holdout <final_holdout.json> --out <dir>

Reads only the JSON the audit, experiment and holdout scripts wrote; it
computes nothing new. Colours follow the reference data-viz palette: classes
take categorical slots in a fixed order, magnitude uses one blue ramp,
differences a blue-red diverging ramp with a grey midpoint.
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap, TwoSlopeNorm  # noqa: E402

CLASSES = ("Normal", "Watch", "Moderate", "Severe")
SERIES = ("#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647")
CLASS_COLOR = dict(zip(CLASSES, SERIES[:4]))
TEXT, TEXT2, GRID = "#191919", "#666666", "#e6e6e6"
#: Display names for the --models keys (anything else is shown as given).
LABELS = {"new": "candidate", "a4bf76ca": "production a4bf76ca", "9c6edeab": "previous 9c6edeab",
          "no_change": "no change"}


def label(holdout: dict, name: str) -> str:
    if name == "new":
        return f"candidate {holdout['models']['new']['model_version'][-8:]}"
    return LABELS.get(name, name)
BLUES = LinearSegmentedColormap.from_list("blues", ["#f4f8fd", "#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"])
DIVERGE = LinearSegmentedColormap.from_list("div", ["#ec4647", "#efefef", "#257de0"])

plt.rcParams.update({
    "font.size": 8.5, "axes.edgecolor": TEXT2, "axes.labelcolor": TEXT, "xtick.color": TEXT2, "ytick.color": TEXT2,
    "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": GRID,
    "grid.linewidth": 0.6, "axes.axisbelow": True, "legend.frameon": False, "axes.titlesize": 9.5,
    "axes.titleweight": "bold", "lines.linewidth": 2.0, "savefig.dpi": 180, "savefig.bbox": "tight",
})


def _save(fig, out: Path, name: str) -> Path:
    path = out / f"{name}.png"
    fig.savefig(path)
    plt.close(fig)
    return path


def class_distribution(audit: dict, out: Path) -> Path:
    """Small multiples: each class's share of rows per 24-Sep year (dev years), holdout counts marked."""
    years = sorted(audit["class_mix_by_year_dev"], key=int)
    hold = audit["class_mix"]["holdout_counts_only"]
    n_hold = sum(hold.values())
    fig, axes = plt.subplots(1, 4, figsize=(10, 2.4), sharex=True)
    for ax, c in zip(axes, CLASSES):
        vals = [audit["class_mix_by_year_dev"][y][f"{c}_pct"] for y in years]
        x = np.arange(len(years) + 1)
        ax.bar(x[:-1], vals, color=CLASS_COLOR[c], width=0.7)
        ax.bar(x[-1], 100 * hold[c] / n_hold, color="none", edgecolor=CLASS_COLOR[c], hatch="////", width=0.7,
               linewidth=1)
        ax.set_title(c, loc="left")
        ax.set_xticks(x, [f"{str(y)[2:]}" for y in years] + ["test"], fontsize=7)
        ax.set_ylabel("% of rows" if c == "Normal" else "")
        ax.grid(axis="x", visible=False)
    fig.suptitle("Class share by year (24 Sep – 23 Sep). Hatched: the untouched test year (counts only).",
                 x=0.01, ha="left", fontsize=9, color=TEXT)
    fig.tight_layout()
    return _save(fig, out, "class_distribution")


def lst_drift(audit: dict, out: Path) -> Path:
    d = audit["drift_vs_2016_2022_normal_by_year"]
    years = sorted(d["lst_day_c"], key=int)
    fig, ax = plt.subplots(figsize=(5.2, 2.6))
    ax.axhline(0, color=TEXT2, linewidth=0.8)
    for col, label, color in (("lst_day_c", "Day LST (MOD11A2)", SERIES[1]), ("lst_night_c", "Night LST", SERIES[0])):
        v = [d[col][y] for y in years]
        ax.plot(range(len(years)), v, color=color, marker="o", markersize=4, label=label)
        ax.annotate(label, (len(years) - 1, v[-1]), xytext=(6, 0), textcoords="offset points", va="center",
                    color=TEXT, fontsize=8)
    ax.set_xticks(range(len(years)), [str(y) for y in years], fontsize=7)
    ax.set_ylabel("°C vs 2016–22 normal")
    ax.set_title("Raw land-surface temperature departs from its own normal", loc="left")
    ax.legend(loc="lower left", fontsize=7.5)
    ax.set_xlim(-0.3, len(years) + 1.6)
    return _save(fig, out, "lst_drift")


SPLIT_STYLE = {"training": "--", "early_stopping": "-.", "validation": "-"}
ALL_CLASSES = "#3d3d3d"


def _split_legend(fig, extra_splits: bool = False, classes=("Normal", "Severe")) -> None:
    """Line style = which rows, colour = which class (dark grey: all classes). Stated once, above the panels."""
    from matplotlib.lines import Line2D

    h = [Line2D([], [], color=ALL_CLASSES, linestyle="--", label="training rows"),
         *([Line2D([], [], color=ALL_CLASSES, linestyle="-.", label="early-stopping window")] if extra_splits else []),
         Line2D([], [], color=ALL_CLASSES, linestyle="-", label="validation year"),
         Line2D([], [], color=ALL_CLASSES, linewidth=3, label="all classes"),
         *[Line2D([], [], color=CLASS_COLOR[c], linewidth=3, label=c) for c in classes]]
    if extra_splits:
        h.append(Line2D([], [], color=TEXT2, linestyle=":", linewidth=0.9, label="trees kept by early stopping"))
    fig.tight_layout(rect=(0, 0, 1, 0.95))
    fig.legend(handles=h, loc="upper center", ncol=len(h), fontsize=7, bbox_to_anchor=(0.5, 1.0))


def _year(fold: str) -> str:
    """'val_2022-09-25' -> '2022-23' (the validation year starts in late September)."""
    y = int(fold[4:8])
    return f"{y}-{str(y + 1)[2:]}"


def learning_curves(result: dict, out: Path) -> Path:
    folds = [f for f in result["folds"] if f.get("learning_curve")]
    fig, axes = plt.subplots(len(folds), 3, figsize=(10, 2.3 * len(folds)), squeeze=False)
    for row, f in zip(axes, folds):
        lc = f["learning_curve"]
        it = lc["iterations"]
        for ax, key, title in ((row[0], "f1_macro", "Macro F1"), (row[1], "log_loss", "Log loss")):
            for split in ("training", "validation"):
                ax.plot(it, lc[split][key], color=ALL_CLASSES, linestyle=SPLIT_STYLE[split])
            ax.set_title(f"{_year(f['fold'])} · {title}" if key == "f1_macro" else title, loc="left")
            ax.set_xlabel("trees")
        ax = row[2]
        for c in ("Normal", "Severe"):
            for split in ("training", "validation"):
                ax.plot(it, lc[split]["per_class_f1"][c], color=CLASS_COLOR[c], linestyle=SPLIT_STYLE[split])
        ax.set_title("rare-class F1", loc="left")
        ax.set_xlabel("trees")
    _split_legend(fig)
    return _save(fig, out, "learning_curves")


def regression_curves(curves: dict, out: Path) -> Path:
    """Score-regression run trained past early stopping (experiments.regression_learning_curve)."""
    folds = curves["folds"]
    fig, axes = plt.subplots(len(folds), 3, figsize=(10, 2.3 * len(folds)), squeeze=False)
    for row, f in zip(axes, folds):
        r = f["rmse_every_10"]
        it = np.arange(1, len(r["training"]) + 1) * 10
        for split in ("training", "early_stopping", "validation"):
            row[0].plot(it, r[split], color=ALL_CLASSES, linestyle=SPLIT_STYLE[split])
        row[0].set_title(f"{_year(f['fold'])} · RMSE of the 7-day change", loc="left")
        row[0].set_ylabel("score points")
        s = f["served"]
        # served metrics are recorded every `every` trees, starting at `every`
        served_it = np.arange(1, len(s["validation"]["f1_macro"]) + 1) * curves["every"]
        for split in ("training", "validation"):
            row[1].plot(served_it, s[split]["f1_macro"], color=ALL_CLASSES, linestyle=SPLIT_STYLE[split])
        row[1].set_title("served macro F1", loc="left")
        for c in ("Normal", "Severe"):
            for split in ("training", "validation"):
                row[2].plot(served_it, s[split]["per_class_f1"][c], color=CLASS_COLOR[c],
                            linestyle=SPLIT_STYLE[split])
        row[2].set_title("served rare-class F1", loc="left")
        for a in row:
            a.axvline(f["best_iteration"], color=TEXT2, linewidth=0.9, linestyle=":")
            a.set_xlabel("trees")
    _split_legend(fig, extra_splits=True)
    return _save(fig, out, "learning_curves_selected")


def experiment_comparison(rows: list[dict], baseline: float, winner: str | None, out: Path) -> Path:
    """Dot plot (the axis does not start at zero, so no bars): mean LOFO macro F1 per run,
    its three validation years as small dots on the run's range.
    rows: [{name, mean, folds:[...], passes, diagnostic}] sorted best first."""
    from matplotlib.lines import Line2D

    grey = "#9c9c9c"
    fig, ax = plt.subplots(figsize=(7.4, 0.3 * len(rows) + 1.3))
    y = np.arange(len(rows))[::-1]
    for yi, r in zip(y, rows):
        ax.hlines(yi, min(r["folds"]), max(r["folds"]), color="#cfcfcf", linewidth=1.2, zorder=1)
        ax.plot(r["folds"], [yi] * len(r["folds"]), "o", markersize=3.4, color="#b8b8b8", zorder=2)
        color = grey if (r["diagnostic"] or not r["passes"]) else SERIES[0]
        ax.plot(r["mean"], yi, "D" if r["diagnostic"] else "o", markersize=7, color=color, markeredgecolor="white",
                markeredgewidth=1.2, zorder=3)
        note = "  selected" if r["name"] == winner else ("  diagnostic, not eligible" if r["diagnostic"] else "")
        ax.text(max(r["folds"]) + 0.004, yi, f"{r['mean']:.3f}{note}", va="center", fontsize=7, color=TEXT,
                fontweight="bold" if r["name"] == winner else "normal")
    ax.axvline(baseline, color=TEXT2, linewidth=0.9, linestyle="--", zorder=0)
    ax.set_yticks(y, [r["name"] for r in rows], fontsize=7)
    lo = min(min(r["folds"]) for r in rows) - 0.01
    ax.set_xlim(lo, max(max(r["folds"]) for r in rows) + 0.075)
    ax.set_xlabel("Served macro F1, walk-forward validation years (leave-one-fold-out decision setting)")
    ax.set_title("Experiments, ranked by mean over the three validation years", loc="left")
    ax.grid(axis="y", visible=False)
    handles = [
        Line2D([], [], marker="o", linestyle="", color=SERIES[0], markeredgecolor="white", markersize=7,
               label="mean, passes every guardrail"),
        Line2D([], [], marker="o", linestyle="", color=grey, markeredgecolor="white", markersize=7,
               label="mean, fails a guardrail"),
        Line2D([], [], marker="D", linestyle="", color=grey, markeredgecolor="white", markersize=6,
               label="mean, diagnostic run (excluded)"),
        Line2D([], [], marker="o", linestyle="-", color="#cfcfcf", markerfacecolor="#b8b8b8",
               markeredgecolor="#b8b8b8", markersize=3.4, label="each validation year"),
        Line2D([], [], linestyle="--", color=TEXT2, linewidth=0.9, label="E00 (a4bf76ca's settings)"),
    ]
    ax.legend(handles=handles, loc="upper center", bbox_to_anchor=(0.45, -0.07 - 0.25 / len(rows) * 4),
              ncol=3, fontsize=6.8)
    return _save(fig, out, "experiment_comparison")


def confusion(holdout: dict, names: list[str], out: Path) -> Path:
    fig, axes = plt.subplots(1, len(names), figsize=(3.1 * len(names), 2.9))
    for ax, n in zip(np.atleast_1d(axes), names):
        cm = np.asarray(holdout["results"][n]["confusion_matrix"])[:4, :4]
        norm = np.asarray(holdout["results"][n]["confusion_matrix_row_normalised"])[:4, :4]
        ax.imshow(norm, cmap=BLUES, vmin=0, vmax=1)
        for i in range(4):
            for j in range(4):
                ax.text(j, i, f"{norm[i, j]:.0%}\n{cm[i, j]:,}", ha="center", va="center", fontsize=6.5,
                        color="white" if norm[i, j] > 0.55 else TEXT)
        ax.set_xticks(range(4), [c[:3] for c in CLASSES])
        ax.set_yticks(range(4), [c[:3] for c in CLASSES])
        ax.set_xlabel("predicted")
        ax.set_ylabel("actual")
        ax.set_title(label(holdout, n), loc="left")
        ax.grid(False)
    fig.tight_layout()
    return _save(fig, out, "confusion_holdout")


def per_class(holdout: dict, names: list[str], out: Path) -> Path:
    fig, axes = plt.subplots(1, 3, figsize=(10, 2.6), sharey=True)
    width = 0.8 / len(names)
    colors = [SERIES[0], SERIES[1], SERIES[2], "#9c9c9c"]
    for ax, metric in zip(axes, ("precision", "recall", "f1")):
        for k, n in enumerate(names):
            v = [holdout["results"][n]["per_class"][c][metric] for c in CLASSES]
            ax.bar(np.arange(4) + k * width - 0.4 + width / 2, v, width=width * 0.92, color=colors[k],
                   label=label(holdout, n))
        ax.set_xticks(range(4), CLASSES)
        ax.set_title(metric.capitalize() if metric != "f1" else "F1", loc="left")
        ax.grid(axis="x", visible=False)
    handles, labels = axes[0].get_legend_handles_labels()
    fig.legend(handles, labels, loc="upper center", ncol=len(names), fontsize=7.5, bbox_to_anchor=(0.5, 0.02))
    sup = holdout["class_support"]
    fig.suptitle("Test year per class. Support: " + ", ".join(f"{c} {sup[c]:,}" for c in CLASSES), x=0.01,
                 ha="left", fontsize=8.5)
    fig.tight_layout()
    return _save(fig, out, "per_class_holdout")


def district_heatmap(holdout: dict, names: list[str], out: Path) -> Path:
    rows = sorted(holdout["per_district"].values(), key=lambda r: r[names[0]]["accuracy"] - r[names[1]]["accuracy"])
    acc = np.array([[r[n]["accuracy"] for n in names] for r in rows])
    diff = acc[:, 0] - acc[:, 1]
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(7.5, 0.105 * len(rows) + 1.2), gridspec_kw={"width_ratios": [3, 1.3]})
    im = a1.imshow(acc, cmap=BLUES, vmin=0.4, vmax=1.0, aspect="auto")
    a1.set_xticks(range(len(names)), [label(holdout, n) for n in names])
    a1.set_yticks(range(len(rows)), [r["district"].replace(" District", "")[:24] for r in rows], fontsize=4.6)
    a1.grid(False)
    fig.colorbar(im, ax=a1, fraction=0.04, pad=0.01, label="accuracy")
    lim = max(0.05, float(np.abs(diff).max()))
    a2.barh(range(len(rows)), diff, color=[SERIES[0] if d >= 0 else SERIES[7] for d in diff], height=0.8)
    a2.set_ylim(len(rows) - 0.5, -0.5)
    a2.set_xlim(-lim, lim)
    a2.axvline(0, color=TEXT2, linewidth=0.8)
    a2.set_yticks([])
    a2.set_title(f"{label(holdout, names[0])}\nminus {label(holdout, names[1])}", loc="left", fontsize=7.5)
    a1.set_title("Test-year accuracy per district", loc="left")
    fig.tight_layout()
    return _save(fig, out, "district_heatmap")


def temporal(holdout: dict, names: list[str], out: Path) -> Path:
    months = list(holdout["per_month"])
    fig, axes = plt.subplots(1, 2, figsize=(10, 2.6))
    colors = [SERIES[0], SERIES[1], SERIES[2], "#9c9c9c"]
    for ax, key in zip(axes, ("accuracy", "f1_macro")):
        for k, n in enumerate(names):
            ax.plot(range(len(months)), [holdout["per_month"][m][n][key] for m in months], color=colors[k],
                    marker="o", markersize=3.5, label=label(holdout, n), linewidth=1.6)
        ax.set_xticks(range(len(months)), [m[2:] for m in months], fontsize=6.5, rotation=45)
        ax.set_title("Accuracy by month" if key == "accuracy" else "Macro F1 by month", loc="left")
    axes[0].legend(fontsize=7)
    fig.tight_layout()
    return _save(fig, out, "temporal_holdout")


def calibration(holdout: dict, names: list[str], out: Path) -> Path:
    fig, axes = plt.subplots(1, 4, figsize=(10, 2.6), sharey=True)
    colors = [SERIES[0], SERIES[1], SERIES[2]]
    for ax, c in zip(axes, CLASSES):
        ax.plot([0, 1], [0, 1], color=TEXT2, linewidth=0.8, linestyle=":")
        for k, n in enumerate(names):
            pts = holdout["reliability"][n][c]
            if pts:
                xs, ys, _ = zip(*pts)
                ax.plot(xs, ys, color=colors[k], marker="o", markersize=3.5, linewidth=1.5, label=label(holdout, n))
        ax.set_title(c, loc="left")
        ax.set_xlabel("predicted probability")
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1)
    axes[0].set_ylabel("observed frequency")
    axes[0].legend(fontsize=7)
    fig.tight_layout()
    return _save(fig, out, "calibration_holdout")


def pr_curves(holdout: dict, names: list[str], out: Path) -> Path:
    fig, axes = plt.subplots(1, 4, figsize=(10, 2.8), sharey=True)
    colors = [SERIES[0], SERIES[1], SERIES[2]]
    for ax, c in zip(axes, CLASSES):
        aps = []
        for k, n in enumerate(names):
            pr = holdout["pr_curves"][n].get(c)
            if pr:
                ax.plot(pr["recall"], pr["precision"], color=colors[k], linewidth=1.5, label=label(holdout, n))
                aps.append(f"{pr['average_precision']:.2f}")
        prev = next((holdout["pr_curves"][n][c]["prevalence"] for n in names if c in holdout["pr_curves"][n]), None)
        if prev is not None:
            ax.axhline(prev, color=TEXT2, linewidth=0.8, linestyle=":")
        ax.set_title(f"{c} · AP " + " / ".join(aps), loc="left", fontsize=8.5)
        ax.set_xlabel("recall")
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1.02)
    axes[0].set_ylabel("precision")
    handles, labels = axes[0].get_legend_handles_labels()
    fig.tight_layout(rect=(0, 0.08, 1, 1))
    fig.legend(handles, labels, loc="lower center", ncol=len(names), fontsize=7.5, bbox_to_anchor=(0.5, 0.0))
    return _save(fig, out, "pr_curves_holdout")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--audit", type=Path, required=True)
    ap.add_argument("--curves", type=Path, help="E00 result.json with learning curves")
    ap.add_argument("--reg-curves", type=Path, help="curves_<run>.json of the selected score-regression run")
    ap.add_argument("--experiments", type=Path, help="experiment out dir (runs/*/decision.json, selection.json)")
    ap.add_argument("--holdout", type=Path)
    ap.add_argument("--models", nargs="*", default=["new", "a4bf76ca", "9c6edeab"])
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    audit = json.loads(args.audit.read_text())
    made = [class_distribution(audit, args.out), lst_drift(audit, args.out)]
    if args.curves and args.curves.exists():
        made.append(learning_curves(json.loads(args.curves.read_text()), args.out))
    if args.reg_curves and args.reg_curves.exists():
        made.append(regression_curves(json.loads(args.reg_curves.read_text()), args.out))
    if args.experiments and (args.experiments / "selection.json").exists():
        sel = json.loads((args.experiments / "selection.json").read_text())
        rows = []
        for r in sel["ranking"]:
            d = json.loads((args.experiments / "runs" / r["name"] / "decision.json").read_text())
            rows.append({"name": r["name"], "mean": d["mean_lofo_f1_macro"], "folds": d["fold_lofo_f1_macro"],
                         "passes": r["passes"], "diagnostic": bool(r.get("ineligible"))})
        base = next(r["mean"] for r in rows if r["name"] == "E00_baseline")
        made.append(experiment_comparison(rows, base, sel.get("winner"), args.out))
    if args.holdout and args.holdout.exists():
        h = json.loads(args.holdout.read_text())
        names = [n for n in args.models if n in h["results"]]
        made += [confusion(h, names[:3] + ["no_change"], args.out), per_class(h, names + ["no_change"], args.out),
                 district_heatmap(h, names[:2], args.out), temporal(h, names + ["no_change"], args.out),
                 calibration(h, names[:3], args.out), pr_curves(h, names[:3], args.out)]
    for p in made:
        print("wrote", p)
    return 0


if __name__ == "__main__":
    sys.exit(main())
