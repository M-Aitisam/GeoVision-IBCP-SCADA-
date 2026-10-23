# packages/ml-pipeline/training/compare_extended.py
"""Comparison report for the extended models (results/after_fix_extended/).

    python -m training.compare_extended

Compares the seven extended models with the earlier baselines (XGBoost /
LSTM / GRU with their original settings, from results/after_fix/runs/) and
with persistence. All metrics are plain argmax (the model's own
predictions), so train / val / test gaps are comparable across models.

Overfitting flag: any of train−val macro F1, train−test macro F1 or
train−test weighted F1 above 0.10 (the same rule as overfitting_diagnosis.md).

Rankings: by test weighted F1, by overfitting gap, and by test ROC-AUC. The
recommendation itself is chosen on **validation** weighted F1 among models
that do not overfit, then checked on test, so test never picks the winner.

Writes comparison_extended.md and figures/{model_comparison_extended,
learning_curves_all, confusion_matrices_all}.png.
"""
from __future__ import annotations

import json
import math

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from preprocess.config import PACKAGE_DIR  # noqa: E402
from preprocess.target import CLASS_NAMES  # noqa: E402
from training.compare import (  # noqa: E402
    BASELINE_COLOR, GRID, SERIES_COLORS, TEXT, TEXT_2, persistence_report,
)
from training.data import load_splits  # noqa: E402
from training.extended_common import EXT_DIR  # noqa: E402

GAP = 0.10
NEW = {
    "catboost": ("CatBoost", "Tier 1 · boosting"),
    "lightgbm": ("LightGBM", "Tier 1 · boosting"),
    "random_forest": ("Random Forest", "Tier 1 · bagging"),
    "extratrees": ("ExtraTrees", "Tier 1 · bagging"),
    "random_forest_reg": ("Random Forest (regularised)", "Tier 1 · bagging, gap-constrained"),
    "extratrees_reg": ("ExtraTrees (regularised)", "Tier 1 · bagging, gap-constrained"),
    "tabnet": ("TabNet", "Tier 2 · DL tabular"),
    "cnn1d": ("1D CNN", "Tier 3 · DL sequence"),
    "tcn": ("TCN", "Tier 3 · DL sequence"),
}
REFERENCE = {
    "xgboost_baseline": ("XGBoost (earlier)", "reference · boosting"),
    "lstm_baseline": ("LSTM (earlier)", "reference · DL sequence"),
    "gru_baseline": ("GRU (earlier)", "reference · DL sequence"),
}
DL = {"tabnet", "cnn1d", "tcn", "lstm_baseline", "gru_baseline"}
FIG_DIR = EXT_DIR / "figures"


def _reference_dirs():
    root = PACKAGE_DIR / "results"
    return [root / "after_fix" / "runs", root / "after_fix_tuning_incomplete" / "runs"]


def load_all() -> dict[str, dict]:
    out = {}
    for key, (label, family) in NEW.items():
        p = EXT_DIR / f"{key}_metrics.json"
        if p.exists():
            out[key] = {**json.loads(p.read_text()), "label": label, "family": family}
    for key, (label, family) in REFERENCE.items():
        for d in _reference_dirs():
            p = d / f"{key}_metrics.json"
            if p.exists():
                out[key] = {**json.loads(p.read_text()), "label": label, "family": family}
                break
    return out


def row(key: str, r: dict) -> dict:
    tr, va, te = r["training"], r["validation"], r["test_uncalibrated"]
    gaps = {
        "gap_val_macro": tr["f1_macro"] - va["f1_macro"],
        "gap_val_weighted": tr["f1_weighted"] - va["f1_weighted"],
        "gap_test_macro": tr["f1_macro"] - te["f1_macro"],
        "gap_test_weighted": tr["f1_weighted"] - te["f1_weighted"],
    }
    ss = r.get("seed_summary", {})
    return {
        "key": key, "label": r["label"], "family": r["family"],
        "train_macro": tr["f1_macro"], "train_weighted": tr["f1_weighted"],
        "val_macro": va["f1_macro"], "val_weighted": va["f1_weighted"],
        "test_macro": te["f1_macro"], "test_weighted": te["f1_weighted"], "test_acc": te["accuracy"],
        "test_auc": te.get("roc_auc_macro"),
        **gaps,
        "overfitting": max(gaps["gap_val_macro"], gaps["gap_test_macro"], gaps["gap_test_weighted"]) > GAP,
        "train_seconds": r.get("training_seconds"),
        "infer_ms_1k": r["test"].get("inference_ms_per_1k"),
        "size_mb": r.get("model_size_mb"),
        "seeds": ss.get("seeds", [r.get("seed")]),
        "test_weighted_std": (ss.get("test_f1_weighted") or {}).get("std"),
        "test_macro_std": (ss.get("test_f1_macro") or {}).get("std"),
        "val_weighted_std": (ss.get("validation_f1_weighted") or {}).get("std"),
    }


# ---------------------------------------------------------------- figures
def _hbar(ax, rows, key, title, xmax=None, ref_line=None, ref_label=None):
    rows = sorted(rows, key=lambda r: r[key])
    y = np.arange(len(rows))
    colors = [BASELINE_COLOR if r["key"] in REFERENCE or r["key"] == "persistence" else SERIES_COLORS[0]
              for r in rows]
    ax.barh(y, [r[key] for r in rows], 0.7, color=colors)
    for yi, r in zip(y, rows):
        ax.text(r[key], yi, f" {r[key]:.3f}", va="center", fontsize=7, color=TEXT_2)
    ax.set_yticks(y, [r["label"] for r in rows], fontsize=8, color=TEXT_2)
    ax.set_title(title, loc="left", color=TEXT, fontsize=10)
    if ref_line is not None:
        ax.axvline(ref_line, color=TEXT_2, linewidth=1, linestyle=(0, (4, 3)))
        ax.text(ref_line, len(rows) - 0.4, f" {ref_label}", fontsize=7, color=TEXT_2, va="bottom")
    if xmax:
        ax.set_xlim(0, xmax)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.spines["left"].set_color(GRID)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(length=0, colors=TEXT_2)
    ax.xaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def plot_comparison(rows, persistence_row):
    fig, axes = plt.subplots(1, 3, figsize=(15, 0.42 * (len(rows) + 1) + 1.6), dpi=150)
    with_p = rows + [persistence_row]
    _hbar(axes[0], with_p, "test_weighted", "Test F1 (weighted)", xmax=1.0)
    _hbar(axes[1], with_p, "test_macro", "Test F1 (macro)", xmax=1.0)
    _hbar(axes[2], rows, "gap_val_macro", "Overfitting: train − validation macro F1",
          ref_line=GAP, ref_label=f"{GAP:.2f} limit")
    fig.suptitle("Extended model comparison (blue = new models, gray = earlier models and persistence)",
                 x=0.01, ha="left", color=TEXT, fontsize=11)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "model_comparison_extended.png")
    plt.close(fig)


def plot_learning_curves(reports: dict[str, dict]):
    keys = [k for k, r in reports.items() if r.get("learning_curve")]
    if not keys:
        return
    cols = 4
    rows_n = math.ceil(len(keys) / cols)
    fig, axes = plt.subplots(rows_n, cols, figsize=(4 * cols, 2.9 * rows_n), dpi=150, squeeze=False)
    for ax in axes.ravel():
        ax.set_visible(False)
    for ax, k in zip(axes.ravel(), keys):
        ax.set_visible(True)
        lc = reports[k]["learning_curve"]
        x = np.arange(1, len(lc["training"]) + 1)
        ax.plot(x, lc["training"], color=SERIES_COLORS[0], linewidth=2, label="Training")
        ax.plot(x, lc["validation"], color=SERIES_COLORS[1], linewidth=2, label="Validation")
        ax.set_title(reports[k]["label"], loc="left", color=TEXT, fontsize=10)
        family = reports[k].get("family", "")
        ax.set_xlabel("epoch" if ("DL" in family) else "trees / boosting rounds", color=TEXT_2, fontsize=8)
        ax.set_ylabel("loss", color=TEXT_2, fontsize=8)
        for side in ("top", "right"):
            ax.spines[side].set_visible(False)
        ax.tick_params(length=0, colors=TEXT_2, labelsize=7)
        ax.yaxis.grid(True, color=GRID, linewidth=0.8)
        ax.legend(frameon=False, fontsize=7, labelcolor=TEXT_2)
    fig.suptitle("Learning curves: training vs validation loss", x=0.01, ha="left", color=TEXT, fontsize=11)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "learning_curves_all.png")
    plt.close(fig)


def plot_confusions(reports: dict[str, dict]):
    keys = list(reports)
    cols = 4
    rows_n = math.ceil(len(keys) / cols)
    fig, axes = plt.subplots(rows_n, cols, figsize=(3.8 * cols, 3.5 * rows_n), dpi=150, squeeze=False)
    for ax in axes.ravel():
        ax.set_visible(False)
    for ax, k in zip(axes.ravel(), keys):
        ax.set_visible(True)
        cm = np.array(reports[k]["test_uncalibrated"]["confusion_matrix"], dtype=float)
        shown = [i for i in range(len(CLASS_NAMES)) if cm[i].sum() or cm[:, i].sum()]
        cm = cm[np.ix_(shown, shown)]
        share = cm / np.maximum(cm.sum(1, keepdims=True), 1)
        ax.imshow(share, cmap="Blues", vmin=0, vmax=1)
        for i in range(len(shown)):
            for j in range(len(shown)):
                ax.text(j, i, f"{share[i, j]:.0%}", ha="center", va="center", fontsize=7,
                        color="#ffffff" if share[i, j] > 0.55 else TEXT)
        labels = [CLASS_NAMES[i][:4] for i in shown]
        ax.set_xticks(range(len(shown)), labels, fontsize=7, color=TEXT_2)
        ax.set_yticks(range(len(shown)), labels, fontsize=7, color=TEXT_2)
        ax.set_title(reports[k]["label"], loc="left", color=TEXT, fontsize=9)
        for s in ax.spines.values():
            s.set_visible(False)
        ax.tick_params(length=0)
    fig.suptitle("Test confusion matrices (rows = actual, columns = predicted; row %)",
                 x=0.01, ha="left", color=TEXT, fontsize=11)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "confusion_matrices_all.png")
    plt.close(fig)


# ----------------------------------------------------------------- report
def _f(v, d=3):
    return "-" if v is None or (isinstance(v, float) and math.isnan(v)) else f"{v:.{d}f}"


def _pm(v, s, d=3):
    return _f(v, d) + ("" if s is None else f" ± {s:.{d}f}")


def write_markdown(rows, prow, recommendation) -> str:
    L = ["# Extended model comparison", "",
         "Seven additional models, trained on the same splits (train 2016-2022, validation 2023, "
         "test 2024-2026), the same features (47 tabular / 42 per day in 30-day windows) and "
         "the same balanced class weights as the earlier XGBoost/LSTM/GRU, scored by the same "
         "evaluation code. Metrics are plain argmax. Early stopping and every choice below use "
         "validation only. Test is reported, never used to choose.", "",
         f"**Overfitting flag:** train−validation macro F1, train−test macro F1 or train−test weighted F1 "
         f"above {GAP:.2f}.", "",
         "## All models", "",
         "| Model | Family | Train F1 m / w | Val F1 m / w | Test F1 m / w | Train−Val (macro) | "
         "Train−Test (macro / weighted) | Test ROC-AUC | Overfits? | Train time | Inference / 1k | Size |",
         "|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in sorted(rows, key=lambda r: -r["test_weighted"]):
        L.append(
            f"| {r['label']} | {r['family']} | {_f(r['train_macro'])} / {_f(r['train_weighted'])} | "
            f"{_f(r['val_macro'])} / {_f(r['val_weighted'])} | {_f(r['test_macro'])} / {_f(r['test_weighted'])} | "
            f"{r['gap_val_macro']:+.3f} | {r['gap_test_macro']:+.3f} / {r['gap_test_weighted']:+.3f} | "
            f"{_f(r['test_auc'])} | {'**yes**' if r['overfitting'] else 'no'} | "
            f"{_f((r['train_seconds'] or 0) / 60, 1)} min | {_f(r['infer_ms_1k'], 1)} ms | "
            f"{_f(r['size_mb'], 2)} MB |")
    L.append(f"| Persistence (today's class) | reference | {_f(prow['train_macro'])} / {_f(prow['train_weighted'])} | "
             f"{_f(prow['val_macro'])} / {_f(prow['val_weighted'])} | {_f(prow['test_macro'])} / "
             f"{_f(prow['test_weighted'])} | - | - | - | - | - | - | - |")
    multi = [r for r in rows if len(r["seeds"]) > 1]
    if multi:
        L += ["", "Spread across seeds (test, mean of the kept seed ± std across seeds):", "",
              "| Model | Seeds | Test F1 weighted | Test F1 macro |", "|---|---|---|---|"]
        L += [f"| {r['label']} | {r['seeds']} | {_pm(r['test_weighted'], r['test_weighted_std'])} | "
              f"{_pm(r['test_macro'], r['test_macro_std'])} |" for r in multi]

    L += ["", "![comparison](figures/model_comparison_extended.png)", "",
          "## Rankings", "", "**By test F1 (weighted)**", ""]
    L += [f"{i}. {r['label']}: {r['test_weighted']:.3f}" + ("  *(overfits)*" if r["overfitting"] else "")
          for i, r in enumerate(sorted(rows, key=lambda r: -r["test_weighted"]), 1)]
    L += [f"   Persistence: {prow['test_weighted']:.3f}", "", "**By overfitting gap (train − validation macro F1, lower is better)**", ""]
    L += [f"{i}. {r['label']}: {r['gap_val_macro']:+.3f}" for i, r in
          enumerate(sorted(rows, key=lambda r: r["gap_val_macro"]), 1)]
    L += ["", "**By test ROC-AUC (macro, one-vs-rest)**", ""]
    L += [f"{i}. {r['label']}: {_f(r['test_auc'])}" for i, r in
          enumerate(sorted(rows, key=lambda r: -(r["test_auc"] or 0)), 1)]

    L += ["", "## Learning curves", "", "![learning curves](figures/learning_curves_all.png)", "",
          "## Confusion matrices (test)", "", "![confusion](figures/confusion_matrices_all.png)", "",
          "## Recommendation", ""]
    L += recommendation
    return "\n".join(L)


def recommend(rows, prow) -> list[str]:
    clean = [r for r in rows if not r["overfitting"]]
    pool = clean or rows
    pick = max(pool, key=lambda r: r["val_weighted"])
    dl_clean = [r for r in clean if r["key"] in DL]
    dl_pick = max(dl_clean or [r for r in rows if r["key"] in DL] or [pick], key=lambda r: r["val_weighted"])
    beats = lambda r: (r["test_weighted"] > prow["test_weighted"], r["test_macro"] > prow["test_macro"])  # noqa: E731
    over = [r["label"] for r in rows if r["overfitting"]]
    L = [
        f"- **Models that do not overfit:** {', '.join(r['label'] for r in clean) or 'none'}.",
        f"- **Models that overfit (gap > {GAP:.2f}):** {', '.join(over) or 'none'}.",
        f"- **Recommended model:** **{pick['label']}**, the best validation weighted F1 "
        f"({pick['val_weighted']:.3f}) {'among the models that do not overfit' if clean else '(every model overfits; this is the best of them)'}. "
        f"Test: weighted F1 {pick['test_weighted']:.3f}, macro F1 {pick['test_macro']:.3f}, "
        f"train−val gap {pick['gap_val_macro']:+.3f}.",
        f"- **Recommended deep-learning model:** **{dl_pick['label']}** (validation weighted F1 "
        f"{dl_pick['val_weighted']:.3f}; test weighted {dl_pick['test_weighted']:.3f}, macro {dl_pick['test_macro']:.3f}; "
        f"gap {dl_pick['gap_val_macro']:+.3f}).",
    ]
    for r, name in ((pick, "recommended"), (dl_pick, "deep-learning")):
        w, m = beats(r)
        L.append(f"- Against persistence (test weighted {prow['test_weighted']:.3f}, macro {prow['test_macro']:.3f}): the "
                 f"{name} model {'beats' if w else 'does not beat'} it on weighted F1 and "
                 f"{'beats' if m else 'does not beat'} it on macro F1.")
    L += [
        "", "### Honest assessment", "",
        "- Boosted trees (XGBoost, LightGBM, CatBoost) fit the training years far better than any later "
        "year. Early stopping limits this but does not remove it: the training rows are 7 years of 119 "
        "districts, and consecutive days are near-duplicates, so a flexible model can memorise them.",
        "- Bagged forests and small convolutional models have the smallest gaps, as expected: averaging "
        "de-correlated trees, and a few thousand convolution weights, leave little room to memorise.",
        "- Persistence stays hard to beat on test because 2024-26 behaves differently from 2016-23 "
        "(Normal districts stay Normal far more often). No model trained on earlier years can learn that "
        "from its training data.",
        "", "### If nothing beats persistence: next steps", "",
        "1. Predict the *change* in class (worse / same / better) or the 14-day-ahead score, and add it to "
        "today's class. Persistence then becomes the starting point instead of the competitor.",
        "2. A shorter lead time (7 days) or a 3-class label (Normal+Watch / Moderate / Severe+), so fewer "
        "forecasts depend on scores sitting at the Watch/Moderate boundary of 60.",
        "3. Weather-forecast inputs (14-day precipitation outlook): the rain still to fall is the main "
        "unknown in a 14-day drought forecast.",
        "4. More history (2000-2015 MODIS/CHIRPS) for the rare classes, and yearly retraining with drift "
        "monitoring.",
    ]
    return L


def persistence_row(splits) -> dict:
    """Persistence in the same row shape, scored on these splits' labels."""
    p = persistence_report(splits)
    return {"key": "persistence", "label": "Persistence", "family": "reference",
            "train_macro": p["training"]["f1_macro"], "train_weighted": p["training"]["f1_weighted"],
            "val_macro": p["validation"]["f1_macro"], "val_weighted": p["validation"]["f1_weighted"],
            "test_macro": p["test"]["f1_macro"], "test_weighted": p["test"]["f1_weighted"],
            "gap_val_macro": 0.0}


def main() -> None:
    import sys

    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    reports = load_all()
    if not any(k in reports for k in NEW):
        raise SystemExit("No extended models trained yet.")
    prow = persistence_row(load_splits())
    rows = [row(k, r) for k, r in reports.items() if "training" in r]
    plot_comparison(rows, prow)
    plot_learning_curves(reports)
    plot_confusions(reports)
    rec = recommend(rows, prow)
    out = EXT_DIR / "comparison_extended.md"
    out.write_text(write_markdown(rows, prow, rec), encoding="utf-8")
    (EXT_DIR / "comparison_extended.json").write_text(json.dumps({"rows": rows, "persistence": prow}, indent=2))
    for r in sorted(rows, key=lambda r: -r["test_weighted"]):
        print(f"{r['label']:<18} train {r['train_macro']:.3f} val {r['val_macro']:.3f} test {r['test_macro']:.3f} "
              f"| weighted test {r['test_weighted']:.3f} | gap {r['gap_val_macro']:+.3f} "
              f"{'OVERFITS' if r['overfitting'] else ''}")
    print(f"Persistence        test macro {prow['test_macro']:.3f} weighted {prow['test_weighted']:.3f}")
    print("\n".join(rec[:6]))
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
