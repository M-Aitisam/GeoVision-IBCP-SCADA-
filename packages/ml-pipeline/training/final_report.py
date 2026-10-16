# packages/ml-pipeline/training/final_report.py
"""Ensemble optimisation, final-model choice, and results/after_fix/final_report.md.

    python -m training.final_report

Ensemble strategies, all built from the members' temperature-scaled
probabilities:

* soft voting, equal weights
* soft voting with weights searched on validation (step 0.1)
* fixed XGBoost + LSTM blends 0.5/0.5, 0.6/0.4, 0.7/0.3, 0.8/0.2
* hard (majority) voting, ties broken by the soft average
* stacking: multinomial logistic regression on the members' log-probabilities

A strategy that is *fitted* on validation (searched weights, stacking) would
score itself on the data it was fitted to. Instead every strategy is scored
with 5-fold out-of-fold estimates on validation, grouped by district (fit on
4/5 of the districts, score the rest). The winner is picked on that score
and only then evaluated on test.

The final model is the one with the best validation macro F1. Single models
use plain argmax on validation (validation only steered early stopping).
Ensembles use their out-of-fold score. A simpler model is preferred when
the difference is inside the seed-to-seed spread.
"""
from __future__ import annotations

import itertools
import json
import time

import numpy as np
from sklearn.metrics import f1_score
from sklearn.model_selection import GroupKFold

from models import ensemble as ens
from preprocess.target import CLASS_NAMES
from training import evaluate
from training.compare import (
    F1_TARGET, FIG_DIR, persistence_report, plot_comparison, plot_confusion, plot_roc,
)
from training.data import (
    REPORT_DIR, RESULTS_DIR, TRAINED_DIR, file_size_mb, load_metadata, load_splits, targets,
)

MODELS = {"xgboost": "XGBoost", "lstm": "LSTM", "gru": "GRU"}
METRICS_DIR = REPORT_DIR / "metrics"
N_FOLDS = 5


def _load(name: str) -> dict | None:
    path = RESULTS_DIR / f"{name}_metrics.json"
    return json.loads(path.read_text()) if path.exists() else None


def _macro(y, pred) -> float:
    return float(f1_score(y, pred, labels=np.unique(y), average="macro", zero_division=0))


def _weighted(y, pred) -> float:
    return float(f1_score(y, pred, labels=np.unique(y), average="weighted", zero_division=0))


# ------------------------------------------------------------- strategies
def _weight_grid(n: int, step: float = 0.1):
    grid = np.round(np.arange(0, 1 + 1e-9, step), 3)
    return [list(c) for c in itertools.product(grid, repeat=n) if abs(sum(c) - 1) < 1e-6]


def _fit_weights(probas, y):
    best, best_f1 = None, -1.0
    for w in _weight_grid(len(probas)):
        f1 = _macro(y, ens.average(probas, w).argmax(1))
        if f1 > best_f1:
            best, best_f1 = w, f1
    return best


def _hard_vote(probas):
    votes = np.stack([p.argmax(1) for p in probas], axis=1)
    counts = np.apply_along_axis(lambda r: np.bincount(r, minlength=evaluate.N_CLASSES), 1, votes)
    soft = ens.average(probas)
    # Ties: among the most-voted classes, take the one with the higher soft probability.
    tied = counts == counts.max(axis=1, keepdims=True)
    return np.where(tied, soft, -1).argmax(1)


def _stack_features(probas):
    return np.concatenate([np.log(np.clip(p, 1e-9, 1)) for p in probas], axis=1)


def _fit_stacker(probas, y):
    return ens.SoftmaxStacker(l2=1.0).fit(_stack_features(probas), y)


def _stack_proba(meta, probas):
    return evaluate.pad_proba(meta.predict_proba(_stack_features(probas)), meta.classes_)


def strategies(members: list[str]) -> dict:
    """name -> (fit(val_probas, y) -> state, predict(state, probas) -> (labels, proba))."""
    out = {
        "soft voting (equal weights)": (lambda P, y: None,
                                        lambda s, P: (ens.average(P).argmax(1), ens.average(P))),
        "soft voting (weights searched on validation)": (
            _fit_weights, lambda w, P: (ens.average(P, w).argmax(1), ens.average(P, w))),
        "hard voting (majority)": (lambda P, y: None, lambda s, P: (_hard_vote(P), ens.average(P))),
        "stacking (logistic regression meta-learner)": (
            _fit_stacker, lambda m, P: (_stack_proba(m, P).argmax(1), _stack_proba(m, P))),
    }
    if "xgboost" in members and "lstm" in members:
        i, j = members.index("xgboost"), members.index("lstm")
        for w in (0.5, 0.6, 0.7, 0.8):
            def predict(_s, P, w=w):
                p = ens.average([P[i], P[j]], [w, 1 - w])
                return p.argmax(1), p
            out[f"XGBoost {w:.1f} + LSTM {1 - w:.1f}"] = (lambda P, y: None, predict)
    return out


def evaluate_strategies(members, val, test, y_val, y_test, groups) -> list[dict]:
    rows = []
    folds = list(GroupKFold(n_splits=N_FOLDS).split(val[0], y_val, groups))
    for name, (fit, predict) in strategies(members).items():
        oof = np.zeros(len(y_val), dtype=int)
        oof_proba = np.zeros((len(y_val), evaluate.N_CLASSES))
        for tr, ho in folds:
            state = fit([p[tr] for p in val], y_val[tr])
            labels, proba = predict(state, [p[ho] for p in val])
            oof[ho], oof_proba[ho] = labels, proba
        state = fit(val, y_val)
        test_labels, test_proba = predict(state, test)
        rows.append({
            "strategy": name,
            "val_oof_f1_macro": _macro(y_val, oof),
            "val_oof_f1_weighted": _weighted(y_val, oof),
            "test_f1_macro": _macro(y_test, test_labels),
            "test_f1_weighted": _weighted(y_test, test_labels),
            "test_accuracy": float((test_labels == y_test).mean()),
            "state": state.tolist() if isinstance(state, np.ndarray) else
                     (state if isinstance(state, list) else None),
            "_val_proba": oof_proba, "_test_proba": test_proba,
        })
    return rows


# ------------------------------------------------------------------ report
def _f(v, d=3):
    return "-" if v is None else f"{v:.{d}f}"


def _pm(summary: dict, key: str) -> str:
    s = summary.get(key)
    return "-" if not s else f"{s['mean']:.3f} ± {s['std']:.3f}"


def main() -> None:
    started = time.perf_counter()
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    METRICS_DIR.mkdir(parents=True, exist_ok=True)
    metadata = load_metadata()
    splits = load_splits()
    y_val, y_test = targets(splits["validation"]), targets(splits["test"])
    groups = splits["validation"]["region_id"].to_numpy()

    reports = {k: r for k in MODELS if (r := _load(k))}
    baselines = {k: r for k in MODELS if (r := _load(f"{k}_baseline"))}
    if not reports:
        raise SystemExit("No final models found. Run the training scripts first.")
    persistence = persistence_report(splits)
    evaluate.save_report(persistence, "persistence")

    # --- ensembles ---------------------------------------------------------
    members = [k for k in MODELS if k in reports]
    ens_rows, chosen_ens = [], None
    if len(members) >= 2:
        val = [evaluate.apply_temperature(evaluate.load_proba(m, "validation"), reports[m]["temperature"])
               for m in members]
        test = [evaluate.apply_temperature(evaluate.load_proba(m, "test"), reports[m]["temperature"])
                for m in members]
        ens_rows = evaluate_strategies(members, val, test, y_val, y_test, groups)
        chosen_ens = max(ens_rows, key=lambda r: r["val_oof_f1_macro"])
        print(f"best ensemble on validation (out-of-fold): {chosen_ens['strategy']} "
              f"{chosen_ens['val_oof_f1_macro']:.4f}")
        results = evaluate.score_splits(
            "ensemble", {"validation": y_val, "test": y_test},
            {"validation": chosen_ens["_val_proba"], "test": chosen_ens["_test_proba"]}, infer_seconds=0.0)
        reports["ensemble"] = evaluate.build_report(
            "Ensemble", results, members=members, strategy=chosen_ens["strategy"],
            state=chosen_ens["state"], training_seconds=0.0,
            note="validation metrics are out-of-fold across districts")
        evaluate.save_report(reports["ensemble"], "ensemble")

    # --- final model choice ------------------------------------------------
    def val_score(name):
        if name == "ensemble":
            return chosen_ens["val_oof_f1_macro"]
        return reports[name]["validation"]["f1_macro"]

    candidates = list(reports)
    best = max(candidates, key=val_score)
    spread = {k: reports[k].get("seed_summary", {}).get("validation_f1_macro", {}).get("std", 0.0)
              for k in MODELS if k in reports}
    tol = max([0.005] + list(spread.values()))
    simpler_order = ["xgboost", "gru", "lstm", "ensemble"]  # cheapest first
    final = next(k for k in simpler_order if k in reports and val_score(k) >= val_score(best) - tol)
    best_dl = max([k for k in ("lstm", "gru") if k in reports], key=val_score, default=None)
    print(f"best on validation: {best}; final (simplest within {tol:.4f}): {final}; best DL: {best_dl}")

    # --- figures -----------------------------------------------------------
    for name, r in reports.items():
        plot_confusion(name, r, filename=f"confusion_matrix_{name}.png")
    plot_roc(reports, y_test)
    plot_comparison({"persistence": persistence, **reports})

    # --- metrics json ------------------------------------------------------
    for split_key, file, src in (("training", "train_metrics.json", "training"),
                                 ("validation", "val_metrics.json", "validation"),
                                 ("test", "test_metrics.json", "test")):
        blob = {name: r.get(src) for name, r in {"persistence": persistence, **reports}.items() if r.get(src)}
        if split_key == "test":
            blob = {name: {"calibrated": r.get("test"), "argmax": r.get("test_uncalibrated")}
                    for name, r in {"persistence": persistence, **reports}.items()}
        (METRICS_DIR / file).write_text(json.dumps(blob, indent=2))
    (METRICS_DIR / "ensemble_strategies.json").write_text(json.dumps(
        [{k: v for k, v in r.items() if not k.startswith("_")} for r in ens_rows], indent=2))

    # --- markdown ----------------------------------------------------------
    best_params = {}
    for k in MODELS:
        p = REPORT_DIR / f"best_params_{k}.json"
        if p.exists():
            best_params[k] = json.loads(p.read_text())
    cv_path = REPORT_DIR / "cv_results.json"
    cv = json.loads(cv_path.read_text()) if cv_path.exists() else None
    gaps_path = METRICS_DIR / "overfitting_gaps.json"
    gaps = json.loads(gaps_path.read_text()) if gaps_path.exists() else []

    L = ["# Final report: drought forecast models (after overfitting fixes)", "",
         f"Task: each district's drought class **14 days ahead** (0 Normal ... 4 Extreme), "
         f"119 districts. Label: backend Drought Score "
         f"({'VCI' if metadata.get('ndvi_component') == 'vci' else 'backend NDVI scaling'}). "
         f"Train 2016-2022 ({len(splits['training']):,} rows), validation 2023 ({len(splits['validation']):,}), "
         f"test 2024-2026 ({len(splits['test']):,}). Test was used only for the final numbers below. "
         "Nothing was tuned or selected on it.", ""]

    L += ["## 1. Summary: train / validation / test and overfitting gap", "",
          "Plain argmax (the model's own predictions). Gap = train − test macro F1; > 0.10 = overfitting.", "",
          "| Model | Params | Train F1 macro | Val F1 macro | Test F1 macro | Test F1 weighted | Gap (train−test) | Gap (train−val) | Verdict |",
          "|---|---|---|---|---|---|---|---|---|"]
    for name, r in {**{f"{k}_baseline": v for k, v in baselines.items()}, **reports}.items():
        if "training" not in r:
            continue
        tr, va, te = r["training"]["f1_macro"], r["validation"]["f1_macro"], r["test_uncalibrated"]["f1_macro"]
        label = r["model"] + (" (original settings)" if name.endswith("_baseline") else " (final)")
        L.append(f"| {label} | {r.get('param_set', '-')} | {tr:.3f} | {va:.3f} | {te:.3f} | "
                 f"{r['test_uncalibrated']['f1_weighted']:.3f} | {tr - te:+.3f} | {tr - va:+.3f} | "
                 f"{'**overfitting**' if max(tr - te, tr - va) > 0.10 else 'ok'} |")
    p_te = persistence["test"]
    L += [f"| Persistence (today's class) | - | {persistence['training']['f1_macro']:.3f} | "
          f"{persistence['validation']['f1_macro']:.3f} | {p_te['f1_macro']:.3f} | {p_te['f1_weighted']:.3f} | - | - | reference |",
          "", "Headline test metrics (with validation-fitted calibration):", "",
          "| Model | Accuracy | F1 macro | F1 weighted | Precision (macro) | Recall (macro) | ROC-AUC (macro) | Inference / 1k rows | Size |",
          "|---|---|---|---|---|---|---|---|---|"]
    for name, r in {"persistence": persistence, **reports}.items():
        m = r["test"]
        infer = m.get("inference_ms_per_1k")
        L.append(f"| {r['model']} | {_f(m['accuracy'])} | {_f(m['f1_macro'])} | {_f(m['f1_weighted'])} | "
                 f"{_f(m['precision_macro'])} | {_f(m['recall_macro'])} | {_f(m['roc_auc_macro'])} | "
                 f"{'-' if not infer else f'{infer:.1f} ms'} | "
                 f"{str(r['model_size_mb']) + ' MB' if r.get('model_size_mb') else '-'} |")

    seeds_rows = [(k, reports[k]["seed_summary"]) for k in MODELS
                  if k in reports and len(reports[k].get("seed_summary", {}).get("seeds", [])) > 1]
    if seeds_rows:
        L += ["", "Across random seeds (mean ± std):", "",
              "| Model | Seeds | Train F1 macro | Val F1 macro | Test F1 macro | Test F1 weighted |",
              "|---|---|---|---|---|---|"]
        L += [f"| {MODELS[k]} | {s['seeds']} | {_pm(s, 'training_f1_macro')} | {_pm(s, 'validation_f1_macro')} | "
              f"{_pm(s, 'test_f1_macro')} | {_pm(s, 'test_f1_weighted')} |" for k, s in seeds_rows]
    if cv:
        L += ["", "Forward-chaining cross-validation (train 2016..Y−1, hold out Y = 2019..2023; "
              "preprocessing refitted per fold):", "",
              "| Model | Train F1 macro | Holdout F1 macro | Holdout F1 weighted | Gap (train−holdout) |",
              "|---|---|---|---|---|"]
        for k, block in cv["folds"].items():
            s = block["summary"]
            label = MODELS.get(k, k.capitalize())
            L.append(f"| {label} | {_pm(s, 'training_f1_macro')} | {_pm(s, 'holdout_f1_macro')} | "
                     f"{_pm(s, 'holdout_f1_weighted')} | {_pm(s, 'gap_f1_macro')} |")

    L += ["", "## 2. Learning curves", "", "![learning curves](figures/learning_curves.png)", "",
          "## 3. Confusion matrices (test)", ""]
    L += [f"![{n}](figures/confusion_matrix_{n}.png)" for n in reports]
    L += ["", "## 4. ROC curves (test, one-vs-rest)", "", "![roc](figures/roc_curves.png)", "",
          "## 5. Feature importance", "", "![features](figures/feature_importance.png)", "",
          "Details and the features that overfit: `overfitting_diagnosis.md`.", "",
          "## 6. Best hyperparameters (Optuna, selected on validation)", ""]
    for k, bp in best_params.items():
        a = bp.get("best_trial_attrs", {})
        L += [f"**{MODELS[k]}**: {bp['n_trials']} trials ({bp.get('n_pruned', 0)} pruned), "
              f"{bp['search_seconds'] / 60:.0f} min. Objective = validation macro F1 minus any "
              f"train−validation gap above 0.10. Best trial: validation macro F1 {_f(a.get('val_f1_macro'), 4)}, "
              f"train {_f(a.get('train_f1_macro'), 4)} (gap {_f(a.get('gap_f1_macro'), 3)}), score "
              f"{bp['best_value']:.4f}; the original settings (trial 0) scored "
              f"{_f(bp.get('first_trial_value'), 4)}.", "",
              "```json", json.dumps(bp["params"], indent=2), "```", ""]

    if ens_rows:
        L += ["## 7. Ensemble optimisation", "",
              f"Members: {', '.join(MODELS[m] for m in members)} (temperature-scaled). Validation scores are "
              f"{N_FOLDS}-fold out-of-fold, grouped by district, so the fitted strategies are not scored "
              "on their own fitting data.", "",
              "| Strategy | Val F1 macro (OOF) | Val F1 weighted (OOF) | Test F1 macro | Test F1 weighted | Test accuracy |",
              "|---|---|---|---|---|---|"]
        for r in sorted(ens_rows, key=lambda r: -r["val_oof_f1_macro"]):
            mark = " **(chosen)**" if r is chosen_ens else ""
            L.append(f"| {r['strategy']}{mark} | {r['val_oof_f1_macro']:.4f} | {r['val_oof_f1_weighted']:.4f} | "
                     f"{r['test_f1_macro']:.4f} | {r['test_f1_weighted']:.4f} | {r['test_accuracy']:.4f} |")
        L.append("")

    fr = reports[final]
    L += ["## 8. Recommendation", "",
          f"- Best validation macro F1: **{reports[best]['model']}** ({val_score(best):.4f}).",
          f"- Deployed model: **{fr['model']}**, the simplest model within {tol:.3f} of the best "
          "(the largest seed-to-seed spread), as the brief asks: prefer simpler models that generalise "
          "as well.",
          f"- Best deep-learning model: **{reports[best_dl]['model']}** (validation macro F1 "
          f"{val_score(best_dl):.4f}; test {reports[best_dl]['test']['f1_macro']:.4f})." if best_dl else "",
          "", f"### Robustness of the deployed model ({fr['model']})", ""]
    rows = [("Train", fr.get("training")), ("Validation", fr.get("validation")),
            ("Test (argmax)", fr.get("test_uncalibrated")), ("Test (calibrated)", fr.get("test"))]
    L += ["| Split | Accuracy | F1 macro | F1 weighted | Precision (macro) | Recall (macro) | ROC-AUC |",
          "|---|---|---|---|---|---|---|"]
    L += [f"| {lab} | {_f(m['accuracy'])} | {_f(m['f1_macro'])} | {_f(m['f1_weighted'])} | "
          f"{_f(m['precision_macro'])} | {_f(m['recall_macro'])} | {_f(m['roc_auc_macro'])} |"
          for lab, m in rows if m]
    present = fr["test"]["labels_in_macro"]
    L += ["", "Per class (test):", "", "| Class | Precision | Recall | F1 | Support |", "|---|---|---|---|---|"]
    L += [f"| {c} | {fr['test']['per_class'][c]['precision']:.3f} | {fr['test']['per_class'][c]['recall']:.3f} | "
          f"{fr['test']['per_class'][c]['f1']:.3f} | {fr['test']['per_class'][c]['support']:,} |" for c in present]
    model_file = TRAINED_DIR / (f"{final}_model.pkl" if final == "xgboost" else f"{final}_model.keras")
    L += ["", f"Inference: {_f(fr['test'].get('inference_ms_per_1k'), 1)} ms per 1,000 rows (CPU). "
          f"Model file: {file_size_mb(model_file) if final != 'ensemble' else 'sum of members'} MB. "
          f"Confusion matrix: `figures/confusion_matrix_{final}.png`.", ""]

    gap_final = [g for g in gaps if g["params"].startswith("final")]
    gap_base = [g for g in gaps if g["params"].startswith("baseline")]
    L += ["## 9. Honest assessment", ""]
    for g in gap_base:
        after = next((x for x in gap_final if x["model"] == g["model"]), None)
        L.append(f"- **{g['model']}**: train−val macro-F1 gap {g['gap_val_f1_macro']:+.3f} with the original "
                 "settings" + (f", {after['gap_val_f1_macro']:+.3f} after regularisation and tuning; "
                               f"train−test {after['gap_test_f1_macro']:+.3f}." if after else "."))
    L += [f"- Persistence (\"same class as today\") scores test macro F1 {p_te['f1_macro']:.3f}. "
          "The test years (2024-26) are unusual: Normal districts stay Normal far more often than in "
          "2016-23. That is drift, not overfitting, and it favours persistence. Validation (2023) does not "
          "show it, so no model trained on earlier years can learn it.",
          f"- The proposal target F1 ≥ {F1_TARGET}: best test macro F1 "
          f"{max(r['test']['f1_macro'] for r in reports.values()):.3f}, best weighted F1 "
          f"{max(r['test']['f1_weighted'] for r in reports.values()):.3f}. Macro F1 is limited by the rare "
          "Normal and Severe classes (~1-2% of rows each) and by scores sitting on the Watch/Moderate "
          "boundary, where a 14-day forecast is close to a coin flip.",
          "- No data leakage was found by the automated audit. One small in-sample leak in the climatology "
          "features (training rows only) was fixed; see `overfitting_diagnosis.md`.", "",
          "## 10. Next steps", "",
          "1. Shorter lead time (7 days) or a 3-class label (Normal/Watch vs Moderate vs Severe+). Both make "
          "the forecast less sensitive to the score-60 boundary.",
          "2. More history: the 2000-2015 MODIS/CHIRPS archive would triple the training years and give the "
          "rare classes more examples.",
          "3. Weather forecasts (e.g. ECMWF 14-day precipitation) as features. The biggest unknown in a "
          "14-day forecast is the rain still to fall.",
          "4. Retrain yearly with a rolling window, and monitor drift (Normal persistence, class shares) to "
          "catch years like 2024-26.",
          "5. Spatial context: neighbouring districts' states (graph or ConvLSTM models).", ""]
    out = REPORT_DIR / "final_report.md"
    out.write_text("\n".join(x for x in L if x is not None), encoding="utf-8")
    print(f"wrote {out} ({time.perf_counter() - started:.0f}s)")


if __name__ == "__main__":
    main()
