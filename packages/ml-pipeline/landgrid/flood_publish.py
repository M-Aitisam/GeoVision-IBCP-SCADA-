"""Flood nowcast: predict with the combined model and publish to Supabase.

Two modes (both write only this model version's rows; re-running replaces them):

  --history   every 8-day step 2017 .. now, every district, from the training
              tables (flood_dataset). District summaries go to
              gv_flood_nowcast_district with the radar outcome next to each
              warning, so the app can show "warned vs what happened".
              `held_out` marks rows the model never trained on: the test
              districts in every year, and every district in the test year.
  (default)   LIVE: today's issue. Features are built from the newest data on
              disk (IMERG rain to T-2, the GFS run of T-1, the newest radar
              pass, upstream basins) and every 1 km square is written to
              gv_flood_nowcast_squares (latest issue only), plus one district
              row per district.

Model: model_<tag>.json from flood_train (wet squares -> model that sees the
radar; dry squares -> model that does not lean on it). The main reason per
square comes from the model's own feature contributions (LightGBM
pred_contrib), grouped into plain-language causes. The model is registered in
gv_model_versions with status 'registered' (NOT 'active').

The connection string comes from db_utils (DATABASE_URL in the environment or
.env files) and is never printed.

    python -m landgrid.flood_publish --history
    python -m landgrid.flood_publish [--issued-on 2026-12-23] [--dry-run]
"""
from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import logging
import sys
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd

from . import flood_dataset as fd
from . import gfs_hindcast, rain_daily
from .flood_dataset import WET_SHARE, out_dir

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

MODEL_VERSION = "landgrid-flood-gfs-v1-20261223"
TAG = "gfs"
TEST_DISTRICTS = {23671, 40295, 40400}
TEST_YEAR = 2022
# Square risk levels from the probability. Chosen on the TEST results of
# flood_train (report_gfs.json): see LEVEL_NOTES for what each level meant there.
CUTS = {"watch": 0.1, "warning": 0.3, "severe": 0.6}
# A district takes the highest level reached by at least this share of its
# farmland squares (and at least MIN_SQUARES of them): floods are local.
DISTRICT_SHARE, MIN_SQUARES = 0.01, 5

DRIVERS = [  # (feature prefix / name, plain-language cause); first match wins
    ("seen_wet", "water already present (radar)"),
    ("rain_next_", "heavy rain forecast (GFS)"),
    ("rain_past", "recent heavy rain"),
    ("api_", "recent heavy rain"),
    ("up_", "high river inflow from the mountains"),
    ("season_", "monsoon season"),
]
LAND = "low-lying / flood-prone land"

log = logging.getLogger("flood_publish")


# ---------------------------------------------------------------- model
class Combined:
    def __init__(self, tag: str = TAG):
        cfg = json.loads((out_dir() / f"model_{tag}.json").read_text())
        self.wet = lgb.Booster(model_file=str(out_dir() / cfg["wet_model"]))
        self.dry = lgb.Booster(model_file=str(out_dir() / cfg["dry_model"]))
        self.wet_f, self.dry_f = cfg["wet_features"], cfg["dry_features"]

    @staticmethod
    def wet_mask(t: pd.DataFrame) -> np.ndarray:
        return (t["seen_wet_prev_step"].fillna(0) >= WET_SHARE).to_numpy()

    def predict(self, t: pd.DataFrame) -> np.ndarray:
        # Wet squares: radar-aware model; dry squares: average of both (see
        # flood_train.combined_predict for why).
        wet = self.wet_mask(t)
        pw = self.wet.predict(t[self.wet_f])
        if wet.all():
            return np.clip(pw, 0, 1)
        pd_ = self.dry.predict(t[self.dry_f])
        return np.clip(np.where(wet, pw, (pw + pd_) / 2), 0, 1)

    def drivers(self, t: pd.DataFrame) -> np.ndarray:
        """Main cause per row: the feature group with the largest push upwards."""
        out = np.full(len(t), LAND, dtype=object)
        wet = self.wet_mask(t)
        for mask, booster, feats in ((wet, self.wet, self.wet_f), (~wet, self.dry, self.dry_f)):
            if not mask.any():
                continue
            c = booster.predict(t.loc[mask, feats], pred_contrib=True)[:, :-1]  # drop bias
            groups = [_group(f) for f in feats]
            names = sorted(set(groups))
            g = np.stack([c[:, [i for i, x in enumerate(groups) if x == n]].sum(axis=1)
                          for n in names], axis=1)
            out[mask] = np.array(names, dtype=object)[g.argmax(axis=1)]
        return out


def _group(feature: str) -> str:
    for prefix, name in DRIVERS:
        if feature.startswith(prefix):
            return name
    return LAND


def level_of(p: np.ndarray) -> np.ndarray:
    out = np.full(len(p), "normal", dtype=object)
    for name in ("watch", "warning", "severe"):
        out[p >= CUTS[name]] = name
    return out


def district_level(levels: pd.Series) -> str:
    n = len(levels)
    for name, above in (("severe", ("severe",)), ("warning", ("severe", "warning")),
                        ("watch", ("severe", "warning", "watch"))):
        k = int(levels.isin(above).sum())
        if k >= MIN_SQUARES and k >= DISTRICT_SHARE * n:
            return name
    return "normal"


def summarise(code: int, issue: pd.Timestamp, t: pd.DataFrame, p: np.ndarray,
              drivers: np.ndarray | None, held_out: bool) -> dict:
    lv = pd.Series(level_of(p))
    at_risk = lv != "normal"
    main = None
    if drivers is not None and at_risk.any():
        main = pd.Series(drivers[at_risk.to_numpy()]).value_counts().index[0]
    seen = t["y"].notna() if "y" in t else pd.Series(False, index=t.index)
    return {
        "region_id": str(code), "issued_on": issue.date(),
        "model_version": MODEL_VERSION,
        "window_end": (issue + pd.Timedelta(days=fd.AHEAD - 1)).date(),
        "held_out": held_out,
        "p_mean": round(float(p.mean()), 5), "p_max": round(float(p.max()), 5),
        "risk_level": district_level(lv),
        "share_severe": round(float((lv == "severe").mean()), 5),
        "share_warning": round(float((lv == "warning").mean()), 5),
        "share_watch": round(float((lv == "watch").mean()), 5),
        "flooded_now_share": round(float((t["seen_wet_prev_step"].fillna(0) >= WET_SHARE).mean()), 5),
        "main_driver": main,
        "rain_forecast_mm": (None if t["rain_next_gfs"].isna().all()
                             else round(float(t["rain_next_gfs"].mean()), 1)),
        "farmland_squares": int(len(t)),
        "observed_flood_share": (round(float(t.loc[seen, "y"].mean()), 5) if seen.any() else None),
        "observed_squares": int(seen.sum()) or None,
    }


# ---------------------------------------------------------------- history
def history_rows(model: Combined, code: int) -> list[dict]:
    t = pd.read_parquet(out_dir() / f"table_{code}.parquet").reset_index(drop=True)
    p_all = model.predict(t)
    # Main cause only matters for squares at watch or above: work them all out
    # in one call (per-step calls were ~100x slower).
    drv_all = np.full(len(t), LAND, dtype=object)
    risky_all = p_all >= CUTS["watch"]
    if risky_all.any():
        drv_all[risky_all] = model.drivers(t[risky_all])
    rows = []
    for issue, pos in t.groupby("step_start").indices.items():
        issue = pd.Timestamp(issue)
        part = t.iloc[pos]
        p = p_all[pos]
        drv = drv_all[pos] if risky_all[pos].any() else None
        held = code in TEST_DISTRICTS or issue.year == TEST_YEAR
        rows.append(summarise(code, issue, part, p, drv, held))
    return rows


# ---------------------------------------------------------------- live
def live_features(code: int, issue: pd.Timestamp, up: pd.DataFrame,
                  gfs_now: tuple[np.ndarray, np.ndarray] | None) -> tuple[pd.DataFrame, dict]:
    """Every farmland square of one district at issue time T, built only from
    data on disk that a live job has at T. Returns (table, freshness notes)."""
    st = fd.static_table(code)
    r, c = rain_daily.pixel_of(st["lon"].to_numpy(), st["lat"].to_numpy())
    flat = r * rain_daily.W + c
    upix, inv = np.unique(flat, return_inverse=True)
    rows, cols = upix // rain_daily.W, upix % rain_daily.W
    rain = fd.Rain(range(issue.year - 1, issue.year + 1), rows, cols)
    T = rain.idx(issue)
    e = T - fd.LAG + 1
    notes = {"rain_last_day": str(rain.dates[rain.n_valid - 1]) if rain.n_valid else None,
             "rain_complete": rain.n_valid >= e}
    normals = fd.rain_normals(rows, cols, [issue])
    f = fd.rain_features(rain, normals, [issue])[issue]
    t = st.copy()
    for name, vals in f.items():
        if not name.endswith("_obs"):
            t[name] = vals[inv].astype("float32")
    if gfs_now is not None:
        t["rain_next_gfs"] = gfs_now[0][rows, cols][inv].astype("float32")
        t["rain_next_max1d_gfs"] = gfs_now[1][rows, cols][inv].astype("float32")
    else:
        t["rain_next_gfs"] = t["rain_next_max1d_gfs"] = np.float32(np.nan)
    doy = issue.dayofyear
    t["season_sin"] = np.float32(np.sin(2 * np.pi * doy / 365.25))
    t["season_cos"] = np.float32(np.cos(2 * np.pi * doy / 365.25))
    u = up[up.index <= issue]
    for col in up.columns:
        t[col] = np.float32(u[col].iloc[-1]) if len(u) else np.float32(np.nan)
    # Radar: the last step that ended by T, and the max over the 4 steps to it.
    lab = fd.labels(code)
    done = lab[lab["step_start"] + pd.Timedelta(days=8) <= issue]
    share = done["s1_flood_share_any"].where(done["s1_water_n"] > 0)
    done = done.assign(share=share)
    last_step = done["step_start"].max() if len(done) else None
    notes["radar_last_step"] = None if last_step is None else str(last_step.date())
    if last_step is not None:
        steps = sorted(done["step_start"].unique())[-4:]
        prev = done[done["step_start"] == last_step].set_index("cell_id")["share"]
        mx = done[done["step_start"].isin(steps)].groupby("cell_id")["share"].max()
        t["seen_wet_prev_step"] = t["cell_id"].map(prev).astype("float32")
        t["seen_wet_max_prev_4steps"] = t["cell_id"].map(mx).astype("float32")
    else:
        t["seen_wet_prev_step"] = t["seen_wet_max_prev_4steps"] = np.float32(np.nan)
    return t, notes


# ---------------------------------------------------------------- database
def engine():
    import sqlalchemy as sa
    from .drought_publish import database_url, sync_engine_url
    return sa.create_engine(sync_engine_url(database_url()), pool_pre_ping=True)


INT_COLS = ("farmland_squares", "observed_squares")


def copy_rows(conn, table: str, df: pd.DataFrame) -> None:
    df = df.copy()
    for c in INT_COLS:  # NaN turns these to float ("569.0"), which COPY refuses
        if c in df:
            df[c] = pd.to_numeric(df[c], errors="coerce").round().astype("Int64")
    buf = io.StringIO()
    df.to_csv(buf, index=False, header=False, na_rep="\\N")
    buf.seek(0)
    raw = conn.connection.dbapi_connection
    with raw.cursor() as cur:
        cur.copy_expert(f"COPY {table} ({', '.join(df.columns)}) FROM STDIN WITH "
                        f"(FORMAT csv, NULL '\\N')", buf)


def register_model(conn) -> None:
    import sqlalchemy as sa
    rep = json.loads((out_dir() / f"report_{TAG}.json").read_text())
    cfg = json.loads((out_dir() / f"model_{TAG}.json").read_text())
    comb = next(r for r in rep["runs"] if "COMBINED" in r["model"] and r["label"] == "y")
    metrics = {
        "test": "3 districts never trained on (Naushahro Feroze, Jaffarabad, Okara), 2022 floods",
        "held_out_districts_2022": {"all": comb["test"]["all"],
                                    "new_floods_dry_before": comb["test"]["was_dry_before"],
                                    "thresholds": comb["test"]["thresholds"]},
        "other_districts_2022_unseen_year": comb.get("test_other_year"),
        "baselines": rep["baselines"].get("y"),
        "level_cutoffs": CUTS,
        "level_hit_rate_held_out_2022": comb.get("level_hit_rate"),
    }
    notes = ("LightGBM, two models combined: squares the radar already saw wet use the model "
             "that sees the radar; dry squares use the average of it and a model without the "
             "radar (steadier on new floods across districts). "
             "Label: >= 30% of a 1 km square under water (Sentinel-1) in the 8 days from issue. "
             "Rain forecast = GFS run of the day before issue (as a live job has it). "
             "Radar passes every 6-12 days, so short floods can be missed.")
    conn.execute(sa.text("DELETE FROM gv_model_versions WHERE model_version = :m"),
                 {"m": MODEL_VERSION})
    th = comb["test"]["thresholds"][str(CUTS["warning"])]
    conn.execute(sa.text(
        "INSERT INTO gv_model_versions (model_version, model_type, target, trained_at, "
        "training_start, training_end, training_regions, features, hyperparameters, "
        "precision_score, recall_score, validation_metrics, status, notes) VALUES "
        "(:m, 'lightgbm_combined', 'flood_8day_1km_gfs', now(), '2017-01-01', '2026-12-31', "
        "CAST(:r AS jsonb), CAST(:f AS jsonb), CAST(:h AS jsonb), :prec, :rec, "
        "CAST(:v AS jsonb), 'registered', :n)"),
        {"m": MODEL_VERSION,
         "r": json.dumps({"districts": "all with farmland except the test districts",
                          "count": len(rep["districts"]) - len(TEST_DISTRICTS),
                          "test_districts": sorted(TEST_DISTRICTS), "test_year": TEST_YEAR,
                          "validation_year": rep["val_year"]}),
         "f": json.dumps({"wet": cfg["wet_features"], "dry": cfg["dry_features"]}),
         "h": json.dumps({"neg_keep": rep.get("neg_keep"), "route": cfg["route"]}),
         "prec": th["precision"], "rec": th["recall"],
         "v": json.dumps(metrics, default=str), "n": notes})


DISTRICT_COLS = ["region_id", "issued_on", "model_version", "window_end", "held_out", "p_mean",
                 "p_max", "risk_level", "share_severe", "share_warning", "share_watch",
                 "flooded_now_share", "main_driver", "rain_forecast_mm", "farmland_squares",
                 "observed_flood_share", "observed_squares"]


def publish_history(dry_run: bool, reuse: bool = False) -> None:
    """reuse: upload the history saved by an earlier run instead of scoring
    every district again (about 2 hours)."""
    import sqlalchemy as sa
    saved = out_dir() / f"history_{TAG}.parquet"
    if reuse:
        d = pd.read_parquet(saved).assign(model_version=MODEL_VERSION)
    else:
        model = Combined()
        codes = sorted(int(p.stem.split("_")[1]) for p in out_dir().glob("table_*.parquet"))
        rows = []
        for i, code in enumerate(codes, 1):
            rows += history_rows(model, code)
            log.info("history %d/%d district %d (%d rows so far)", i, len(codes), code, len(rows))
        d = pd.DataFrame(rows)[DISTRICT_COLS]
        d.to_parquet(saved, index=False)
    log.info("history: %d district-issues, %d held out", len(d), int(d["held_out"].sum()))
    if dry_run:
        return
    with engine().begin() as conn:
        conn.execute(sa.text("DELETE FROM gv_flood_nowcast_district WHERE model_version = :m "
                             "AND issued_on <= :d"), {"m": MODEL_VERSION, "d": d["issued_on"].max()})
        copy_rows(conn, "gv_flood_nowcast_district", d)
        register_model(conn)
    log.info("published history")


class StaleData(RuntimeError):
    """Inputs a live issue needs are not on disk yet: refuse rather than guess
    (missing rain days would read as no rain and under-warn)."""


def publish_live(issue: pd.Timestamp, dry_run: bool, allow_stale: bool = False) -> None:
    import sqlalchemy as sa
    model = Combined()
    up = fd.upstream_steps()
    gfs_now = gfs_hindcast.fetch_step(issue.date())
    if gfs_now is None:
        log.warning("no GFS run for %s: forecast rain left empty", issue.date())
    codes = sorted(int(p.stem.split("_")[1]) for p in out_dir().glob("table_*.parquet"))
    drows, sq = [], []
    notes = {}
    for code in codes:
        t, notes = live_features(code, issue, up, gfs_now)
        if not notes["rain_complete"] and not allow_stale:
            raise StaleData(f"IMERG rain on disk ends {notes['rain_last_day']}; the issue of "
                            f"{issue.date()} needs rain to {(issue - pd.Timedelta(days=fd.LAG)).date()}. "
                            "Run rain_daily first (flood_refresh.sh does).")
        p = model.predict(t)
        # A main cause only for squares at watch or above; normal squares get none.
        drv = np.full(len(t), None, dtype=object)
        risky = p >= CUTS["watch"]
        if risky.any():
            drv[risky] = model.drivers(t[risky])
        drows.append(summarise(code, issue, t, p, drv, held_out=True))
        sq.append(pd.DataFrame({
            "cell_id": t["cell_id"], "issued_on": issue.date(), "model_version": MODEL_VERSION,
            "region_id": str(code), "lon": t["lon"].round(5), "lat": t["lat"].round(5),
            "p_flood": np.round(p, 5), "risk_level": level_of(p), "main_driver": drv,
            "wet_now": (t["seen_wet_prev_step"] >= WET_SHARE).where(t["seen_wet_prev_step"].notna()),
            "rain_forecast_mm": t["rain_next_gfs"].round(1)}))
    d = pd.DataFrame(drows)[DISTRICT_COLS]
    s = pd.concat(sq, ignore_index=True)
    s["wet_now"] = s["wet_now"].map({True: "true", False: "false"})
    log.info("live %s: %d squares, districts by level %s; data: %s", issue.date(), len(s),
             d["risk_level"].value_counts().to_dict(), notes)
    s.to_parquet(out_dir() / f"live_{issue.date()}.parquet", index=False)
    if dry_run:
        return
    with engine().begin() as conn:
        conn.execute(sa.text("DELETE FROM gv_flood_nowcast_district WHERE model_version = :m "
                             "AND issued_on = :d"), {"m": MODEL_VERSION, "d": issue.date()})
        copy_rows(conn, "gv_flood_nowcast_district", d)
        conn.execute(sa.text("DELETE FROM gv_flood_nowcast_squares WHERE model_version = :m"),
                     {"m": MODEL_VERSION})
        copy_rows(conn, "gv_flood_nowcast_squares", s)
    log.info("published live issue %s", issue.date())


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    ap = argparse.ArgumentParser()
    ap.add_argument("--history", action="store_true")
    ap.add_argument("--issued-on", default=None, help="live issue date (default today)")
    ap.add_argument("--dry-run", action="store_true", help="compute and save locally only")
    ap.add_argument("--reuse-history", action="store_true",
                    help="with --history: upload the saved history, don't score again")
    ap.add_argument("--allow-stale", action="store_true",
                    help="publish even if the newest rain days are missing (not recommended)")
    a = ap.parse_args()
    if a.history:
        publish_history(a.dry_run, a.reuse_history)
    else:
        issue = pd.Timestamp(a.issued_on or dt.date.today().isoformat())
        publish_live(issue, a.dry_run, a.allow_stale)


if __name__ == "__main__":
    main()
