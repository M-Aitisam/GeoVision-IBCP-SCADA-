"""Step 5: publish the land-level drought results to Supabase.

Reads the outputs of drought_map.py / drought_train.py and writes:
  gv_drought_wheat_district            every district x harvest year
  gv_drought_wheat_squares             1 km squares, latest harvest year only
  gv_drought_kharif_condition_district every district x year (condition only)
and registers the wheat model in gv_model_versions with status 'registered'
(NOT 'active': the app keeps serving its current model until someone
switches deliberately).

Re-running replaces only this model / method version's rows. The connection
string comes from db_utils (DATABASE_URL in the environment or .env) and is
never printed.

    python -m landgrid.drought_publish
"""
from __future__ import annotations

import io
import json
import logging
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import sqlalchemy as sa

from . import config
from .drought_signals import out_dir
from .drought_train import FEATURES

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from db_utils import load_settings, sync_engine_url  # noqa: E402

MODEL_VERSION = "landgrid-wheat-logit-v1-20261219"
KHARIF_METHOD = "landgrid-kharif-condition-v1-20261219"
log = logging.getLogger("drought_publish")


def level_from(p: np.ndarray, cuts: dict) -> np.ndarray:
    out = np.full(len(p), "normal", dtype=object)
    for name in ("watch", "warning", "severe"):
        out[p >= cuts[name]] = name
    return out


def copy_rows(conn, table: str, df: pd.DataFrame) -> None:
    buf = io.StringIO()
    df.to_csv(buf, index=False, header=False, na_rep="\\N")
    buf.seek(0)
    raw = conn.connection.dbapi_connection
    with raw.cursor() as cur:
        cur.copy_expert(f"COPY {table} ({', '.join(df.columns)}) FROM STDIN WITH (FORMAT csv, NULL '\\N')",
                        buf)


def build_frames():
    rep = json.loads((out_dir() / "drought_map_report.json").read_text())
    cuts = rep["risk_level_cutoffs"]
    W = pd.read_parquet(out_dir() / "wheat_risk_squares.parquet",
                        columns=["district_code", "cell_id", "year", "p", "level", "main_driver"])
    lab = pd.read_parquet(config.DATA_DIR / "labels" / "yields_by_district.parquet")
    lab = lab[lab["crop"] == "wheat"][["district_code", "year", "yield_anomaly", "drought_impact", "cause"]]
    latest_label = int(lab.loc[lab["yield_anomaly"].notna(), "year"].max())

    g = W.groupby(["district_code", "year"])
    d = g["p"].mean().rename("p_drought").to_frame()
    shares = W.groupby(["district_code", "year"])["level"].value_counts(normalize=True).unstack(fill_value=0)
    for lv in ("severe", "warning", "watch"):
        d[f"share_{lv}"] = shares.get(lv, 0.0)
    d["farmland_squares"] = g.size()
    at_risk = W[W["level"] != "normal"]
    d["main_driver"] = at_risk.groupby(["district_code", "year"])["main_driver"].agg(
        lambda s: s.value_counts().index[0])
    d = d.reset_index().merge(lab, on=["district_code", "year"], how="left")
    d["risk_level"] = level_from(d["p_drought"].to_numpy(), cuts)
    out = pd.DataFrame({
        "region_id": d["district_code"].astype(str),
        "harvest_year": d["year"].astype(int),
        "model_version": MODEL_VERSION,
        "issued_on": pd.to_datetime(d["year"].astype(str) + "-02-28").dt.date,
        "held_out": d["year"] <= latest_label,
        "p_drought": d["p_drought"].round(4),
        "risk_level": d["risk_level"],
        "share_severe": d["share_severe"].round(4),
        "share_warning": d["share_warning"].round(4),
        "share_watch": d["share_watch"].round(4),
        "main_driver": d["main_driver"],
        "farmland_squares": d["farmland_squares"].astype(int),
        "yield_anomaly": d["yield_anomaly"].round(4),
        "drought_impact": d["drought_impact"].map({1.0: True, 0.0: False}),
        "loss_cause": d["cause"],
    })

    latest = int(W["year"].max())
    sq = W[W["year"] == latest]
    cells = []
    for code in sq["district_code"].unique():
        c = pd.read_parquet(config.DATA_DIR / "grid" / f"cells_{code}.parquet", columns=["cell_id", "lon", "lat"])
        cells.append(c)
    sq = sq.merge(pd.concat(cells).drop_duplicates("cell_id"), on="cell_id", how="left")
    squares = pd.DataFrame({
        "cell_id": sq["cell_id"], "harvest_year": latest, "model_version": MODEL_VERSION,
        "region_id": sq["district_code"].astype(str), "lon": sq["lon"].round(5), "lat": sq["lat"].round(5),
        "p_drought": sq["p"].round(4), "risk_level": sq["level"], "main_driver": sq["main_driver"],
    })

    K = pd.read_parquet(out_dir() / "kharif_condition_squares.parquet")
    kg = K.groupby(["district_code", "year"])
    k = kg[["condition", "rain_3m_pct", "soil_pct", "ndvi_pct", "et_ratio_pct", "up_runoff_pct"]].mean()
    k["share_very_dry"] = kg["condition"].apply(lambda s: float((s < 20).mean()))
    k = k.reset_index()
    kharif = pd.DataFrame({
        "region_id": k["district_code"].astype(str), "year": k["year"].astype(int),
        "condition_pct": k["condition"].round(2), "share_very_dry": k["share_very_dry"].round(4),
        "rain_3m_pct": k["rain_3m_pct"].round(2), "soil_pct": k["soil_pct"].round(2),
        "ndvi_pct": k["ndvi_pct"].round(2), "et_ratio_pct": k["et_ratio_pct"].round(2),
        "canal_supply_pct": k["up_runoff_pct"].round(2), "method_version": KHARIF_METHOD,
    })
    return out, squares, kharif, latest, latest_label, rep


def register_model(conn, rep_map: dict) -> None:
    lb = json.loads((out_dir() / "layer_b_report.json").read_text())["wheat"]
    lr = lb["models"]["logistic"]
    conn.execute(sa.text("DELETE FROM gv_model_versions WHERE model_version = :v"), {"v": MODEL_VERSION})
    conn.execute(sa.text("""
        INSERT INTO gv_model_versions (model_version, model_type, target, trained_at, training_start,
            training_end, training_regions, features, hyperparameters, precision_score, recall_score,
            validation_metrics, feature_importance, status, notes)
        VALUES (:v, 'logistic_regression', 'wheat_drought_impact_feb', now(), '2001-01-01', '2025-12-31',
            CAST(:regions AS jsonb), CAST(:features AS jsonb), CAST(:hyper AS jsonb), :prec, :rec,
            CAST(:val AS jsonb), CAST(:imp AS jsonb), 'registered', :notes)"""), {
        "v": MODEL_VERSION,
        "regions": json.dumps({"districts": "all with wheat yield labels", "count": 113}),
        "features": json.dumps(FEATURES["wheat"]),
        "hyper": json.dumps({"C": 0.1, "class_weight": "balanced", "scaler": "standard",
                             "imputer": "median"}),
        "prec": lr["leave_year_out"]["precision_top10pct"],
        "rec": lr["leave_year_out"]["recall_top10pct"],
        "val": json.dumps({"leave_year_out": lr["leave_year_out"],
                           "leave_district_out": lr["leave_district_out"],
                           "baselines": lb["baselines"],
                           "known_drought_years": lb["known_drought_years_logistic_top10pct_threshold"],
                           "risk_levels": rep_map["district_level_held_out_drought_rate_by_level"],
                           "squares_averaged_vs_labels": rep_map["squares_averaged_per_district_vs_labels"]}),
        "imp": json.dumps(lb["logistic_coefficients"]),
        "notes": ("Land-level (1 km) wheat drought risk, issued end of February. Label: district wheat "
                  "yield >= 15% below its own trend, excluding flood/pest losses. Kharif crops: no skill, "
                  "condition map only. Yield labels are an unofficial compilation checked against national "
                  "totals. Registered, not active."),
    })


def database_url() -> str:
    """DATABASE_URL from db_utils (env / ml-pipeline .env / repo .env), else
    the backend's .env. Never printed."""
    try:
        return load_settings()["DATABASE_URL"]
    except SystemExit:
        from dotenv import dotenv_values
        v = dotenv_values(Path(__file__).resolve().parents[2] / "backend" / ".env").get("DATABASE_URL")
        if not v:
            raise
        return v


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    district, squares, kharif, latest, latest_label, rep = build_frames()
    log.info("district rows %d, squares %d (harvest %d), kharif rows %d; held-out up to %d",
             len(district), len(squares), latest, len(kharif), latest_label)
    eng = sa.create_engine(sync_engine_url(database_url()))
    with eng.begin() as conn:
        conn.execute(sa.text("DELETE FROM gv_drought_wheat_district WHERE model_version = :v"), {"v": MODEL_VERSION})
        conn.execute(sa.text("DELETE FROM gv_drought_wheat_squares WHERE model_version = :v"), {"v": MODEL_VERSION})
        conn.execute(sa.text("DELETE FROM gv_drought_kharif_condition_district WHERE method_version = :v"),
                     {"v": KHARIF_METHOD})
        copy_rows(conn, "gv_drought_wheat_district", district)
        copy_rows(conn, "gv_drought_wheat_squares", squares)
        copy_rows(conn, "gv_drought_kharif_condition_district", kharif)
        register_model(conn, rep)
    log.info("published %s", MODEL_VERSION)


if __name__ == "__main__":
    main()
