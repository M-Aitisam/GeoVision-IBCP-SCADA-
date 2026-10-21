# packages/ml-pipeline/training/compare.py
"""Compare every trained model on the test split and write the report.

    python -m training.compare

Reads results/<model>_metrics.json and the saved probabilities, then adds
two reference rows:

* **Persistence**: "the class in 14 days equals today's class". A forecast
  that does not beat this adds nothing.
* **Ensemble**: weighted probability average of the trained models. Weights
  and decision offsets are fitted on validation only.

Also reports a before/after table against results/before_vci/ (the run on
the backend NDVI scaling), a calibration check, fixed ensemble blends, and
any extra runs saved under other names (e.g. `--name xgb_tau2`) as
validation-selected experiments.

Writes results/after_fix/comparison_report.md, runs/{ensemble,persistence}_metrics.json
and results/after_fix/figures/*.png. training/final_report.py builds the full
report and reuses the helpers here.
"""
from __future__ import annotations

import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from models import ensemble  # noqa: E402
from preprocess.target import CLASS_NAMES  # noqa: E402
from training import evaluate  # noqa: E402
from training.data import REPORT_DIR, RESULTS_DIR, load_metadata, load_splits, targets  # noqa: E402

MODELS = {"xgboost": "XGBoost", "lstm": "LSTM", "gru": "GRU"}
F1_TARGET = 0.70
FIG_DIR = REPORT_DIR / "figures"

# Reference categorical palette (dataviz skill, slots 1-4 in fixed order).
SERIES_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"]
BASELINE_COLOR = "#a3a29c"
TEXT, TEXT_2, GRID = "#0b0b0b", "#52514e", "#e6e5e0"


def persistence_report(splits) -> dict:
    """Predict today's class for the target. Rows with no class today fall back
    to the most common training class."""
    fallback = int(np.bincount(targets(splits["training"])).argmax())
    out = {}
    for split in ("training", "validation", "test"):
        frame = splits[split]
        today = frame["drought_class"].astype("float64").fillna(fallback).to_numpy().astype(int)
        proba = np.eye(evaluate.N_CLASSES)[today]
        out[split] = evaluate.classification_metrics(targets(frame), proba)
    return evaluate.build_report("Persistence", out, training_seconds=0.0)


def _tempered(name: str, split: str, reports: dict[str, dict]) -> np.ndarray | None:
    """A member's probabilities with its own validation-fitted temperature, so
    an over-confident member does not dominate the average."""
    proba = evaluate.load_proba(name, split)
    if proba is None:
        return None
    return evaluate.apply_temperature(proba, reports[name].get("temperature", 1.0))


def _quiet_score(y, proba) -> dict:
    """score_splits without printing or saving: T + bias fitted on validation."""
    t = evaluate.fit_temperature(proba["validation"], y["validation"])
    tempered = {s: evaluate.apply_temperature(p, t) for s, p in proba.items()}
    bias = evaluate.fit_class_bias(tempered["validation"], y["validation"])
    return {s: evaluate.classification_metrics(y[s], evaluate.apply_bias(tempered[s], bias))
            for s in ("validation", "test")}


def ensemble_report(trained: list[str], splits, reports: dict[str, dict]) -> dict | None:
    val = [_tempered(n, "validation", reports) for n in trained]
    test = [_tempered(n, "test", reports) for n in trained]
    if len(trained) < 2 or any(p is None for p in val + test):
        return None
    y = {"validation": targets(splits["validation"]), "test": targets(splits["test"])}
    weights = ensemble.fit_weights(val, y["validation"])
    proba = {"validation": ensemble.average(val, weights), "test": ensemble.average(test, weights)}
    print(f"ensemble weights {dict(zip(trained, [float(w) for w in weights]))}")
    results = evaluate.score_splits("ensemble", y, proba, infer_seconds=0.0)

    # Fixed XGBoost + LSTM blends, for comparison with the validation-picked weights.
    checks = []
    if {"xgboost", "lstm"} <= set(trained):
        pair = [trained.index("xgboost"), trained.index("lstm")]
        for w_xgb in (0.5, 0.6, 0.7, 0.8):
            w = [w_xgb, 1 - w_xgb]
            m = _quiet_score(y, {
                "validation": ensemble.average([val[i] for i in pair], w),
                "test": ensemble.average([test[i] for i in pair], w),
            })
            checks.append({"weights": f"XGBoost {w_xgb:.1f} + LSTM {1 - w_xgb:.1f}",
                           "val_f1_macro": m["validation"]["f1_macro"],
                           "test_f1_macro": m["test"]["f1_macro"],
                           "test_f1_weighted": m["test"]["f1_weighted"]})
    return evaluate.build_report(
        "Ensemble", results, members=trained,
        weights=dict(zip(trained, [float(w) for w in weights])),
        weight_checks=checks,
        training_seconds=0.0,
    )


def plot_roc(reports: dict[str, dict], y_test: np.ndarray) -> None:
    """One-vs-rest ROC per class (small multiples), one line per model."""
    from sklearn.metrics import roc_curve

    names = [n for n in reports if n != "persistence"]
    present = [c for c in range(len(CLASS_NAMES)) if (y_test == c).any() and not (y_test == c).all()]
    fig, axes = plt.subplots(1, len(present), figsize=(3.2 * len(present), 3.4), dpi=150, sharey=True)
    axes = np.atleast_1d(axes)
    for ax, c in zip(axes, present):
        ax.plot([0, 1], [0, 1], color=GRID, linewidth=1)
        for slot, name in enumerate(names):
            proba = evaluate.load_proba(name, "test")
            if proba is None:
                continue
            fpr, tpr, _ = roc_curve(y_test == c, proba[:, c])
            auc = reports[name]["test"]["roc_auc_per_class"].get(CLASS_NAMES[c])
            ax.plot(fpr, tpr, linewidth=2, color=SERIES_COLORS[slot % len(SERIES_COLORS)],
                    label=f"{reports[name]['model']} {auc:.2f}" if auc else reports[name]["model"])
        ax.set_title(CLASS_NAMES[c], loc="left", color=TEXT, fontsize=10)
        ax.set_xlabel("False positive rate", color=TEXT_2, fontsize=8)
        ax.set_xlim(0, 1)
        ax.set_ylim(0, 1.01)
        _style(ax)
        ax.legend(frameon=False, fontsize=7, loc="lower right", labelcolor=TEXT_2, title="AUC",
                  title_fontsize=7)
    axes[0].set_ylabel("True positive rate", color=TEXT_2, fontsize=8)
    fig.suptitle("Test ROC curves, one-vs-rest per class", x=0.01, ha="left", color=TEXT, fontsize=11)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "roc_curves.png")
    plt.close(fig)


def _style(ax) -> None:
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(colors=TEXT_2, length=0)
    ax.yaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def plot_comparison(reports: dict[str, dict]) -> None:
    metrics = [("accuracy", "Accuracy"), ("f1_macro", "F1 macro"),
               ("f1_weighted", "F1 weighted"), ("roc_auc_macro", "ROC-AUC")]
    names = list(reports)
    colors, slot = [], 0
    for n in names:
        if n == "persistence":
            colors.append(BASELINE_COLOR)
        else:
            colors.append(SERIES_COLORS[slot % len(SERIES_COLORS)])
            slot += 1
    fig, ax = plt.subplots(figsize=(10, 4.8), dpi=150)
    width = 0.8 / len(names)
    x = np.arange(len(metrics))
    for i, (name, color) in enumerate(zip(names, colors)):
        vals = [reports[name]["test"].get(k) or 0.0 for k, _ in metrics]
        bars = ax.bar(x + (i - (len(names) - 1) / 2) * width, vals, width * 0.92,
                      color=color, label=reports[name]["model"])
        for b, v in zip(bars, vals):
            if v:
                ax.text(b.get_x() + b.get_width() / 2, v + 0.01, f"{v:.2f}",
                        ha="center", va="bottom", fontsize=7, color=TEXT_2)
    ax.axhline(F1_TARGET, color=TEXT_2, linewidth=1, linestyle=(0, (4, 3)))
    ax.text(len(metrics) - 0.5, F1_TARGET + 0.01, f"F1 target {F1_TARGET:.2f}",
            ha="right", va="bottom", fontsize=8, color=TEXT_2)
    ax.set_xticks(x, [label for _, label in metrics], color=TEXT)
    ax.set_ylim(0, 1.05)
    ax.set_title("Test set (2024-2026), 14-day-ahead drought class", loc="left", color=TEXT, fontsize=11)
    _style(ax)
    ax.legend(frameon=False, ncol=len(names), loc="upper left", bbox_to_anchor=(0, -0.08),
              labelcolor=TEXT_2, fontsize=9)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "model_comparison.png")
    plt.close(fig)


def plot_confusion(name: str, report: dict, filename: str | None = None) -> None:
    cm = np.array(report["test"]["confusion_matrix"], dtype=float)
    shown = [i for i in range(len(CLASS_NAMES)) if cm[i].sum() or cm[:, i].sum()]
    cm = cm[np.ix_(shown, shown)]
    labels = [CLASS_NAMES[i] for i in shown]
    row_share = cm / np.maximum(cm.sum(axis=1, keepdims=True), 1)
    fig, ax = plt.subplots(figsize=(5, 4.3), dpi=150)
    ax.imshow(row_share, cmap="Blues", vmin=0, vmax=1)
    for i in range(len(shown)):
        for j in range(len(shown)):
            share = row_share[i, j]
            ax.text(j, i, f"{share:.0%}\n{int(cm[i, j]):,}", ha="center", va="center", fontsize=7,
                    color="#ffffff" if share > 0.55 else TEXT)
    ax.set_xticks(range(len(shown)), labels, fontsize=8, color=TEXT_2)
    ax.set_yticks(range(len(shown)), labels, fontsize=8, color=TEXT_2)
    ax.set_xlabel("Predicted", color=TEXT_2, fontsize=9)
    ax.set_ylabel("Actual", color=TEXT_2, fontsize=9)
    ax.set_title(f"{report['model']}: test confusion (row %)", loc="left", color=TEXT, fontsize=10)
    for spine in ax.spines.values():
        spine.set_visible(False)
    ax.tick_params(length=0)
    fig.tight_layout()
    fig.savefig(FIG_DIR / (filename or f"confusion_{name}.png"))
    plt.close(fig)


def _fmt(v, digits=4) -> str:
    return "-" if v is None else f"{v:.{digits}f}"


CANONICAL = set(MODELS) | {"ensemble", "persistence"}
BEFORE_DIR = REPORT_DIR.parent / "before_vci"


def _table(header: list[str], rows: list[list[str]]) -> list[str]:
    return ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)] + [
        "| " + " | ".join(r) + " |" for r in rows]


def _settings(r: dict) -> str:
    parts = []
    if r.get("loss"):
        parts.append(r["loss"] + (f" gamma={r['focal_gamma']}" if r.get("focal_gamma") else ""))
    if r.get("class_weight_mode"):
        parts.append(f"class weight {r['class_weight_mode']}")
    tau = r.get("time_decay_tau_years")
    parts.append(f"time decay tau={tau}" if tau else "no time decay")
    if r.get("train_stride", 1) != 1:
        parts.append(f"stride {r['train_stride']}")
    return ", ".join(parts)


def load_before() -> dict[str, dict]:
    out = {}
    if BEFORE_DIR.exists():
        for path in BEFORE_DIR.glob("*_metrics.json"):
            out[path.name.removesuffix("_metrics.json")] = json.loads(path.read_text())
    return out


def write_markdown(reports: dict[str, dict], splits, metadata: dict,
                   ablations: dict[str, dict], before: dict[str, dict]) -> str:
    models = [n for n in reports if n != "persistence"]
    best = max(models, key=lambda n: reports[n]["test"]["f1_macro"])
    best_val = max(models, key=lambda n: reports[n]["validation"]["f1_macro"])
    best_m = reports[best]["test"]
    present = best_m["labels_in_macro"]
    persistence = reports["persistence"]["test"]
    vci = metadata.get("ndvi_component") == "vci"
    lines = [
        "# Drought forecast: model comparison",
        "",
        "Task: predict each district's drought class **14 days ahead** "
        "(0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme).",
        f"Data: {len(splits['training']):,} training rows (2016-2022), "
        f"{len(splits['validation']):,} validation (2023), {len(splits['test']):,} test "
        "(2024 onward), 119 districts. Split is chronological.",
        "",
        "Label: Drought Score = 0.4 x NDVI component + 0.4 x SPI-3 + 0.2 x LST anomaly, with NDVI component = "
        + ("**VCI** (per-district monthly NDVI min-max, training years)." if vci else
           "backend fixed scaling (NDVI+1)/2."),
        "",
        "Test metrics use temperature scaling and per-class decision offsets, both fitted on "
        "validation and frozen for test (see `training/evaluate.py`). Macro averages cover the "
        f"classes present in test ({', '.join(present)}).",
        "",
        "## Class distribution (target)",
        "",
    ]
    rows = []
    for split, frame in splits.items():
        counts = np.bincount(targets(frame), minlength=len(CLASS_NAMES))
        rows.append([split] + [f"{c:,} ({c / counts.sum():.1%})" for c in counts])
    lines += _table(["Split"] + list(CLASS_NAMES), rows)

    lines += ["", "## Test set results", ""]
    rows = []
    for name, r in reports.items():
        m = r["test"]
        infer = m.get("inference_ms_per_1k")
        rows.append([r["model"], _fmt(m["accuracy"]), _fmt(m["f1_macro"]), _fmt(m["f1_weighted"]),
                     _fmt(m["precision_macro"]), _fmt(m["recall_macro"]), _fmt(m["roc_auc_macro"]),
                     f"{(r.get('training_seconds') or 0) / 60:.1f} min",
                     "-" if not infer else f"{infer:.1f} ms"])
    lines += _table(["Model", "Accuracy", "F1 macro", "F1 weighted", "Precision (macro)",
                     "Recall (macro)", "ROC-AUC (macro)", "Train time", "Inference / 1k rows"], rows)
    lines += ["", "Settings: " + "; ".join(
        f"{reports[n]['model']}: {_settings(reports[n])}" for n in MODELS if n in reports) + "."]

    if before:
        lines += ["", "## Before / after", "",
                  "Before = backend NDVI scaling (4 classes in the data), no temperature scaling. "
                  "After = this run. **The label changed**, so this is not a like-for-like score "
                  "comparison: the after-task has 5 populated classes and a lower persistence "
                  "baseline. Read each row against its own persistence baseline.", ""]
        rows = []
        for name in ["persistence"] + list(MODELS) + ["ensemble"]:
            b, a = before.get(name), reports.get(name)
            if not b and not a:
                continue
            label = (a or b)["model"]
            bt, at = (b or {}).get("test", {}), (a or {}).get("test", {})
            rows.append([label, _fmt(bt.get("f1_macro")), _fmt(at.get("f1_macro")),
                         _fmt(bt.get("f1_weighted")), _fmt(at.get("f1_weighted")),
                         _fmt(bt.get("accuracy")), _fmt(at.get("accuracy"))])
        lines += _table(["Model", "F1 macro before", "F1 macro after", "F1 weighted before",
                         "F1 weighted after", "Accuracy before", "Accuracy after"], rows)

    lines += ["", "## Calibration check (decision offsets fitted on 2023, verified on test)", ""]
    rows = []
    for name in models:
        r = reports[name]
        cal = r.get("calibration", {}).get("test", {})
        raw, final = r["test_uncalibrated"]["f1_macro"], r["test"]["f1_macro"]
        verdict = "helps" if final > raw + 0.002 else ("hurts" if final < raw - 0.002 else "neutral")
        rows.append([r["model"], _fmt(r.get("temperature"), 2),
                     f"{_fmt(cal.get('ece_raw'), 3)} -> {_fmt(cal.get('ece_temperature'), 3)}",
                     "[" + ", ".join(f"{b:+.1f}" for b in r.get("class_bias", [])) + "]",
                     _fmt(r["validation"]["f1_macro"]), _fmt(r["validation_calibrated"]["f1_macro"]),
                     _fmt(raw), _fmt(final), verdict])
    lines += _table(["Model", "Temperature", "Test ECE raw -> T", "Class offsets",
                     "Val F1 macro argmax", "Val F1 macro calibrated (in-sample)",
                     "Test F1 macro argmax", "Test F1 macro calibrated", "On test"], rows)
    lines += ["", "Temperature scaling changes probabilities, not the predicted class, so it "
              "improves log-loss and ECE but not F1. The offsets were never tuned on test."]

    ens = reports.get("ensemble")
    if ens:
        lines += ["", "## Ensemble weights", "",
                  "Chosen on validation: " + ", ".join(
                      f"{MODELS.get(k, k)} {v:.1f}" for k, v in ens["weights"].items()) + "."]
        if ens.get("weight_checks"):
            lines += [""] + _table(
                ["Blend", "Val F1 macro", "Test F1 macro", "Test F1 weighted"],
                [[c["weights"], _fmt(c["val_f1_macro"]), _fmt(c["test_f1_macro"]),
                  _fmt(c["test_f1_weighted"])] for c in ens["weight_checks"]])

    if ablations:
        lines += ["", "## Experiments (selected on validation)", ""]
        rows = [[name, r["model"], _settings(r), _fmt(r["validation"]["f1_macro"]),
                 _fmt(r["test"]["f1_macro"]), _fmt(r["test"]["f1_weighted"])]
                for name, r in sorted(ablations.items())]
        rows += [[name, reports[name]["model"], _settings(reports[name]) + " **(reported)**",
                  _fmt(reports[name]["validation"]["f1_macro"]), _fmt(reports[name]["test"]["f1_macro"]),
                  _fmt(reports[name]["test"]["f1_weighted"])] for name in MODELS if name in reports]
        lines += _table(["Run", "Model", "Settings", "Val F1 macro (argmax)", "Test F1 macro",
                         "Test F1 weighted"], rows)

    lines += ["", "## Per-class F1 (test)", ""]
    lines += _table(["Model"] + present, [[r["model"]] + [_fmt(r["test"]["per_class"][c]["f1"], 3)
                                          for c in present] for r in reports.values()])
    lines += ["", "Test support: " + ", ".join(
        f"{c} {best_m['per_class'][c]['support']:,}" for c in present), ""]

    lines += ["## ROC-AUC per class (test, one-vs-rest)", ""]
    lines += _table(["Model"] + present, [[reports[n]["model"]] + [
        _fmt(reports[n]["test"]["roc_auc_per_class"].get(c), 3) for c in present] for n in models])

    lines += ["", "## Confusion matrices (test; rows = actual, columns = predicted)", ""]
    for r in reports.values():
        lines += [f"**{r['model']}**", ""]
        lines += _table([""] + list(CLASS_NAMES), [[CLASS_NAMES[i]] + [f"{v:,}" for v in row]
                                                  for i, row in enumerate(r["test"]["confusion_matrix"])])
        lines.append("")

    best_weighted = max(models, key=lambda n: reports[n]["test"]["f1_weighted"])
    bw = reports[best_weighted]["test"]["f1_weighted"]
    lines += [
        "## Recommendation",
        "",
        f"**{reports[best]['model']}** has the best test macro F1 ({best_m['f1_macro']:.3f}; "
        f"weighted {best_m['f1_weighted']:.3f}, accuracy {best_m['accuracy']:.3f}). "
        f"Persistence scores macro F1 {persistence['f1_macro']:.3f}, accuracy {persistence['accuracy']:.3f}. "
        + ("Validation picks the same model." if best_val == best else
           f"On validation, {reports[best_val]['model']} ranks first, so the ranking is not stable "
           "across years."),
        "",
        f"Proposal target F1 >= {F1_TARGET}: macro F1 "
        f"{'met' if best_m['f1_macro'] >= F1_TARGET else 'not met'} ({best_m['f1_macro']:.3f}); "
        f"weighted F1 {'met' if bw >= F1_TARGET else 'not met'} "
        f"({bw:.3f}, {reports[best_weighted]['model']}).",
        "",
        "Figures: `figures/model_comparison.png`, `figures/roc_curves.png`, `figures/confusion_<model>.png`.",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    splits = load_splits()
    metadata = load_metadata()
    reports: dict[str, dict] = {"persistence": persistence_report(splits)}
    evaluate.save_report(reports["persistence"], "persistence")
    for name in MODELS:
        path = RESULTS_DIR / f"{name}_metrics.json"
        if path.exists():
            reports[name] = json.loads(path.read_text())
        else:
            print(f"skipping {name}: {path.name} not found (train it first)")
    trained = [n for n in MODELS if n in reports]
    if not trained:
        raise SystemExit("No trained models found. Run the training scripts first.")
    ablations = {
        p.name.removesuffix("_metrics.json"): json.loads(p.read_text())
        for p in RESULTS_DIR.glob("*_metrics.json")
        if p.name.removesuffix("_metrics.json") not in CANONICAL
    }

    ens = ensemble_report(trained, splits, reports)
    if ens is not None:
        reports["ensemble"] = ens
        evaluate.save_report(ens, "ensemble")

    for name, report in reports.items():
        print(evaluate.summary_line(report["model"], report["test"]))
        plot_confusion(name, report)
    plot_comparison(reports)
    plot_roc(reports, targets(splits["test"]))
    out = REPORT_DIR / "comparison_report.md"
    out.write_text(write_markdown(reports, splits, metadata, ablations, load_before()), encoding="utf-8")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
