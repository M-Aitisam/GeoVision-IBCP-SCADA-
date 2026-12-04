# packages/ml-pipeline/serving/batch_predict.py
"""Daily batch forecast for every district, stored in the backend's gv_predictions table.

    python -m serving.batch_predict --source db                 # read Supabase, write predictions
    python -m serving.batch_predict --source db --dry-run       # read Supabase, write nothing
    python -m serving.batch_predict --source csv --dry-run      # from combined_exports_v5 (offline)

Steps:
1. Load every usable observation, filtered exactly as preprocess/load.py
   does. With --source db and an artifact that carries a `fit_state`
   (preprocess/fit_state.py), the database alone is enough: the training-
   period statistics come from the artifact, so no file from any one machine
   is needed. An artifact without a fit state falls back to the old route
   (2024 onward from the DB, earlier days from the CSV export) and fails with
   instructions if that export is absent. --source csv reads the export only.
2. Build features with the training pipeline's own stages (live_features.py)
   and take each district's latest day with a computed Drought Score.
3. Predict with the exported model through the backend's pure-Python runtime
   (packages/backend/app/services/ml/catboost_runtime.py). That is the same
   code the API uses, so a stored prediction and a live API call agree.
4. Upsert gv_model_versions (one row for this model) and gv_predictions (one
   row per district per forecast date; re-running a day updates rather than
   duplicates, through uq_prediction_identity). feature_snapshot keeps the
   inputs, probabilities and current class, so every forecast is auditable.
5. Score earlier forecasts whose target date has now been observed
   (actual_class, evaluated_at), so live accuracy can be measured.

A JSON copy of every run is written to results/serving/ either way.
"""
from __future__ import annotations

import argparse
import json
import math
import time
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from preprocess.config import DEFAULT_INPUT, PACKAGE_DIR, SOURCE_TO_COLUMN, PipelineConfig
from preprocess.load import USECOLS, LoadReport, filter_observations, load_observations
from serving.export_model import ARTIFACT, load_runtime_class
from serving import run_log
from serving.live_features import build_feature_frame, latest_rows, observed_classes

TARGET = "drought_class_14d"
CLASS_NAMES = ("Normal", "Watch", "Moderate", "Severe", "Extreme")
OUT_DIR = PACKAGE_DIR / "results" / "serving"


# ------------------------------------------------------------------ loading
def load_from_db(engine) -> pd.DataFrame:
    pairs = ", ".join(f"('{d}', '{m}')" for d, m in SOURCE_TO_COLUMN)
    sql = (f"SELECT {', '.join(USECOLS)} FROM gee_satellite_observations "
           f"WHERE value IS NOT NULL AND (dataset, metric) IN ({pairs})")
    report = LoadReport()
    frames = []
    for chunk in pd.read_sql_query(sql, engine, chunksize=200_000):
        chunk["observation_date"] = pd.to_datetime(chunk["observation_date"]).dt.strftime("%Y-%m-%d")
        chunk["region_id"] = chunk["region_id"].astype(str)
        frames.append(filter_observations(chunk, report))
        print(f"  {report.rows_read:,} rows read", flush=True)
    obs = pd.concat(frames, ignore_index=True)
    for name in ("province", "district", "column"):
        obs[name] = obs[name].astype("category")
    return obs


# The DB table holds only 2024 onward (serving/import_observations.py restored
# that range to fit the free tier). SPI-3, the clip bounds and the climatologies
# are fitted on the training years, so earlier days come from the CSV export.
HISTORY_BEFORE = "2024-01-01"


def load_db_with_csv_history(engine, csv_path: Path, before: str = HISTORY_BEFORE) -> pd.DataFrame:
    history, _ = load_observations(csv_path, log=lambda _m: None)
    return _join_history(engine, history, before, "CSV")


def load_db_with_archive_history(engine, before: str = HISTORY_BEFORE) -> pd.DataFrame:
    """The live table from `before` on, earlier days from gv_history_archive (Supabase)."""
    from history.archive import load_history

    return _join_history(engine, load_history(engine, before), before, "gv_history_archive")


def _join_history(engine, history: pd.DataFrame, before: str, label: str) -> pd.DataFrame:
    cutoff = pd.Timestamp(before)
    recent = load_from_db(engine)
    recent = recent[recent["observation_date"] >= cutoff]
    history = history[history["observation_date"] < cutoff]
    print(f"  loaded {len(recent):,} rows from DB (>= {before}), {len(history):,} rows from {label} (< {before})")
    obs = pd.concat([history, recent], ignore_index=True)
    for name in ("province", "district", "column"):
        obs[name] = obs[name].astype(str).astype("category")
    return obs.sort_values(["region_id", "observation_date"], kind="stable").reset_index(drop=True)


# --------------------------------------------------------------- predicting
def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    if hasattr(v, "item"):
        v = v.item()
    return None if isinstance(v, float) and math.isnan(v) else v


def predict_latest(latest: pd.DataFrame, runtime) -> list[dict]:
    horizon = int(runtime.artifact.get("horizon_days", 14))
    out = []
    for row in latest.to_dict("records"):
        feats = {f: _clean(row.get(f)) for f in runtime.features}
        result = runtime.predict(feats)
        ref = pd.Timestamp(row["observation_date"]).date()
        current = _clean(row.get("drought_class"))
        out.append({
            "region_id": str(row["region_id"]),
            "district": row.get("district"),
            "province": row.get("province"),
            "reference_date": ref.isoformat(),
            "forecast_target_date": (ref + timedelta(days=horizon)).isoformat(),
            "horizon_days": horizon,
            "current_class": None if current is None else CLASS_NAMES[int(current)],
            "current_score": _clean(row.get("drought_score")),
            "predicted_class": result["class_name"],
            "predicted_class_index": result["predicted_class"],
            "confidence": result["confidence"],
            "probabilities": result["probabilities"],
            "features": feats,
            # Score-regression models also give the forecast score itself.
            **{k: result[k] for k in ("forecast_score", "forecast_score_sd") if k in result},
        })
    return out


# ---------------------------------------------------------------- database
def upsert_model_version(conn, runtime) -> None:
    """Record this model as THE active forecast model.

    Exactly one row per target is 'active': the model whose forecasts are
    being written. Any other row still marked active is retired, so the
    registry cannot claim three live models at once (it did before).
    """
    from sqlalchemy import text

    card = runtime.artifact["card"]
    m = card["metrics"]
    state_cfg = (runtime.artifact.get("fit_state") or {}).get("config") or {}
    conn.execute(text("""
        INSERT INTO gv_model_versions (model_version, model_type, target, trained_at, training_start,
            training_end, features, hyperparameters, f1_score, precision_score, recall_score,
            validation_metrics, status, notes, created_at)
        VALUES (:v, 'catboost', :target, :trained_at, :t_start, :t_end, CAST(:features AS JSONB),
            CAST(:hyper AS JSONB), :f1, :prec, :rec, CAST(:vm AS JSONB), 'active', :notes, now())
        ON CONFLICT (model_version) DO UPDATE SET
            features = EXCLUDED.features, hyperparameters = EXCLUDED.hyperparameters,
            f1_score = EXCLUDED.f1_score, precision_score = EXCLUDED.precision_score,
            recall_score = EXCLUDED.recall_score,
            -- A retrained model is registered by training/retrain.py first,
            -- with the gate's decision and the holdout detail per class and
            -- district. Keep that evidence and add the card's keys beside it
            -- (on a shared key, e.g. 'retrain', the recorded value is kept).
            validation_metrics = EXCLUDED.validation_metrics
                || COALESCE(gv_model_versions.validation_metrics, '{}'::jsonb),
            status = 'active', notes = COALESCE(gv_model_versions.notes, EXCLUDED.notes)
    """), {
        "v": runtime.model_version, "target": TARGET,
        "trained_at": runtime.artifact.get("exported_at"),
        "t_start": "2016-01-01", "t_end": state_cfg.get("train_end") or "2022-12-31",
        "features": json.dumps({"features": runtime.features}),
        "hyper": json.dumps({"temperature": runtime.temperature, "class_bias": runtime.class_bias,
                             "decision_rule": runtime.artifact.get("decision_rule"),
                             "best_iteration": card.get("best_iteration"), "seed": card.get("kept_seed")}),
        "f1": m["test_served"]["f1_macro"], "prec": m["test_served"]["precision_macro"],
        "rec": m["test_served"]["recall_macro"], "vm": json.dumps(card, default=str),
        "notes": "; ".join(card.get("notes", [])),
    })
    conn.execute(text("""
        UPDATE gv_model_versions SET status = 'retired'
        WHERE target = :target AND status = 'active' AND model_version <> :v
    """), {"target": TARGET, "v": runtime.model_version})


def upsert_predictions(conn, model_version: str, preds: list[dict]) -> int:
    from sqlalchemy import text

    stmt = text("""
        INSERT INTO gv_predictions (region_id, target, model_version, generated_at, reference_date,
            forecast_target_date, horizon_days, predicted_value, predicted_class, probability,
            confidence, feature_snapshot)
        VALUES (:region_id, :target, :mv, now(), :reference_date, :forecast_target_date, :horizon_days,
            :predicted_value, :predicted_class, :probability, :confidence, CAST(:snapshot AS JSONB))
        ON CONFLICT ON CONSTRAINT uq_prediction_identity DO UPDATE SET
            generated_at = now(), reference_date = EXCLUDED.reference_date,
            predicted_value = EXCLUDED.predicted_value, predicted_class = EXCLUDED.predicted_class,
            probability = EXCLUDED.probability, confidence = EXCLUDED.confidence,
            feature_snapshot = EXCLUDED.feature_snapshot
    """)
    rows = [{
        "region_id": p["region_id"], "target": TARGET, "mv": model_version,
        "reference_date": p["reference_date"], "forecast_target_date": p["forecast_target_date"],
        "horizon_days": p["horizon_days"], "predicted_value": float(p["predicted_class_index"]),
        "predicted_class": p["predicted_class"], "probability": p["confidence"], "confidence": p["confidence"],
        "snapshot": json.dumps({k: p[k] for k in ("district", "province", "current_class", "current_score",
                                                  "probabilities", "features", "forecast_score",
                                                  "forecast_score_sd") if k in p}, default=str),
    } for p in preds]
    conn.execute(stmt, rows)
    return len(rows)


RESCORE_DAYS = 30


def score_past_predictions(conn, truth: pd.DataFrame, model_version: str) -> int:
    """Fill actual_class for stored forecasts whose target date now has a known class.

    The observed class uses the same definition as the training labels (the
    class on the daily grid, with each product carried forward over its
    cadence). Data can arrive late: a MODIS composite dated before the target
    day may be ingested after the day was first scored. So forecasts whose
    target date is within RESCORE_DAYS of the newest observed day are scored
    again on every run, and older ones keep their settled score.
    """
    from sqlalchemy import text

    if truth.empty:
        return 0
    settled_before = (pd.Timestamp(truth["observation_date"].max()) - pd.Timedelta(days=RESCORE_DAYS)).date()
    pending = conn.execute(text("""
        SELECT id, region_id, forecast_target_date, actual_class FROM gv_predictions
        WHERE target = :t AND model_version = :mv
          AND (actual_class IS NULL OR forecast_target_date >= :settled)
    """), {"t": TARGET, "mv": model_version, "settled": settled_before}).all()
    if not pending:
        return 0
    lookup = {(str(r), pd.Timestamp(d).date()): int(c) for r, d, c in
              truth[["region_id", "observation_date", "drought_class"]].itertuples(index=False)}
    updates = []
    for pid, region, target_date, current in pending:
        cls = lookup.get((str(region), target_date))
        if cls is not None and CLASS_NAMES[cls] != current:
            updates.append({"id": pid, "cls": CLASS_NAMES[cls], "val": float(cls)})
    if updates:
        conn.execute(text("""UPDATE gv_predictions SET actual_class = :cls, actual_value = :val,
                             evaluated_at = now() WHERE id = :id"""), updates)
    return len(updates)


def processed_config() -> PipelineConfig:
    """PipelineConfig with the fit/split dates the processed training data used."""
    from datetime import date as _date

    from training.data import load_metadata

    cfg = load_metadata()["config"]
    as_date = lambda v: _date.fromisoformat(v) if v and v != "None" else None  # noqa: E731
    return replace(
        PipelineConfig(),
        train_end=as_date(cfg["train_end"]),
        val_end=as_date(cfg["val_end"]),
        spi_fit_end=as_date(cfg.get("spi_fit_end")),
        use_vci_for_ndvi=bool(cfg.get("use_vci_for_ndvi", False)),
        loyo_climatology=bool(cfg.get("loyo_climatology", True)),
        # A model trained before the drift fix has no key, and was trained
        # on the uncorrected anomaly, so it must be fed that one.
        lst_drift_window_days=int(cfg.get("lst_drift_window_days", 0)),
    )


# --------------------------------------------------------------------- main
#: Postgres advisory-lock key for the daily forecast. A second run (a manual
#: dispatch overlapping the schedule, a local run) waits for nothing: it
#: reports that one is already running and exits non-zero.
LOCK_KEY = 0x6776_7072  # "gvpr"

#: Forecasts whose newest input is older than this are flagged as stale. They
#: are still written (they are the best forecast the stored data allows), but
#: the run says so loudly instead of looking like a fresh success.
STALE_INPUT_DAYS = 21

EXIT_OK, EXIT_FAILED, EXIT_LOCKED = 0, 1, 3


def _with_retry(fn, what: str, attempts: int = 3, base_seconds: float = 5.0):
    """Retry a transient database failure with backoff; re-raise the last one."""
    from sqlalchemy.exc import DBAPIError, OperationalError

    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except (OperationalError, DBAPIError) as exc:
            if attempt == attempts:
                raise
            wait = base_seconds * 2 ** (attempt - 1)
            print(f"  {what} failed ({type(exc).__name__}); retry {attempt}/{attempts - 1} in {wait:.0f}s",
                  flush=True)
            time.sleep(wait)


def _summary(status: str, **fields) -> dict:
    out = {"status": status, **fields}
    print("RESULT " + json.dumps(out, default=str), flush=True)
    return out


def load_observations_for(runtime, args, engine) -> tuple[pd.DataFrame, PipelineConfig, str]:
    """Observations plus the PipelineConfig to build features with, and the route used."""
    from preprocess import fit_state as fs

    state = runtime.artifact.get("fit_state")
    if args.source == "db" and isinstance(state, dict):
        config = fs.config_from_state(state)
        obs = _with_retry(lambda: load_from_db(engine), "loading observations")
        span = (obs["observation_date"].max() - obs["observation_date"].min()).days
        if span < fs.WARMUP_DAYS:
            raise SystemExit(
                f"ERROR: the database holds {span} days of observations; the fit-state route needs "
                f"at least {fs.WARMUP_DAYS} (trailing LST drift window) for exact features")
        return obs, config, "db+fit_state"

    config = processed_config() if args.processed_config else PipelineConfig()
    config = replace(config, horizon_days=int(runtime.artifact.get("horizon_days", 14)))
    if args.source == "db":
        if not Path(args.input).exists():
            raise SystemExit(
                f"ERROR: model {runtime.model_version} has no fit_state, so features need the "
                f"2016-2023 history, and {args.input} does not exist on this machine. Attach the "
                "fit state once, where the history is available: "
                "python -m serving.fit_state_cli --input <gee_satellite_observations.csv.gz>")
        obs = _with_retry(lambda: load_db_with_csv_history(engine, args.input), "loading observations")
        return obs, config, "db+csv_history"
    obs, _ = load_observations(args.input, log=lambda _m: None)
    return obs, config, "csv"


def verify_stored(conn, model_version: str, preds: list[dict], since) -> int:
    """Read back what this run wrote; a mismatch means the run did not land."""
    from sqlalchemy import text

    stored = conn.execute(text("""
        SELECT count(*) FROM gv_predictions
        WHERE target = :t AND model_version = :mv AND generated_at >= :since
    """), {"t": TARGET, "mv": model_version, "since": since}).scalar_one()
    return int(stored)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", choices=("db", "csv"), default="db")
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT,
                        help=f"CSV export: all data with --source csv; days before {HISTORY_BEFORE} with "
                             "--source db when the artifact has no fit_state")
    parser.add_argument("--dry-run", action="store_true", help="Do not write to the database")
    parser.add_argument("--artifact", type=Path, default=ARTIFACT,
                        help="model artifact to serve (default: the production one); with --dry-run, "
                             "checks a candidate on today's data before it is promoted")
    parser.add_argument("--processed-config", action="store_true",
                        help="Build features with the split/fit dates of Data/processed/preprocess_metadata.json "
                             "(only for artifacts without a fit_state)")
    args = parser.parse_args(argv)
    started = time.perf_counter()
    started_at = datetime.now(timezone.utc)
    run_id = run_log.new_run_id(run_log.STAGE_FORECAST, started_at)
    engine = None

    def report(status: str, **fields) -> dict:
        """The RESULT line, and (unless dry run) the run's row in gv_pipeline_stage_runs."""
        out = _summary(status, **fields)
        if engine is not None and not args.dry_run:
            run_log.record(engine, stage=run_log.STAGE_FORECAST, run_id=run_id, result=status,
                           started_at=started_at, details=fields,
                           records_out=fields.get("written") or 0,
                           error=fields.get("detail") if status == "failed" else None)
        return out

    Runtime = load_runtime_class()
    if args.artifact != ARTIFACT and not args.dry_run:
        parser.error("--artifact other than the production artifact is only allowed with --dry-run")
    runtime = Runtime.from_file(args.artifact)
    print(f"model {runtime.model_version}: {len(runtime.trees)} trees, {len(runtime.features)} features, "
          f"fit_state={'yes' if runtime.artifact.get('fit_state') else 'no'}")

    if args.source == "db" or not args.dry_run:
        from sqlalchemy import create_engine

        from db_utils import load_settings, sync_engine_url

        engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)

    lock_conn = None
    if engine is not None and not args.dry_run:
        from sqlalchemy import text

        lock_conn = engine.connect()
        if not lock_conn.execute(text("SELECT pg_try_advisory_lock(:k)"), {"k": LOCK_KEY}).scalar_one():
            lock_conn.close()
            report("locked", detail="another daily forecast run holds the lock; nothing written")
            return EXIT_LOCKED

    try:
        print(f"loading observations from {args.source} ...", flush=True)
        observations, config, route = load_observations_for(runtime, args, engine)
        print(f"  {len(observations):,} usable observations, {observations['region_id'].nunique()} districts "
              f"(route: {route})")

        state = runtime.artifact.get("fit_state") if route == "db+fit_state" else None
        frame = build_feature_frame(observations, config, state=state)
        latest = latest_rows(frame)
        preds = predict_latest(latest, runtime)
        if not preds:
            # No district has a Drought Score. SPI-3 and the climatologies are fitted
            # on rainfall/scores up to fit_end, so the observations must reach back
            # into the training years (SPI needs SPI_MIN_YEARS of them).
            dates = observations["observation_date"]
            print("ERROR: no predictions: no district has a computed drought_score")
            print(f"  observations: {dates.min()} .. {dates.max()}; fit_end {config.fit_end}")
            print(f"  latest rows passed to model: {len(latest)}; expected features: {len(runtime.features)}")
            for col in ("rainfall_mm", "spi_3month", "lst_anomaly", "drought_score"):
                if col in frame:
                    print(f"  {col:<14} non-null {int(frame[col].notna().sum()):,} of {len(frame):,}")
            report("failed", detail="no district has a computed drought_score", route=route)
            return EXIT_FAILED

        newest = max(p["reference_date"] for p in preds)
        oldest = min(p["reference_date"] for p in preds)
        districts = int(observations["region_id"].nunique())
        counts = pd.Series([p["predicted_class"] for p in preds]).value_counts().to_dict()
        print(f"{len(preds)} forecasts for {districts} districts; data as of {oldest} .. {newest}; "
              f"predicted classes {counts}")
        age_days = (datetime.now(timezone.utc).date() - pd.Timestamp(newest).date()).days
        stale = age_days > STALE_INPUT_DAYS
        if stale:
            # GitHub renders this as a warning annotation on the run.
            print(f"::warning::forecast inputs are {age_days} days old (newest observation day {newest}); "
                  "satellite ingestion is behind, so these forecasts describe an old state")
        if len(preds) < districts:
            print(f"::warning::{districts - len(preds)} district(s) have no computable drought score "
                  "and got no forecast")

        OUT_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        snapshot = OUT_DIR / f"predictions_{stamp}.json"
        snapshot.write_text(json.dumps({"model_version": runtime.model_version, "generated_at": stamp,
                                        "route": route, "predictions": preds}, indent=1, default=str))
        print(f"wrote {snapshot}")

        written = scored = None
        if args.dry_run:
            print("dry run: database not written")
        else:
            from sqlalchemy import text

            def write():
                # One transaction: the model row, every forecast and the scoring
                # of past forecasts land together or not at all, so a failure can
                # never leave half a day's forecasts behind.
                with engine.begin() as conn:
                    since = conn.execute(text("SELECT now()")).scalar_one()
                    upsert_model_version(conn, runtime)
                    n = upsert_predictions(conn, runtime.model_version, preds)
                    s = score_past_predictions(conn, observed_classes(frame), runtime.model_version)
                    return n, s, since

            written, scored, since = _with_retry(write, "writing forecasts")
            with engine.connect() as conn:
                stored = verify_stored(conn, runtime.model_version, preds, since)
            if stored != written:
                report("failed", detail=f"wrote {written} forecasts but {stored} are stored",
                         model_version=runtime.model_version)
                return EXIT_FAILED
            print(f"database: {written} predictions upserted and read back, {scored} earlier forecasts "
                  "scored against reality")

        report("stale_inputs" if stale else "ok", model_version=runtime.model_version, route=route,
                 forecasts=len(preds), districts=districts, data_as_of=newest, input_age_days=age_days,
                 written=written, scored=scored, dry_run=args.dry_run,
                 seconds=round(time.perf_counter() - started))
        return EXIT_OK
    except (Exception, SystemExit) as exc:
        # Unexpected failures and SystemExit-with-message both end the run;
        # record them so a broken night shows up in Supabase, then re-raise.
        if not (isinstance(exc, SystemExit) and exc.code in (None, 0, EXIT_OK)):
            report("failed", detail=f"{type(exc).__name__}: {exc}"[:500])
        raise
    finally:
        if lock_conn is not None:
            from sqlalchemy import text

            lock_conn.execute(text("SELECT pg_advisory_unlock(:k)"), {"k": LOCK_KEY})
            lock_conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
