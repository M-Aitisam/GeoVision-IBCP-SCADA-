# packages/ml-pipeline/training/train_75_10_15.py
"""XGBoost and CatBoost on a 75 / 10 / 15 split, plus a 14-day forecast.

    cd packages/ml-pipeline
    .venv\\Scripts\\python -m training.train_75_10_15
    .venv\\Scripts\\python -m training.render_75_10_15     # HTML report from the results

What it does, in order:

1. Loads combined_exports_v5 and builds every feature with the training
   pipeline's own stages (serving/live_features.py, identical to
   preprocess/run.py by tests/test_serving.py).
2. Picks the two cut dates so that 75 % of the labelled rows fall before the
   first, 10 % between them and 15 % after. The split is by DATE, never at
   random: neighbouring days of one district are near-copies, so a random
   split would put near-copies of test rows into training. Rows whose
   14-day-ahead label crosses a cut are purged (preprocess/split.py), so the
   realised shares are a fraction of a percent off the targets.
3. Rebuilds the features with every fitted statistic (clip bounds, SPI gamma,
   climatologies) fitted on the new training period only.
4. Trains XGBoost and CatBoost with balanced class weights and early stopping
   on validation. Test is scored once, at the end.
5. Records everything: split sizes, dates and class counts, hyperparameters,
   best iteration, training time, learning curves, accuracy / precision /
   recall / F1 / log-loss / ROC-AUC per split and per class, confusion
   matrices, calibration, feature importance and the persistence baseline.
6. 14-day forecast: for each district the feature rows of the last 14 days
   with data predict the drought class of each of the next 14 days (a row on
   day D-k forecasts day D+14-k), from both models.

Outputs (results/split_75_10_15/, models in models/trained/split_75_10_15/):
    metrics.json        every number above
    forecast_14d.csv    district x day forecast, both models
    figures/*.png       learning curves, confusion matrices, importance, forecast
    report.md           the same results as plain text
"""
from __future__ import annotations

import argparse
import json
import time
from dataclasses import replace
from datetime import datetime, timezone

import numpy as np
import pandas as pd
from catboost import CatBoostClassifier, Pool
from sklearn.metrics import f1_score

from models.catboost_model import PARAMS as CATBOOST_PARAMS
from models.xgboost_model import FIXED as XGB_FIXED, build_xgboost
from preprocess import split as splitting
from preprocess.config import DEFAULT_INPUT, ID_COLUMNS, META_COLUMNS, PACKAGE_DIR, TARGET_COLUMN, PipelineConfig
from preprocess.load import load_observations
from preprocess.target import CLASS_NAMES
from serving.live_features import build_feature_frame
from training import evaluate
from training.params import XGBOOST as XGB_SETS
from training.weights import sample_weights

OUT_DIR = PACKAGE_DIR / "results" / "split_75_10_15"
MODEL_DIR = PACKAGE_DIR / "models" / "trained" / "split_75_10_15"
SPLITS = ("training", "validation", "test")
# `year` only increases, so test years lie outside anything seen in training.
EXCLUDED = set(ID_COLUMNS) | set(META_COLUMNS) | {TARGET_COLUMN, "year"}
MODELS = ("xgboost", "catboost")
LABELS = {"xgboost": "XGBoost", "catboost": "CatBoost"}


def parse_args(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--train-frac", type=float, default=0.75)
    p.add_argument("--val-frac", type=float, default=0.10)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--input", default=str(DEFAULT_INPUT))
    return p.parse_args(argv)


# ------------------------------------------------------------------ split
def cut_dates(frame: pd.DataFrame, train_frac: float, val_frac: float) -> tuple[pd.Timestamp, pd.Timestamp]:
    """Dates at which the cumulative share of labelled rows reaches each fraction."""
    per_day = frame.loc[frame[TARGET_COLUMN].notna(), "observation_date"].value_counts().sort_index()
    share = per_day.cumsum() / per_day.sum()
    train_end = share.index[share.searchsorted(train_frac)]
    val_end = share.index[share.searchsorted(train_frac + val_frac)]
    return train_end, val_end


def split_summary(splits: dict[str, pd.DataFrame]) -> dict:
    total = sum(len(df) for df in splits.values())
    out = splitting.describe(splits)
    for name, df in splits.items():
        out[name]["share"] = len(df) / total
        out[name]["persistence"] = persistence(df)
    return out


def persistence(df: pd.DataFrame) -> dict:
    """'The class in 14 days equals today's class': the baseline to beat."""
    known = df[df["drought_class"].notna()]
    y, pred = known[TARGET_COLUMN].astype(int), known["drought_class"].astype(int)
    present = np.unique(y)
    return {"accuracy": float((y == pred).mean()),
            "f1_macro": float(f1_score(y, pred, labels=present, average="macro", zero_division=0)),
            "f1_weighted": float(f1_score(y, pred, labels=present, average="weighted", zero_division=0))}


# --------------------------------------------------------------- training
def train_xgboost(X, y, w, classes, seed):
    params = dict(XGB_SETS["default"])
    remap = np.full(evaluate.N_CLASSES, -1)
    remap[classes] = np.arange(len(classes))
    model = build_xgboost(params, random_state=seed)
    started = time.perf_counter()
    model.fit(X["training"], remap[y["training"]], sample_weight=w,
              eval_set=[(X["training"], remap[y["training"]]), (X["validation"], remap[y["validation"]])],
              verbose=250)
    seconds = time.perf_counter() - started
    hist = model.evals_result()
    info = {
        "hyperparameters": {**XGB_FIXED, **params, "random_state": seed},
        "best_iteration": int(model.best_iteration),
        "trees_kept": int(model.best_iteration) + 1,
        "trees_fitted": int(model.get_booster().num_boosted_rounds()),
        "training_seconds": seconds,
        "learning_curve": {"metric": "multi-class log-loss",
                           "training": hist["validation_0"]["mlogloss"],
                           "validation": hist["validation_1"]["mlogloss"]},
        "feature_importance": model.feature_importances_.astype(float).tolist(),
        "importance_type": "gain (share of total)",
    }
    model.save_model(MODEL_DIR / "xgboost.json")
    return (lambda Xs: evaluate.pad_proba(model.predict_proba(Xs), classes)), info


def train_catboost(X, y, w, classes, seed):
    model = CatBoostClassifier(**CATBOOST_PARAMS, random_seed=seed, verbose=250)
    started = time.perf_counter()
    model.fit(Pool(X["training"], y["training"], weight=w), eval_set=Pool(X["validation"], y["validation"]))
    seconds = time.perf_counter() - started
    hist = model.get_evals_result()
    imp = model.get_feature_importance()
    info = {
        "hyperparameters": {k: v for k, v in {**CATBOOST_PARAMS, "random_seed": seed}.items()
                            if k not in ("thread_count", "custom_metric")},
        "best_iteration": int(model.get_best_iteration()),
        "trees_kept": int(model.tree_count_),
        "trees_fitted": len(hist["learn"]["MultiClass"]),
        "training_seconds": seconds,
        "learning_curve": {"metric": "multi-class log-loss",
                           "training": [float(v) for v in hist["learn"]["MultiClass"]],
                           "validation": [float(v) for v in hist["validation"]["MultiClass"]],
                           "validation_f1_macro": [float(v) for v in hist["validation"].get("TotalF1:average=Macro", [])]},
        "feature_importance": (imp / imp.sum()).astype(float).tolist(),
        "importance_type": "prediction-value change (share of total)",
    }
    model.save_model(str(MODEL_DIR / "catboost.cbm"))
    # CatBoost's class order is the sorted labels it saw, i.e. `classes`.
    return (lambda Xs: evaluate.pad_proba(model.predict_proba(Xs), classes)), info


def score(predict, X, y) -> tuple[dict, dict]:
    proba, metrics = {}, {}
    for s in SPLITS:
        started = time.perf_counter()
        proba[s] = predict(X[s])
        metrics[s] = evaluate.timed_metrics(y[s], proba[s], time.perf_counter() - started)
    # Temperature scaling fitted on validation; changes confidence, never the predicted class.
    t = evaluate.fit_temperature(proba["validation"], y["validation"])
    cal = evaluate.apply_temperature(proba["test"], t)
    calibration = {
        "temperature": t,
        "test_log_loss_before": evaluate.nll(y["test"], proba["test"]),
        "test_log_loss_after": evaluate.nll(y["test"], cal),
        "test_ece_before": evaluate.expected_calibration_error(y["test"], proba["test"]),
        "test_ece_after": evaluate.expected_calibration_error(y["test"], cal),
    }
    return metrics, {"calibration": calibration, "proba": proba}


# --------------------------------------------------------------- forecast
def forecast(frame: pd.DataFrame, features: list[str], predictors: dict, temperatures: dict, horizon: int) -> pd.DataFrame:
    """Each district's last `horizon` days with data -> the class on each of the next `horizon` days."""
    usable = frame[frame["drought_score"].notna()]
    latest = usable.groupby("region_id")["observation_date"].transform("max")
    rows = usable[usable["observation_date"] > latest - pd.Timedelta(days=horizon)].copy()
    rows["data_as_of"] = latest[rows.index]
    X = rows[features].to_numpy("float32")
    out = pd.DataFrame({
        "region_id": rows["region_id"].astype(str).to_numpy(),
        "district": rows["district"].astype(str).to_numpy(),
        "province": rows["province"].astype(str).to_numpy(),
        "data_as_of": rows["data_as_of"].dt.date.to_numpy(),
        "input_date": rows["observation_date"].dt.date.to_numpy(),
        "forecast_date": (rows["observation_date"] + pd.Timedelta(days=horizon)).dt.date.to_numpy(),
        "current_class": [CLASS_NAMES[int(c)] if pd.notna(c) else None for c in rows["drought_class"]],
        "current_score": rows["drought_score"].round(4).to_numpy(),
    })
    out["day_ahead"] = (pd.to_datetime(out["forecast_date"]) - pd.to_datetime(out["data_as_of"])).dt.days
    for name, predict in predictors.items():
        p = evaluate.apply_temperature(predict(X), temperatures[name])
        out[f"{name}_class"] = [CLASS_NAMES[i] for i in p.argmax(axis=1)]
        out[f"{name}_confidence"] = p.max(axis=1).round(4)
        for i, c in enumerate(CLASS_NAMES):
            if p[:, i].any():  # skip a class the model never learned (Extreme)
                out[f"{name}_p_{c.lower()}"] = p[:, i].round(4)
    out["models_agree"] = out["xgboost_class"] == out["catboost_class"]
    return out.sort_values(["province", "district", "forecast_date"]).reset_index(drop=True)


# ----------------------------------------------------------------- figures
def figures(result: dict, features: list[str], fc: pd.DataFrame) -> list[str]:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig_dir = OUT_DIR / "figures"
    fig_dir.mkdir(parents=True, exist_ok=True)
    present = [i for i, c in enumerate(CLASS_NAMES) if c in result["classes_present"]]
    names = [CLASS_NAMES[i] for i in present]
    colors = {"xgboost": "#2a6fdb", "catboost": "#d9822b"}
    written = []

    fig, axes = plt.subplots(1, 2, figsize=(11, 4))
    for ax, m in zip(axes, MODELS):
        lc = result["models"][m]["learning_curve"]
        ax.plot(lc["training"], color=colors[m], lw=2, label="training")
        ax.plot(lc["validation"], color=colors[m], lw=2, ls="--", label="validation")
        ax.axvline(result["models"][m]["best_iteration"], color="#888", lw=1, ls=":", label="best iteration")
        ax.set(title=f"{LABELS[m]}: learning curve", xlabel="boosting round", ylabel="log-loss")
        ax.legend(frameon=False)
        ax.spines[["top", "right"]].set_visible(False)
    fig.tight_layout(); fig.savefig(fig_dir / "learning_curves.png", dpi=150); plt.close(fig)
    written.append("figures/learning_curves.png")

    fig, axes = plt.subplots(1, 2, figsize=(11, 4.6))
    for ax, m in zip(axes, MODELS):
        cm = np.array(result["models"][m]["metrics"]["test"]["confusion_matrix"])[np.ix_(present, present)]
        rate = cm / np.maximum(cm.sum(axis=1, keepdims=True), 1)
        ax.imshow(rate, cmap="Blues", vmin=0, vmax=1)
        for i in range(len(present)):
            for j in range(len(present)):
                ax.text(j, i, f"{cm[i, j]:,}\n{rate[i, j]:.0%}", ha="center", va="center", fontsize=8,
                        color="white" if rate[i, j] > 0.55 else "#222")
        ax.set(xticks=range(len(names)), yticks=range(len(names)), xticklabels=names, yticklabels=names,
               xlabel="predicted", ylabel="actual", title=f"{LABELS[m]}: test confusion matrix")
    fig.tight_layout(); fig.savefig(fig_dir / "confusion_matrices.png", dpi=150); plt.close(fig)
    written.append("figures/confusion_matrices.png")

    fig, axes = plt.subplots(1, 2, figsize=(12, 5))
    for ax, m in zip(axes, MODELS):
        top = sorted(zip(features, result["models"][m]["feature_importance"]), key=lambda kv: -kv[1])[:15][::-1]
        ax.barh([k for k, _ in top], [v for _, v in top], color=colors[m])
        ax.set(title=f"{LABELS[m]}: top 15 features", xlabel="share of importance")
        ax.spines[["top", "right"]].set_visible(False)
    fig.tight_layout(); fig.savefig(fig_dir / "feature_importance.png", dpi=150); plt.close(fig)
    written.append("figures/feature_importance.png")

    fig, axes = plt.subplots(1, 2, figsize=(12, 4), sharey=True)
    sev = {"Normal": "#4c9a5f", "Watch": "#e3c440", "Moderate": "#e88a2e", "Severe": "#c8402f", "Extreme": "#7a1f2b"}
    for ax, m in zip(axes, MODELS):
        counts = fc.groupby(["day_ahead", f"{m}_class"]).size().unstack(fill_value=0)
        bottom = np.zeros(len(counts))
        for c in CLASS_NAMES:
            if c in counts:
                ax.bar(counts.index, counts[c], bottom=bottom, color=sev[c], label=c, edgecolor="white", lw=0.5)
                bottom += counts[c].to_numpy()
        ax.set(title=f"{LABELS[m]}: districts by forecast class", xlabel="days ahead of latest data",
               ylabel="districts", xticks=range(1, 15))
        ax.spines[["top", "right"]].set_visible(False)
    axes[1].legend(frameon=False, bbox_to_anchor=(1.0, 1.0))
    fig.tight_layout(); fig.savefig(fig_dir / "forecast_14d.png", dpi=150); plt.close(fig)
    written.append("figures/forecast_14d.png")
    return written


# ------------------------------------------------------------------ report
def markdown(result: dict, fc: pd.DataFrame) -> str:
    s, ms = result["split"], result["models"]
    lines = [
        "# XGBoost and CatBoost, 75 / 10 / 15 chronological split",
        "",
        f"Generated {result['generated_at'][:16]} UTC by `python -m training.train_75_10_15`. "
        f"Target: drought class {result['horizon_days']} days ahead "
        "(0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme).",
        "",
        "## Data split",
        "",
        "| Split | Rows | Share | Dates | Normal | Watch | Moderate | Severe | Extreme |",
        "|---|---:|---:|---|---:|---:|---:|---:|---:|",
    ]
    for name in SPLITS:
        d = s[name]
        cc = d["class_counts"]
        lines.append(f"| {name} | {d['rows']:,} | {d['share']:.1%} | {d['start']} to {d['end']} | "
                     + " | ".join(f"{cc[c]:,}" for c in CLASS_NAMES) + " |")
    lines += ["", f"{result['features']['count']} input features, {s['training']['regions']} districts. "
              f"Purged at the cuts (label crosses the boundary): {result['purged_rows']:,} rows.", "",
              "## Results", "",
              "| Model | Split | Accuracy | Precision (macro) | Recall (macro) | F1 macro | F1 weighted | Log-loss | ROC-AUC |",
              "|---|---|---:|---:|---:|---:|---:|---:|---:|"]
    for m in MODELS:
        for name in SPLITS:
            x = ms[m]["metrics"][name]
            lines.append(f"| {LABELS[m]} | {name} | {x['accuracy']:.4f} | {x['precision_macro']:.4f} | "
                         f"{x['recall_macro']:.4f} | {x['f1_macro']:.4f} | {x['f1_weighted']:.4f} | "
                         f"{x['log_loss']:.4f} | {x['roc_auc_macro']:.4f} |")
    for name in SPLITS:
        p = s[name]["persistence"]
        lines.append(f"| Persistence baseline | {name} | {p['accuracy']:.4f} | | | {p['f1_macro']:.4f} | "
                     f"{p['f1_weighted']:.4f} | | |")
    lines += ["", "## Training details", "",
              "| | XGBoost | CatBoost |", "|---|---:|---:|"]
    rows = [("Best iteration", "best_iteration", "{}"), ("Trees kept", "trees_kept", "{}"),
            ("Training time (s)", "training_seconds", "{:.1f}")]
    for label, key, fmt in rows:
        lines.append(f"| {label} | " + " | ".join(fmt.format(ms[m][key]) for m in MODELS) + " |")
    lines.append("| Overfitting gap (train − val F1 macro) | "
                 + " | ".join(f"{ms[m]['overfitting_gap']:.4f}" for m in MODELS) + " |")
    lines.append("| Temperature (fitted on validation) | "
                 + " | ".join(f"{ms[m]['calibration']['temperature']:.3f}" for m in MODELS) + " |")
    lines.append("| Test ECE before → after | "
                 + " | ".join(f"{ms[m]['calibration']['test_ece_before']:.4f} → {ms[m]['calibration']['test_ece_after']:.4f}"
                              for m in MODELS) + " |")
    for m in MODELS:
        lines += ["", f"**{LABELS[m]} hyperparameters:** "
                  + ", ".join(f"`{k}={v}`" for k, v in ms[m]["hyperparameters"].items())]
    f = result["forecast"]
    lines += ["", "## 14-day forecast", "",
              f"{f['districts']} districts. Data as of {f['data_as_of_min']}"
              + (f" to {f['data_as_of_max']}" if f["data_as_of_max"] != f["data_as_of_min"] else "")
              + f"; forecast covers {f['first_date']} to {f['last_date']}. "
              f"The two models agree on {f['agreement']:.1%} of district-days. Full table: `forecast_14d.csv`.", "",
              "| Class | XGBoost (day 14) | CatBoost (day 14) |", "|---|---:|---:|"]
    for c in CLASS_NAMES:
        lines.append(f"| {c} | {f['day14_counts']['xgboost'].get(c, 0)} | {f['day14_counts']['catboost'].get(c, 0)} |")
    lines += ["", "Figures: " + ", ".join(f"`{p}`" for p in result["figures"]), ""]
    return "\n".join(lines)


# -------------------------------------------------------------------- main
def main(argv=None) -> None:
    args = parse_args(argv)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    started = time.perf_counter()

    print("1/6 loading observations", flush=True)
    obs, _ = load_observations(args.input)

    print("2/6 choosing cut dates for "
          f"{args.train_frac:.0%} / {args.val_frac:.0%} / {1 - args.train_frac - args.val_frac:.0%}", flush=True)
    base = PipelineConfig()
    # Cut dates depend only on which rows carry a label; a first pass with the
    # default fit period is enough to count them.
    train_end, val_end = cut_dates(build_feature_frame(obs, base), args.train_frac, args.val_frac)
    config = replace(base, train_end=train_end.date(), val_end=val_end.date())
    print(f"  training <= {config.train_end}, validation <= {config.val_end}, test after", flush=True)

    print("3/6 building features (statistics fitted on the new training period)", flush=True)
    frame = build_feature_frame(obs, config)
    splits = splitting.split_by_date(frame, train_end=config.train_end, val_end=config.val_end,
                                     horizon_days=config.horizon_days)
    summary = split_summary(splits)
    labelled = int(frame[TARGET_COLUMN].notna().sum())
    for name in SPLITS:
        d = summary[name]
        print(f"  {name:<10} {d['rows']:>8,} rows ({d['share']:.1%})  {d['start']} .. {d['end']}", flush=True)

    features = [c for c in frame.columns if c not in EXCLUDED]
    X = {s: df[features].to_numpy("float32") for s, df in splits.items()}
    y = {s: df[TARGET_COLUMN].to_numpy().astype(int) for s, df in splits.items()}
    classes = np.unique(y["training"])
    for s in ("validation", "test"):
        unseen = set(np.unique(y[s])) - set(classes)
        if unseen:
            raise SystemExit(f"{s} holds classes never seen in training: {unseen}")
    w, cw = sample_weights(y["training"], splits["training"]["observation_date"], class_weight="balanced",
                           tau_years=None, reference=pd.Timestamp(config.train_end))

    result = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "command": "python -m training.train_75_10_15",
        "input": str(args.input),
        "horizon_days": config.horizon_days,
        "target_fractions": {"training": args.train_frac, "validation": args.val_frac,
                             "test": round(1 - args.train_frac - args.val_frac, 4)},
        "cut_dates": {"train_end": str(config.train_end), "val_end": str(config.val_end)},
        "split": summary,
        "labelled_rows": labelled,
        "purged_rows": labelled - sum(summary[s]["rows"] for s in SPLITS),
        "classes_present": [CLASS_NAMES[c] for c in sorted(set().union(*(np.unique(v) for v in y.values())))],
        "class_weights": {CLASS_NAMES[k]: v for k, v in cw.items()},
        "features": {"count": len(features), "names": features},
        "models": {},
    }

    predictors, temps, probas = {}, {}, {}
    for i, (m, trainer) in enumerate((("xgboost", train_xgboost), ("catboost", train_catboost)), start=4):
        print(f"\n{i}/6 training {LABELS[m]}", flush=True)
        predict, info = trainer(X, y, w, classes, args.seed)
        metrics, extra = score(predict, X, y)
        info["metrics"] = metrics
        info["calibration"] = extra["calibration"]
        info["overfitting_gap"] = metrics["training"]["f1_macro"] - metrics["validation"]["f1_macro"]
        info["feature_importance_top15"] = dict(sorted(zip(features, info["feature_importance"]),
                                                       key=lambda kv: -kv[1])[:15])
        result["models"][m] = info
        predictors[m], temps[m], probas[m] = predict, extra["calibration"]["temperature"], extra["proba"]
        for s in SPLITS:
            x = metrics[s]
            print(f"  {s:<10} acc {x['accuracy']:.4f}  F1 macro {x['f1_macro']:.4f}  "
                  f"F1 weighted {x['f1_weighted']:.4f}  log-loss {x['log_loss']:.4f}", flush=True)

    # Average of the two calibrated models, as a reference point.
    avg = {s: (evaluate.apply_temperature(probas["xgboost"][s], temps["xgboost"])
               + evaluate.apply_temperature(probas["catboost"][s], temps["catboost"])) / 2 for s in SPLITS}
    result["average_of_both"] = {s: evaluate.classification_metrics(y[s], avg[s]) for s in SPLITS}

    print("\n6/6 14-day forecast", flush=True)
    fc = forecast(frame, features, predictors, temps, config.horizon_days)
    fc.to_csv(OUT_DIR / "forecast_14d.csv", index=False)
    last = fc[fc["day_ahead"] == fc["day_ahead"].max()]
    result["forecast"] = {
        "districts": int(fc["region_id"].nunique()),
        "rows": int(len(fc)),
        "data_as_of_min": str(fc["data_as_of"].min()),
        "data_as_of_max": str(fc["data_as_of"].max()),
        "first_date": str(fc["forecast_date"].min()),
        "last_date": str(fc["forecast_date"].max()),
        "agreement": float(fc["models_agree"].mean()),
        "day14_counts": {m: last[f"{m}_class"].value_counts().to_dict() for m in MODELS},
        "by_day": {m: fc.groupby("day_ahead")[f"{m}_class"].value_counts().unstack(fill_value=0)
                     .reindex(columns=list(CLASS_NAMES), fill_value=0).astype(int).to_dict("index")
                   for m in MODELS},
    }
    result["figures"] = figures(result, features, fc)
    result["runtime_seconds"] = time.perf_counter() - started

    (OUT_DIR / "metrics.json").write_text(json.dumps(result, indent=2, default=str))
    (OUT_DIR / "report.md").write_text(markdown(result, fc), encoding="utf-8")
    print(f"\nwrote {OUT_DIR / 'metrics.json'}, report.md, forecast_14d.csv, figures/ "
          f"and models in {MODEL_DIR} ({result['runtime_seconds']:.0f}s)", flush=True)


if __name__ == "__main__":
    main()
