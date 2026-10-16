# packages/ml-pipeline/training/diagnose.py
"""Overfitting diagnosis for every trained model, before and after the fixes.

    python -m training.diagnose

For each model (XGBoost, LSTM, GRU) and parameter set (baseline = original
settings, final = regularised + tuned):

1. Train / validation / test metrics side by side (plain argmax), with the
   gaps train - val and train - test. A gap above 0.10 is flagged as
   overfitting. val - test is shown separately: it measures year-to-year
   drift, which is not overfitting.
2. Learning curves: training vs validation loss per boosting round / epoch.
3. Which features drive the fit. XGBoost gain importance, plus permutation
   importance for XGBoost and the LSTM, measured on training rows and on
   validation rows. A feature the model leans on far more in training than
   in validation is memorising, not generalising. The LSTM has no attention
   layer, so permutation (shuffle one feature across samples, all 30 days)
   stands in for "activations".
4. Data-leakage findings (results/after_fix/leakage_audit.json, plus the
   design review below).

Writes results/after_fix/overfitting_diagnosis.md, figures/learning_curves.png,
figures/feature_importance.png and metrics/permutation_importance.json.
"""
from __future__ import annotations

import json

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

from preprocess.sequence import gather_windows  # noqa: E402
from training.compare import GRID, SERIES_COLORS, TEXT, TEXT_2, _style  # noqa: E402
from training.data import (  # noqa: E402
    REPORT_DIR, RESULTS_DIR, TRAINED_DIR, load_metadata, load_sequences, load_splits, targets,
)
from training.evaluate import nll  # noqa: E402

FIG_DIR = REPORT_DIR / "figures"
METRICS_DIR = REPORT_DIR / "metrics"
GAP_THRESHOLD = 0.10
MODELS = {"xgboost": "XGBoost", "lstm": "LSTM", "gru": "GRU"}
PERM_ROWS = 20_000


def load_run(name: str) -> dict | None:
    path = RESULTS_DIR / f"{name}_metrics.json"
    return json.loads(path.read_text()) if path.exists() else None


def gap_row(label: str, set_name: str, r: dict) -> dict:
    tr, va, te = r["training"], r["validation"], r["test_uncalibrated"]
    row = {"model": label, "params": set_name}
    for k in ("f1_macro", "f1_weighted", "accuracy", "log_loss"):
        row[f"train_{k}"], row[f"val_{k}"], row[f"test_{k}"] = tr[k], va[k], te[k]
    row["gap_val_f1_macro"] = tr["f1_macro"] - va["f1_macro"]
    row["gap_test_f1_macro"] = tr["f1_macro"] - te["f1_macro"]
    row["gap_test_f1_weighted"] = tr["f1_weighted"] - te["f1_weighted"]
    row["drift_val_minus_test_f1_macro"] = va["f1_macro"] - te["f1_macro"]
    row["overfitting"] = bool(max(row["gap_test_f1_macro"], row["gap_test_f1_weighted"],
                                  row["gap_val_f1_macro"]) > GAP_THRESHOLD)
    return row


# ------------------------------------------------------------------ figures
def plot_learning_curves(runs: dict[tuple[str, str], dict]) -> None:
    kinds = [k for k in MODELS if any((k, s) in runs for s in ("baseline", "final"))]
    if not kinds:
        return
    fig, axes = plt.subplots(len(kinds), 2, figsize=(10, 3.0 * len(kinds)), dpi=150, squeeze=False)
    for i, kind in enumerate(kinds):
        for j, set_name in enumerate(("baseline", "final")):
            ax = axes[i, j]
            r = runs.get((kind, set_name))
            _style(ax)
            if not r or "learning_curve" not in r:
                ax.text(0.5, 0.5, "not trained", ha="center", va="center", color=TEXT_2, transform=ax.transAxes)
                ax.set_xticks([])
                ax.set_yticks([])
                continue
            lc = r["learning_curve"]
            x = np.arange(1, len(lc["training"]) + 1)
            ax.plot(x, lc["training"], color=SERIES_COLORS[0], linewidth=2, label="Training")
            ax.plot(x, lc["validation"], color=SERIES_COLORS[1], linewidth=2, label="Validation")
            best = (r.get("best_iteration", -1) + 1) if kind == "xgboost" else r.get("best_epoch")
            if best:
                ax.axvline(best, color=TEXT_2, linewidth=1, linestyle=(0, (3, 3)))
                ax.text(best, ax.get_ylim()[1], " kept", color=TEXT_2, fontsize=7, va="top")
            unit = "boosting round" if kind == "xgboost" else "epoch"
            ax.set_xlabel(unit, color=TEXT_2, fontsize=8)
            ax.set_ylabel(lc.get("metric", "loss"), color=TEXT_2, fontsize=8)
            title = f"{MODELS[kind]}: {'original settings' if set_name == 'baseline' else 'regularised + tuned'}"
            ax.set_title(title, loc="left", color=TEXT, fontsize=10)
            ax.legend(frameon=False, fontsize=7, labelcolor=TEXT_2)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "learning_curves.png")
    plt.close(fig)


def _hbar_pair(ax, names, train_vals, val_vals, title):
    y = np.arange(len(names))[::-1]
    h = 0.38
    ax.barh(y + h / 2, train_vals, h * 0.92, color=SERIES_COLORS[0], label="Training rows")
    ax.barh(y - h / 2, val_vals, h * 0.92, color=SERIES_COLORS[1], label="Validation rows")
    ax.set_yticks(y, names, fontsize=7, color=TEXT_2)
    ax.set_title(title, loc="left", color=TEXT, fontsize=10)
    ax.set_xlabel("log-loss increase when shuffled", color=TEXT_2, fontsize=8)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.spines["left"].set_color(GRID)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(length=0, colors=TEXT_2)
    ax.xaxis.grid(True, color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)
    ax.legend(frameon=False, fontsize=7, labelcolor=TEXT_2, loc="lower right")


def plot_feature_importance(xgb_report: dict | None, perm: dict) -> None:
    panels = []
    if xgb_report and xgb_report.get("feature_importance"):
        panels.append("gain")
    panels += [k for k in ("xgboost", "lstm") if k in perm]
    if not panels:
        return
    fig, axes = plt.subplots(1, len(panels), figsize=(5.2 * len(panels), 6), dpi=150, squeeze=False)
    for ax, panel in zip(axes[0], panels):
        if panel == "gain":
            items = list(xgb_report["feature_importance"].items())[:15]
            names = [k for k, _ in items]
            y = np.arange(len(names))[::-1]
            ax.barh(y, [v for _, v in items], 0.7, color=SERIES_COLORS[0])
            ax.set_yticks(y, names, fontsize=7, color=TEXT_2)
            ax.set_title("XGBoost: gain importance (top 15)", loc="left", color=TEXT, fontsize=10)
            ax.set_xlabel("share of total gain", color=TEXT_2, fontsize=8)
            for side in ("top", "right"):
                ax.spines[side].set_visible(False)
            ax.tick_params(length=0, colors=TEXT_2)
            ax.xaxis.grid(True, color=GRID, linewidth=0.8)
            ax.set_axisbelow(True)
        else:
            p = perm[panel]
            top = sorted(p["validation"], key=lambda f: -max(p["validation"][f], p["training"][f]))[:15]
            _hbar_pair(ax, top, [p["training"][f] for f in top], [p["validation"][f] for f in top],
                       f"{MODELS[panel]}: permutation importance")
    fig.tight_layout()
    fig.savefig(FIG_DIR / "feature_importance.png")
    plt.close(fig)


# ---------------------------------------------------- permutation importance
def _perm_scores(predict, X, y, features, rng) -> dict[str, float]:
    base = nll(y, predict(X))
    out = {}
    for i, f in enumerate(features):
        Xp = X.copy()
        perm = rng.permutation(len(Xp))
        if Xp.ndim == 2:
            Xp[:, i] = Xp[perm, i]
        else:
            Xp[:, :, i] = Xp[perm, :, i]
        out[f] = float(nll(y, predict(Xp)) - base)
    return out


def permutation_importance() -> dict:
    rng = np.random.default_rng(0)
    out = {}
    xgb_path = TRAINED_DIR / "xgboost_model.pkl"
    if xgb_path.exists():
        import joblib
        from training.evaluate import pad_proba

        bundle = joblib.load(xgb_path)
        model, feats, classes = bundle["model"], bundle["features"], np.array(bundle["classes"])
        splits = load_splits()
        res = {}
        for split in ("training", "validation"):
            frame = splits[split]
            idx = rng.choice(len(frame), size=min(PERM_ROWS, len(frame)), replace=False)
            X = frame[feats].to_numpy("float32")[idx]
            y = targets(frame)[idx]
            res[split] = _perm_scores(lambda a: pad_proba(model.predict_proba(a), classes), X, y, feats, rng)
        out["xgboost"] = res
        print("permutation importance: XGBoost done")
    lstm_path = TRAINED_DIR / "lstm_model.keras"
    if lstm_path.exists():
        import keras

        import models.losses  # noqa: F401  (registers the focal loss for loading)

        model = keras.saving.load_model(lstm_path)
        seqs = load_sequences()
        res = {}
        for split in ("training", "validation"):
            ends = seqs.ends[split]
            idx = rng.choice(len(ends), size=min(PERM_ROWS, len(ends)), replace=False)
            X = gather_windows(seqs.X_flat, ends[idx], seqs.window)
            y = seqs.targets[split][idx]
            res[split] = _perm_scores(lambda a: model.predict(a, batch_size=2048, verbose=0).astype("float64"),
                                      X, y, seqs.features, rng)
        out["lstm"] = res
        print("permutation importance: LSTM done")
    return out


def overfit_prone(perm: dict, top: int = 5) -> dict[str, list]:
    """Features whose importance on training rows most exceeds their importance
    on validation rows."""
    result = {}
    for model, p in perm.items():
        diffs = {f: p["training"][f] - p["validation"][f] for f in p["training"]}
        result[model] = sorted(diffs.items(), key=lambda kv: -kv[1])[:top]
    return result


# ------------------------------------------------------------------ report
LEAKAGE_REVIEW = [
    ("Rolling means are trailing", "pandas `rolling(w)` with the default `center=False`; no `center=True` anywhere (audited in code)."),
    ("Lag features look backwards", "`shift(+k)` per district on a gap-free daily grid, so lag k = k days earlier."),
    ("SPI-3 uses only past rainfall", "90-day trailing rainfall sum; gamma parameters fitted per district-month on training years only, then frozen."),
    ("MODIS composites are dated when knowable", "16-day / 8-day composites moved to the last day of their window (as-of dating)."),
    ("Target is t+14, features at t", "`target = drought_class.shift(-14)` per district; verified row by row on the saved splits."),
    ("Splits are chronological and purged", "Train 2016-2022, val 2023, test 2024+; rows whose 14-day-ahead label crosses a split end are dropped."),
    ("Fitted statistics use training only", "Clip bounds, SPI gamma, LST climatology, VCI bounds, sequence scaler: fitted on rows up to 2022-12-31."),
    ("Climatology features (fixed in this round)", "`score_clim_*` and `rain_clim_next` for training rows previously averaged in the row's own year, which includes the row's actual future score (its target, ~1% weight). Now leave-one-year-out (`loyo_climatology=True`). Validation/test were never affected."),
    ("Known caveat, not leakage", "SPI and the LST climatology for training rows are fitted on all training years, including the row's own year. This is the standard climatology definition and part of the label itself, so it is kept."),
    ("Operational caveat", "Features assume each product is available on its as-of date. In real time CHIRPS final has a few weeks' latency, so a live system would use CHIRPS-preliminary or shift rainfall features."),
]


def _f(v, d=3):
    return "-" if v is None else f"{v:.{d}f}"


def write_report(rows: list[dict], runs: dict, perm: dict, prone: dict, audit: dict | None) -> str:
    lines = [
        "# Overfitting diagnosis",
        "",
        "Plain-argmax metrics (no post-hoc calibration), so the gaps reflect the model itself. "
        f"**Gap = train − test**; above {GAP_THRESHOLD:.2f} counts as overfitting. "
        "Train − validation is the cleaner overfitting measure, because validation − test also "
        "contains year-to-year drift (2024-26 behaves differently from 2016-23).",
        "",
        "## Train vs validation vs test",
        "",
        "| Model | Params | Train F1 macro | Val F1 macro | Test F1 macro | Train F1 w | Val F1 w | Test F1 w "
        "| Train−Val (macro) | Train−Test (macro) | Train−Test (weighted) | Val−Test (drift) | Verdict |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ]
    for r in rows:
        lines.append(
            f"| {r['model']} | {r['params']} | {_f(r['train_f1_macro'])} | {_f(r['val_f1_macro'])} | "
            f"{_f(r['test_f1_macro'])} | {_f(r['train_f1_weighted'])} | {_f(r['val_f1_weighted'])} | "
            f"{_f(r['test_f1_weighted'])} | {r['gap_val_f1_macro']:+.3f} | {r['gap_test_f1_macro']:+.3f} | "
            f"{r['gap_test_f1_weighted']:+.3f} | {r['drift_val_minus_test_f1_macro']:+.3f} | "
            f"{'**overfitting**' if r['overfitting'] else 'ok'} |")
    lines += ["", "Log-loss (lower is better; class-unweighted):", "",
              "| Model | Params | Train | Val | Test |", "|---|---|---|---|---|"]
    lines += [f"| {r['model']} | {r['params']} | {_f(r['train_log_loss'])} | {_f(r['val_log_loss'])} | "
              f"{_f(r['test_log_loss'])} |" for r in rows]

    lines += ["", "## Learning curves", "", "![learning curves](figures/learning_curves.png)", ""]
    for (kind, set_name), r in runs.items():
        lc = r.get("learning_curve")
        if not lc:
            continue
        tr, va = np.array(lc["training"]), np.array(lc["validation"])
        best = int(np.argmin(va))
        after = va[best:]
        lines.append(
            f"- **{MODELS[kind]} ({set_name})**: {len(va)} {'rounds' if kind == 'xgboost' else 'epochs'}, "
            f"best validation loss {va[best]:.4f} at {best + 1}; training loss then {tr[best]:.4f}"
            + (f", validation loss rose to {after.max():.4f} afterwards (training kept falling to {tr[-1]:.4f})"
               if len(after) > 1 and after.max() > va[best] + 1e-4 else "")
            + ". The kept model is the best-validation point.")

    if perm:
        lines += ["", "## Which features drive the fit", "",
                  "![feature importance](figures/feature_importance.png)", "",
                  f"Permutation importance = increase in log-loss when one feature is shuffled across "
                  f"{PERM_ROWS:,} rows (for the LSTM, the feature is shuffled across samples on all "
                  "30 days). Features whose training importance far exceeds their validation importance "
                  "are the ones the model memorises:", ""]
        for model, items in prone.items():
            lines.append(f"- **{MODELS[model]}**: " + ", ".join(
                f"`{f}` (train {perm[model]['training'][f]:+.4f} vs val {perm[model]['validation'][f]:+.4f})"
                for f, _ in items))
        lines.append("")

    lines += ["## Data leakage", ""]
    if audit:
        lines += ["Automated audit (`python -m training.leakage_audit`):", "",
                  "| Check | Result | Detail |", "|---|---|---|"]
        for c in audit["checks"]:
            detail = {k: v for k, v in c.items() if k not in ("name", "passed", "note")}
            lines.append(f"| {c['name']} | {'PASS' if c['passed'] else '**FAIL**'} | "
                         f"{json.dumps(detail, default=str)[:180]} |")
        lines.append("")
    lines += ["Design review:", "", "| Item | Status |", "|---|---|"]
    lines += [f"| {a} | {b} |" for a, b in LEAKAGE_REVIEW]
    lines.append("")
    return "\n".join(lines)


def main() -> None:
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    METRICS_DIR.mkdir(parents=True, exist_ok=True)
    load_metadata()  # fail early if preprocessing has not run
    runs: dict[tuple[str, str], dict] = {}
    rows = []
    for kind, label in MODELS.items():
        for set_name, name in (("baseline", f"{kind}_baseline"), ("final", kind)):
            r = load_run(name)
            if r and "training" in r:
                runs[(kind, set_name)] = r
                rows.append(gap_row(label, f"{set_name} ({r.get('param_set', '?')})", r))
    if not rows:
        raise SystemExit("No runs with training metrics found. Train the models first.")

    plot_learning_curves(runs)
    perm = permutation_importance()
    (METRICS_DIR / "permutation_importance.json").write_text(json.dumps(perm, indent=2))
    prone = overfit_prone(perm)
    plot_feature_importance(runs.get(("xgboost", "final")) or runs.get(("xgboost", "baseline")), perm)
    audit_path = REPORT_DIR / "leakage_audit.json"
    audit = json.loads(audit_path.read_text()) if audit_path.exists() else None
    (METRICS_DIR / "overfitting_gaps.json").write_text(json.dumps(rows, indent=2))
    out = REPORT_DIR / "overfitting_diagnosis.md"
    out.write_text(write_report(rows, runs, perm, prone, audit), encoding="utf-8")
    for r in rows:
        print(f"{r['model']:<8} {r['params']:<22} train {r['train_f1_macro']:.3f} val {r['val_f1_macro']:.3f} "
              f"test {r['test_f1_macro']:.3f}  gap(train-test) {r['gap_test_f1_macro']:+.3f}  "
              f"{'OVERFITTING' if r['overfitting'] else 'ok'}")
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
