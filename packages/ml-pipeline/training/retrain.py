# packages/ml-pipeline/training/retrain.py
"""Retrain the drought forecast model, and promote it only if it is better.

    python -m training.retrain                                 # evaluate only (history from Supabase)
    python -m training.retrain --promote                       # replace if better
    python -m training.retrain --promote --record-db           # + model registry
    python -m training.retrain --history csv --input <gee_satellite_observations.csv.gz>   # offline file

This is the one retraining path. The dashboard's Retrain button dispatches
the `ml-training.yml` workflow, the weekly schedule runs the same workflow,
and the workflow runs this module, so the button and the schedule train the
same model, the one the daily forecast serves (CatBoost,
drought_catboost_v2.json). The old XGBoost scripts it used to run trained
a model nothing served.

What happens, in order:

1. Observations: 2016-2023 from the history archive in Supabase
   (gv_history_archive, see history/archive.py; checksums verified) plus the
   live table (2024 onward). --history csv takes the early years from a CSV
   export instead, and --source csv uses the CSV alone.
2. Features and labels are built with the *production model's* fitted
   statistics settings (its fit_state config: clip bounds, SPI and
   climatologies fitted on the same training years). Feature and label
   definitions are therefore identical for the candidate and the production
   model, so their scores on the same rows are directly comparable, and the
   candidate can reuse the production fit_state for serving.
3. Only labelled rows inside the rolling `--window-years` (default 10)
   ending on the run date are kept, after features are built (so lags and
   rolling means at the window's start still see the days before it).
   Rolling split by date, newest last: holdout = the newest `--holdout-days`
   of labelled rows, validation = the `--val-days` before it, training =
   everything earlier. A `horizon_days` embargo separates them, so no
   training label falls inside validation and none inside the holdout.
4. Candidate: CatBoost with the production tree parameters and the TRAINING
   settings (class weighting, iteration cap, early stopping on validation);
   served with DECISION_RULE (blend with today's class). TRAINING and the
   blend weight were chosen by walk-forward validation in
   training/compare_retrain.py, which never reads the holdout.
5. Both models and persistence (today's class) are scored on the holdout
   with the decision rule each would serve. The holdout is newer than
   anything either model was trained or calibrated on.
6. Gate: the candidate is approved only when its served macro F1 on the
   holdout is at least the production model's plus `--min-gain`. A worse
   model is never promoted.
7. With --promote and an approved candidate: the production artifact is
   copied to `drought_catboost_v2.previous.json` (rollback: copy it back),
   and the candidate is written in its place. The run report (JSON) records
   both versions, the data window, all metrics and the decision.

Exit codes: 0 = finished (promoted, or kept the production model because the
candidate was not better: both are correct outcomes); 1 = failed.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from preprocess import fit_state as fs
from preprocess.config import DEFAULT_INPUT, TARGET_COLUMN
from preprocess.load import load_observations
from preprocess.run import feature_columns, run_pipeline
from serving.batch_predict import TARGET
from serving.export_model import ARTIFACT, compact_trees, load_runtime_class, model_version
from training import evaluate

PREVIOUS_ARTIFACT = ARTIFACT.with_name(ARTIFACT.stem + ".previous.json")
EXIT_OK, EXIT_FAILED = 0, 1
MIN_HOLDOUT_ROWS = 5_000

#: Served decision rule for retrained models: blend the model's probabilities
#: with today's observed class. 0.2 was first chosen by rolling-origin
#: validation (train < Y, validate Y, Y = 2021..2023): mean macro F1 0.563 vs
#: 0.552 for the model alone and 0.531 for persistence. Re-checked for the
#: 10-year window on 2026-12-04 with the TRAINING settings below: 0.2 again
#: had the best mean over the three walk-forward validation years (0.5865 vs
#: 0.5849 at 0.3 and 0.5735 at 0). Not tuned on any test period.
DECISION_RULE = {"kind": "persistence_blend", "weight": 0.2, "feature": "drought_class"}

#: How a candidate is trained. Chosen by walk-forward validation in
#: training/compare_retrain.py (never on a holdout); the provenance is recorded
#: in the candidate's report and model card.
#:
#: 2026-12-04, rolling window 2016-12-04..2026-12-04, three yearly validation
#: folds starting 2022-09-25, 2023-09-25 and 2024-09-24 (the holdout from
#: 2025-09-24 was not read). Mean macro F1 at each config's best blend weight:
#: balanced / 3000 its / stop 100: 0.5865 (folds 0.6054, 0.5158, 0.6384)
#: sqrt     / 3000 its / stop 100: 0.5863 (folds 0.6081, 0.5010, 0.6498)
#: balanced / 1000 its / stop 50:  0.5782 (folds 0.5864, 0.5078, 0.6403)
#: Persistence on the same folds: 0.492, 0.472, 0.629. The 1000-iteration cap
#: stopped training before early stopping did (best iteration 998).
TRAINING = {
    "class_weighting": "balanced",  # balanced | sqrt | none
    "iterations": 3000,
    "early_stopping_rounds": 100,
    "selected_by": ("walk-forward validation 2026-12-04: best mean macro F1 over 3 yearly folds "
                    "(0.5865 vs 0.5782 for the previous 1000-iteration settings); holdout not read"),
}


def class_weights(y: np.ndarray, mode: str) -> np.ndarray:
    """Per-row training weight for each class.

    balanced: n / (classes x count), so every class carries the same total
    weight; sqrt: its square root, which still lifts the rare Normal and Severe
    classes but over-predicts them less; none: 1 for every row.
    """
    counts = np.bincount(y, minlength=evaluate.N_CLASSES).astype(float)
    present = counts > 0
    balanced = np.where(present, len(y) / (present.sum() * np.maximum(counts, 1)), 0.0)
    per_class = {"balanced": balanced, "sqrt": np.sqrt(balanced), "none": present.astype(float)}[mode]
    return per_class[y]


class RetrainError(RuntimeError):
    pass


# --------------------------------------------------------------------- data
def load_all_observations(source: str, csv_path: Path, history: str = "csv") -> tuple[pd.DataFrame, dict]:
    """The full observation history and a description of where it came from."""
    if source == "db" and history == "archive":
        from sqlalchemy import create_engine

        from db_utils import load_settings, sync_engine_url
        from history.archive import ArchiveError, current_rows
        from serving.batch_predict import HISTORY_BEFORE, load_db_with_archive_history

        engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
        try:
            obs = load_db_with_archive_history(engine, HISTORY_BEFORE)
        except ArchiveError as exc:
            raise RetrainError(str(exc)) from exc
        shas = [f"{r.year}:{r.content_sha256[:12]}" for r in current_rows(engine, with_payload=False)]
        digest = hashlib.sha256(",".join(shas).encode()).hexdigest()[:16]
        info = {"source": "db", "history_file": "gv_history_archive", "history_sha256_16": digest,
                "history_years": shas}
        return obs, _describe(obs, info)
    if not Path(csv_path).exists():
        raise RetrainError(
            f"history export {csv_path} not found. Retraining needs the 2016-2023 history "
            "(the database keeps 2024 onward only). In CI set the ML_HISTORY_URL secret to "
            "where the export is stored.")
    digest = hashlib.sha256(Path(csv_path).read_bytes()).hexdigest()[:16]
    if source == "db":
        from sqlalchemy import create_engine

        from db_utils import load_settings, sync_engine_url
        from serving.batch_predict import load_db_with_csv_history

        engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
        obs = load_db_with_csv_history(engine, csv_path)
    else:
        obs, _ = load_observations(csv_path, log=lambda _m: None)
    info = {"source": source, "history_file": Path(csv_path).name, "history_sha256_16": digest}
    return obs, _describe(obs, info)


def _describe(obs: pd.DataFrame, info: dict) -> dict:
    return {
        **info,
        "rows": int(len(obs)),
        "districts": int(obs["region_id"].nunique()),
        "first_observation": str(obs["observation_date"].min())[:10],
        "last_observation": str(obs["observation_date"].max())[:10],
    }


def labelled_frame(observations: pd.DataFrame, config) -> pd.DataFrame:
    """Every labelled feature row, built with the production statistics."""
    splits, _ = run_pipeline(observations, config, log=lambda _m: None)
    frame = pd.concat(splits.values(), ignore_index=True)
    frame = frame[frame[TARGET_COLUMN].notna()].sort_values(["observation_date", "region_id"])
    return frame.reset_index(drop=True)


def rolling_window_start(as_of, years: int) -> pd.Timestamp:
    """The first day of the rolling `years`-year window ending on `as_of`."""
    try:
        return pd.Timestamp(as_of.replace(year=as_of.year - years))
    except ValueError:  # 29 February
        return pd.Timestamp(as_of.replace(year=as_of.year - years, day=28))


def within_window(frame: pd.DataFrame, as_of, years: int) -> pd.DataFrame:
    """Labelled rows inside the rolling window.

    Applied after features are built, so the first rows still have their
    trailing inputs (SPI-3, lags, the LST drift window) from before the window;
    only rows whose own date is older are left out of every split.
    """
    if not years:
        return frame
    return frame[frame["observation_date"] >= rolling_window_start(as_of, years)].reset_index(drop=True)


def rolling_split(frame: pd.DataFrame, *, holdout_days: int, val_days: int,
                  horizon_days: int) -> dict[str, pd.DataFrame]:
    """Training / validation / holdout by date, with a horizon embargo between them."""
    dates = frame["observation_date"]
    last = dates.max()
    holdout_start = last - pd.Timedelta(days=holdout_days - 1)
    val_start = holdout_start - pd.Timedelta(days=val_days)
    gap = pd.Timedelta(days=horizon_days)
    parts = {
        "training": frame[dates < val_start - gap],
        "validation": frame[(dates >= val_start) & (dates < holdout_start - gap)],
        "holdout": frame[dates >= holdout_start],
    }
    for name, part in parts.items():
        if part.empty:
            raise RetrainError(f"the {name} window is empty; not enough labelled history")
    return {k: v.reset_index(drop=True) for k, v in parts.items()}


def window(part: pd.DataFrame) -> dict[str, Any]:
    d = part["observation_date"]
    return {"start": str(d.min())[:10], "end": str(d.max())[:10], "rows": int(len(part))}


# ------------------------------------------------------------------ scoring
def artifact_proba(artifact: dict, X: np.ndarray) -> np.ndarray:
    """Raw class probabilities of an exported artifact (vectorised runtime rule)."""
    classes = [int(c) for c in artifact["classes"]]
    k = len(classes)
    totals = np.zeros((len(X), k))
    for t in artifact["trees"]:
        leaf = np.zeros(len(X), dtype=np.int64)
        for depth, (f, b) in enumerate(zip(t["f"], t["b"])):
            v = X[:, f]
            leaf |= ((~np.isnan(v)) & (v > b)).astype(np.int64) << depth
        totals += np.asarray(t["v"], dtype="float64").reshape(-1, k)[leaf]
    raw = artifact["scale"] * totals + np.asarray(artifact["bias"])
    raw -= raw.max(axis=1, keepdims=True)
    p = np.exp(raw)
    p /= p.sum(axis=1, keepdims=True)
    full = np.zeros((len(X), evaluate.N_CLASSES))
    full[:, classes] = p
    return full


def served(artifact: dict, proba: np.ndarray, today: np.ndarray | None = None) -> np.ndarray:
    """The decision rule the backend runtime applies (catboost_runtime.predict_proba)."""
    rule = artifact.get("decision_rule")
    if rule:
        if today is None:
            raise ValueError("persistence_blend needs today's class")
        w = float(rule["weight"])
        known = ~np.isnan(today)
        out = proba.copy()
        idx = np.flatnonzero(known)
        out[idx] *= 1 - w
        out[idx, today[known].round().astype(int)] += w
        return out
    tempered = evaluate.apply_temperature(proba, float(artifact.get("temperature", 1.0)))
    return evaluate.apply_bias(tempered, np.asarray(artifact.get("class_bias", [0.0] * evaluate.N_CLASSES)))


def score(artifact: dict, part: pd.DataFrame) -> dict[str, dict]:
    X = part[artifact["features"]].to_numpy("float64")
    y = part[TARGET_COLUMN].to_numpy().astype(int)
    p = artifact_proba(artifact, X)
    today = part["drought_class"].astype("float64").to_numpy()
    return {"argmax": evaluate.classification_metrics(y, p),
            "served": evaluate.classification_metrics(y, served(artifact, p, today))}


def persistence(part: pd.DataFrame, fallback: int) -> dict:
    y = part[TARGET_COLUMN].to_numpy().astype(int)
    today = part["drought_class"].astype("float64").fillna(fallback).to_numpy().astype(int)
    return evaluate.classification_metrics(y, np.eye(evaluate.N_CLASSES)[today])


def served_labels(artifact: dict, part: pd.DataFrame) -> np.ndarray:
    """Predicted class index per row, under the artifact's served rule."""
    X = part[artifact["features"]].to_numpy("float64")
    today = part["drought_class"].astype("float64").to_numpy()
    return served(artifact, artifact_proba(artifact, X), today).argmax(axis=1)


def persistence_labels(part: pd.DataFrame, fallback: int) -> np.ndarray:
    return part["drought_class"].astype("float64").fillna(fallback).to_numpy().astype(int)


def per_district(part: pd.DataFrame, predictions: dict[str, np.ndarray]) -> dict:
    """Macro F1 and accuracy per district for each predictor, and who wins where.

    Macro F1 per district is over the classes that occur in that district's
    holdout rows, as for the overall score.
    """
    from sklearn.metrics import f1_score

    y = part[TARGET_COLUMN].to_numpy().astype(int)
    regions = part["region_id"].astype(str).to_numpy()
    districts = part["district"].astype(str).to_numpy() if "district" in part else regions
    rows = {}
    for region in sorted(set(regions)):
        m = regions == region
        yt = y[m]
        present = np.unique(yt)
        entry = {"district": str(districts[m][0]), "n": int(m.sum()), "classes": [int(c) for c in present]}
        for name, pred in predictions.items():
            entry[name] = {"f1_macro": round(float(f1_score(yt, pred[m], labels=present, average="macro",
                                                             zero_division=0)), 4),
                           "accuracy": round(float((pred[m] == yt).mean()), 4)}
        rows[region] = entry
    names = list(predictions)
    summary = {}
    if len(names) >= 2:
        a, b = names[0], names[1]
        diffs = [r[a]["f1_macro"] - r[b]["f1_macro"] for r in rows.values()]
        summary = {f"{a}_better": int(sum(d > 0 for d in diffs)), f"{b}_better": int(sum(d < 0 for d in diffs)),
                   "tied": int(sum(d == 0 for d in diffs)),
                   f"median_{a}_minus_{b}": round(float(np.median(diffs)), 4) if diffs else None}
    return {"summary": summary, "districts": rows}


def detail(m: dict) -> dict:
    """Per-class precision/recall/F1, confusion matrix (rows = actual), for the report."""
    return {"per_class": m["per_class"], "confusion_matrix": m["confusion_matrix"],
            "labels_in_macro": m["labels_in_macro"]}


def brief(m: dict) -> dict:
    return {k: round(float(m[k]), 4) for k in ("accuracy", "f1_macro", "f1_weighted",
                                                  "precision_macro", "recall_macro")}


# ----------------------------------------------------------------- training
def train_candidate(parts: dict[str, pd.DataFrame], features: list[str], seed: int, workdir: Path):
    from catboost import CatBoostClassifier, Pool

    from models.catboost_model import PARAMS

    tr, va = parts["training"], parts["validation"]
    y_tr = tr[TARGET_COLUMN].to_numpy().astype(int)
    y_va = va[TARGET_COLUMN].to_numpy().astype(int)
    present = np.bincount(y_tr, minlength=evaluate.N_CLASSES) > 0
    weights = class_weights(y_tr, TRAINING["class_weighting"])
    params = {**PARAMS, "iterations": TRAINING["iterations"],
              "early_stopping_rounds": TRAINING["early_stopping_rounds"]}
    model = CatBoostClassifier(**params, random_seed=seed, verbose=200, train_dir=str(workdir / "catboost_info"))
    # The eval set only drives early stopping; CatBoost refuses classes it
    # never trained on, so those (rare) validation rows are left out of it.
    known = np.isin(y_va, np.flatnonzero(present))
    model.fit(Pool(tr[features], y_tr, weight=weights), eval_set=Pool(va[features][known], y_va[known]))
    return model


def export_candidate(model, features: list[str], production: dict, parts, retrain_info: dict) -> dict:
    """Artifact for the candidate: same format, features and fit_state as production."""
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "model.json"
        model.save_model(str(path), format="json")
        trees, scale, bias = compact_trees(json.loads(path.read_text()))
    artifact = {
        "format": "catboost-oblivious-v1",
        "model_version": model_version(features, trees),
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "features": features,
        "classes": [int(c) for c in model.classes_],
        "scale": scale,
        "bias": bias,
        "temperature": 1.0,
        "class_bias": [0.0] * evaluate.N_CLASSES,
        "decision_rule": dict(DECISION_RULE),
        "horizon_days": int(production["horizon_days"]),
        "trees": trees,
    }
    artifact["model_version"] = model_version(features, trees, artifact["decision_rule"])

    # The backend runtime must reproduce CatBoost exactly, or nothing is written.
    Runtime = load_runtime_class()
    runtime = Runtime(artifact)
    sample = parts["holdout"].sample(n=min(2000, len(parts["holdout"])), random_state=0)
    X = sample[features].to_numpy("float64")
    expected = evaluate.pad_proba(model.predict_proba(X), np.asarray(model.classes_).astype(int))
    got = np.array([runtime.predict_proba_raw([None if np.isnan(v) else float(v) for v in row]) for row in X])
    err = float(np.abs(got - expected).max())
    if err > 1e-6:
        raise RetrainError(f"backend runtime does not reproduce the candidate (max error {err:.2e})")
    retrain_info["runtime_parity_max_error"] = err
    artifact["fit_state"] = production["fit_state"]
    return artifact


def card(artifact: dict, results: dict, retrain_info: dict, seed: int, best_iteration: int) -> dict:
    cand = results["candidate"]
    return {
        "model": "CatBoost",
        "task": f"drought class {artifact['horizon_days']} days ahead per district "
                "(0 Normal, 1 Watch, 2 Moderate, 3 Severe, 4 Extreme)",
        "label": "Module 9.2 Drought Score = 0.4 NDVI + 0.4 SPI-3 + 0.2 LST anomaly (backend scaling)",
        "lst_drift_correction": True,
        "training_period": {k: f"{w['start']} .. {w['end']}" for k, w in retrain_info["windows"].items()},
        "kept_seed": seed,
        "best_iteration": best_iteration,
        "metrics": {
            "validation": brief(results["candidate_validation"]),
            "test_argmax": brief(cand["argmax"]),
            "test_served": brief(cand["served"]),
            "test_persistence": brief(results["persistence"]),
            "decision_rule": artifact["decision_rule"],
        },
        "retrain": retrain_info,
        "notes": [
            "Trained by training/retrain.py. 'test' here is the rolling holdout "
            f"{retrain_info['windows']['holdout']['start']}..{retrain_info['windows']['holdout']['end']}, "
            "newer than every training and calibration row; the decision rule was fitted on validation only.",
            f"Compared with {retrain_info['production_version']} on that holdout: served macro F1 "
            f"{cand['served']['f1_macro']:.4f} vs {results['production']['served']['f1_macro']:.4f} "
            f"(persistence {results['persistence']['f1_macro']:.4f}).",
        ],
    }


# --------------------------------------------------------------- registry
def record_registry(artifact: dict, decision: str, report: dict) -> None:
    """Write the candidate to gv_model_versions as 'candidate' or 'rejected'.

    Promotion to 'active' is done by the daily forecast job when it serves the
    new artifact (serving/batch_predict.upsert_model_version), so 'active'
    always means "the model whose forecasts are being written".
    """
    from sqlalchemy import create_engine, text

    from db_utils import load_settings, sync_engine_url

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    served_m = report["results"]["candidate"]["served"]
    windows = report["retrain"]["windows"]
    with engine.begin() as conn:
        conn.execute(text("""
            INSERT INTO gv_model_versions (model_version, model_type, target, trained_at, training_start,
                training_end, features, hyperparameters, f1_score, precision_score, recall_score,
                validation_metrics, status, notes, created_at)
            VALUES (:v, 'catboost', :target, :at, :t_start, :t_end, CAST(:features AS JSONB),
                CAST(:hyper AS JSONB), :f1, :prec, :rec, CAST(:vm AS JSONB), :status, :notes, now())
            ON CONFLICT (model_version) DO UPDATE SET
                validation_metrics = EXCLUDED.validation_metrics, notes = EXCLUDED.notes,
                status = CASE WHEN gv_model_versions.status IN ('active', 'retired')
                              THEN gv_model_versions.status ELSE EXCLUDED.status END
        """), {
            "v": artifact["model_version"], "target": TARGET, "at": artifact["exported_at"],
            "t_start": windows["training"]["start"], "t_end": windows["training"]["end"],
            "features": json.dumps({"features": artifact["features"]}),
            "hyper": json.dumps({"decision_rule": artifact.get("decision_rule")}),
            "f1": served_m["f1_macro"], "prec": served_m["precision_macro"], "rec": served_m["recall_macro"],
            "vm": json.dumps(report, default=str), "status": decision,
            "notes": report["decision"]["reason"],
        })


# --------------------------------------------------------------------- main
def decide(results: dict, min_gain: float) -> tuple[bool, str]:
    cand = results["candidate"]["served"]["f1_macro"]
    prod = results["production"]["served"]["f1_macro"]
    pers = results["persistence"]["f1_macro"]
    vs_pers = f"persistence {pers:.4f}"
    if cand >= prod + min_gain:
        return True, (f"candidate served macro F1 {cand:.4f} >= production {prod:.4f} + {min_gain:.4f} "
                      f"on the holdout ({vs_pers})")
    return False, (f"candidate served macro F1 {cand:.4f} < production {prod:.4f} + {min_gain:.4f} "
                   f"on the holdout ({vs_pers}); production model kept")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT, help="2016-2023 history (CSV export)")
    parser.add_argument("--source", choices=("db", "csv"), default="db")
    parser.add_argument("--history", choices=("archive", "csv"), default="archive",
                        help="with --source db: where 2016-2023 comes from (Supabase archive or --input)")
    parser.add_argument("--artifact", type=Path, default=ARTIFACT, help="the production artifact")
    parser.add_argument("--window-years", type=int, default=10,
                        help="train, validate and test on the rolling N years ending today (0 = all history)")
    parser.add_argument("--holdout-days", type=int, default=365)
    parser.add_argument("--val-days", type=int, default=365)
    parser.add_argument("--min-gain", type=float, default=0.0,
                        help="macro F1 the candidate must add over production to be promoted")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--promote", action="store_true", help="replace the production artifact if approved")
    parser.add_argument("--record-db", action="store_true", help="record the candidate in gv_model_versions")
    parser.add_argument("--report", type=Path, default=Path("results") / "retrain" / "retrain_report.json")
    args = parser.parse_args(argv)
    started = time.perf_counter()

    started_at = datetime.now(timezone.utc)

    def finish(status: str, **fields) -> None:
        out = {"status": status, **fields, "seconds": round(time.perf_counter() - started)}
        print("RESULT " + json.dumps(out, default=str), flush=True)
        if args.record_db:
            # Retraining history in Supabase, next to the forecast runs.
            from sqlalchemy import create_engine

            from db_utils import load_settings, sync_engine_url
            from serving import run_log

            try:
                engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
            except Exception as exc:  # noqa: BLE001
                print(f"::warning::retraining run not recorded: {type(exc).__name__}")
                return
            run_log.record(engine, stage=run_log.STAGE_RETRAIN,
                           run_id=run_log.new_run_id(run_log.STAGE_RETRAIN, started_at), result=status,
                           started_at=started_at, details=out,
                           error=fields.get("detail") if status == "failed" else None)

    try:
        production = json.loads(args.artifact.read_text())
        if not isinstance(production.get("fit_state"), dict):
            raise RetrainError(f"{args.artifact.name} has no fit_state; attach one first: "
                               "python -m serving.fit_state_cli --input <history.csv.gz>")
        config = fs.config_from_state(production["fit_state"])
        fs.validate(production["fit_state"], config)
        print(f"production model {production['model_version']}; statistics fitted to {config.fit_end}")

        print("loading observations ...", flush=True)
        observations, data_info = load_all_observations(args.source, args.input, args.history)
        print(f"  {data_info['rows']:,} observations, {data_info['districts']} districts, "
              f"{data_info['first_observation']} .. {data_info['last_observation']}")

        print("building features and labels ...", flush=True)
        frame = labelled_frame(observations, config)
        as_of = datetime.now(timezone.utc).date()
        frame = within_window(frame, as_of, args.window_years)
        features = production["features"]
        missing = sorted(set(features) - set(feature_columns(frame)))
        if missing:
            raise RetrainError(f"feature pipeline no longer produces {missing}")
        parts = rolling_split(frame, holdout_days=args.holdout_days, val_days=args.val_days,
                              horizon_days=int(production["horizon_days"]))
        windows = {k: window(v) for k, v in parts.items()}
        for k, w in windows.items():
            print(f"  {k:<10} {w['start']} .. {w['end']}  {w['rows']:,} rows")
        if windows["holdout"]["rows"] < MIN_HOLDOUT_ROWS:
            raise RetrainError(f"holdout has {windows['holdout']['rows']} rows; at least {MIN_HOLDOUT_ROWS} "
                               "are needed to compare models reliably")

        with tempfile.TemporaryDirectory() as tmp:
            print("training candidate ...", flush=True)
            model = train_candidate(parts, features, args.seed, Path(tmp))
            best_iteration = int(model.get_best_iteration() or model.tree_count_)
            retrain_info = {
                "production_version": production["model_version"],
                "data": data_info,
                "windows": windows,
                "statistics_fit_end": str(config.fit_end),
                "training_settings": dict(TRAINING),
                "rolling_window": {"years": args.window_years, "as_of": str(as_of),
                                   "start": str(rolling_window_start(as_of, args.window_years).date())
                                   if args.window_years else None},
                "min_gain": args.min_gain,
                "trained_at": datetime.now(timezone.utc).isoformat(),
            }
            candidate = export_candidate(model, features, production, parts, retrain_info)

        fallback = int(np.bincount(parts["training"][TARGET_COLUMN].to_numpy().astype(int)).argmax())
        results = {
            "candidate": score(candidate, parts["holdout"]),
            "production": score(production, parts["holdout"]),
            "persistence": persistence(parts["holdout"], fallback),
            "candidate_validation": score(candidate, parts["validation"])["served"],
        }
        approved, reason = decide(results, args.min_gain)
        candidate["card"] = card(candidate, results, retrain_info, args.seed, best_iteration)
        for name in ("candidate", "production"):
            for rule in ("argmax", "served"):
                m = results[name][rule]
                print(f"  holdout {name:<10} {rule:<6} acc {m['accuracy']:.4f}  macro F1 {m['f1_macro']:.4f}")
        print(f"  holdout persistence        acc {results['persistence']['accuracy']:.4f}  "
              f"macro F1 {results['persistence']['f1_macro']:.4f}")
        print(("APPROVED: " if approved else "NOT APPROVED: ") + reason)

        report = {
            "candidate_version": candidate["model_version"],
            "production_version": production["model_version"],
            "retrain": retrain_info,
            "results": {k: ({r: brief(m) for r, m in v.items()} if k in ("candidate", "production")
                            else brief(v)) for k, v in results.items()},
            "decision": {"approved": approved, "reason": reason, "promoted": False},
            "holdout_detail": {
                "classes": list(evaluate.CLASS_NAMES),
                "candidate_served": detail(results["candidate"]["served"]),
                "production_served": detail(results["production"]["served"]),
                "persistence": detail(results["persistence"]),
            },
            "holdout_per_district": per_district(parts["holdout"], {
                "candidate": served_labels(candidate, parts["holdout"]),
                "persistence": persistence_labels(parts["holdout"], fallback),
                "production": served_labels(production, parts["holdout"]),
            }),
        }
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.with_name("candidate_artifact.json").write_text(json.dumps(candidate, separators=(",", ":")))

        if approved and args.promote:
            if candidate["model_version"] == production["model_version"]:
                reason += "; identical to production, nothing to replace"
            else:
                shutil.copyfile(args.artifact, args.artifact.with_name(args.artifact.stem + ".previous.json"))
                args.artifact.write_text(json.dumps(candidate, separators=(",", ":")))
                json.loads(args.artifact.read_text())  # what was written must parse
                report["decision"]["promoted"] = True
                print(f"promoted {candidate['model_version']}; previous model kept at "
                      f"{args.artifact.stem}.previous.json for rollback")
        args.report.write_text(json.dumps(report, indent=1, default=str))
        print(f"report: {args.report}")
        if args.record_db:
            record_registry(candidate, "candidate" if approved else "rejected", report)

        finish("promoted" if report["decision"]["promoted"] else ("approved" if approved else "kept_production"),
               candidate=candidate["model_version"], production=production["model_version"],
               candidate_f1=round(results["candidate"]["served"]["f1_macro"], 4),
               production_f1=round(results["production"]["served"]["f1_macro"], 4),
               persistence_f1=round(results["persistence"]["f1_macro"], 4),
               holdout=windows["holdout"], reason=reason)
        return EXIT_OK
    except (RetrainError, fs.FitStateError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        finish("failed", detail=str(exc))
        return EXIT_FAILED


if __name__ == "__main__":
    raise SystemExit(main())
