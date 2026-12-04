# packages/ml-pipeline/history/quality.py
"""Data-quality report for the observation history the models train on.

    python -m history.quality                       # rolling 10 years to today
    python -m history.quality --years 10 --as-of 2026-12-04 --json results/quality.json

Reads exactly what training reads: gv_history_archive for the years before
the live table (checksums verified) plus gee_satellite_observations from
2024-01-01 on, through serving.batch_predict.load_db_with_archive_history.
Nothing is filled in. For each model input column it reports, across the
rolling window that ends on the execution date:

* first and last observation, rows, districts;
* rows per year, and for products with a fixed cadence (CHIRPS daily, MODIS
  16-day and 8-day composites) completeness against what the product
  publishes: a district-year with 23 of 23 MOD13Q1 composites is 100%;
* years inside the window with no rows at all;
* districts below the completeness floor, by name, never averaged away;
* duplicate (district, day, column) rows, and in the live table duplicate
  (dataset, metric, district, day) rows.

Retrieved, stored and used-for-training are different stages; this report
covers what is stored. The training report (training/retrain.py) records the
rows that each split actually used.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Optional

import pandas as pd

from preprocess.config import METRICS

# Publications per year where the product has a fixed schedule. Scene-based
# products (Sentinel-1/2) depend on orbit and cloud, so they get counts only.
EXPECTED_PER_YEAR: dict[str, float] = {
    "rainfall_mm": 365.25,  # CHIRPS daily
    "ndvi": 23, "evi": 23,  # MOD13Q1 16-day
    "lst_day_c": 46, "lst_night_c": 46,  # MOD11A2 8-day
}
# A district-year below this share of the product's publications is listed.
COMPLETENESS_FLOOR = 0.80


def rolling_window(as_of: date, years: int) -> tuple[date, date]:
    """[as_of - years, as_of]; 29 February falls back to the 28th."""
    try:
        start = as_of.replace(year=as_of.year - years)
    except ValueError:
        start = as_of.replace(year=as_of.year - years, day=28)
    return start, as_of


def _days_in(year: int, start: date, end: date) -> int:
    lo = max(date(year, 1, 1), start)
    hi = min(date(year, 12, 31), end)
    return max(0, (hi - lo).days + 1)


def column_report(obs: pd.DataFrame, column: str, start: date, end: date, districts: int) -> dict:
    """Coverage of one model input inside the window."""
    spec = METRICS[column]
    part = obs[obs["column"] == column]
    out: dict = {
        "column": column, "dataset": spec.dataset, "metric": spec.metric,
        "rows": int(len(part)),
        "first_observation": str(part["observation_date"].min())[:10] if len(part) else None,
        "last_observation": str(part["observation_date"].max())[:10] if len(part) else None,
        "districts": int(part["region_id"].nunique()),
        "duplicates": int(part.duplicated(["region_id", "observation_date"]).sum()),
    }
    years = list(range(start.year, end.year + 1))
    year_of = part["observation_date"].dt.year
    per_year = year_of.value_counts().reindex(years, fill_value=0)
    out["rows_per_year"] = {str(y): int(per_year[y]) for y in years}
    out["missing_years"] = [y for y in years if per_year[y] == 0 and _days_in(y, start, end) > 0]

    expected = EXPECTED_PER_YEAR.get(column)
    if expected is None:
        out["completeness"] = None
        out["note"] = "scene-based product: no fixed publication schedule, counts only"
        return out

    # One row per district and day counts once, so a duplicate cannot raise
    # completeness above what was really published.
    distinct = part.drop_duplicates(["region_id", "observation_date"])
    counts = distinct.groupby([distinct["observation_date"].dt.year, "region_id"]).size()
    completeness, weak = {}, []
    for y in years:
        days = _days_in(y, start, end)
        if days == 0:
            continue
        want = expected * days / (366 if y % 4 == 0 else 365)
        have = counts.loc[y] if y in counts.index.get_level_values(0) else pd.Series(dtype=float)
        ratio = (have.reindex(sorted(obs["region_id"].unique()), fill_value=0) / want).clip(upper=1.0)
        completeness[str(y)] = round(float(ratio.mean()), 4)
        for region, r in ratio[ratio < COMPLETENESS_FLOOR].items():
            weak.append({"year": y, "region_id": str(region), "completeness": round(float(r), 3)})
    out["completeness"] = completeness
    out["district_years_below_floor"] = len(weak)
    out["district_years_below_floor_sample"] = weak[:25]
    return out


def district_report(obs: pd.DataFrame, start: date, end: date) -> list[dict]:
    names = obs.groupby("region_id", observed=True)["district"].first().astype(str)
    columns = sorted(METRICS)
    rows = []
    for region, part in obs.groupby("region_id", observed=True):
        present = set(part["column"].astype(str).unique())
        years = sorted(part["observation_date"].dt.year.unique().tolist())
        rows.append({
            "region_id": str(region), "district": names.get(region),
            "rows": int(len(part)),
            "first_observation": str(part["observation_date"].min())[:10],
            "last_observation": str(part["observation_date"].max())[:10],
            "years_with_data": len(years),
            "missing_columns": [c for c in columns if c not in present],
        })
    return sorted(rows, key=lambda r: r["rows"])


def live_duplicates(engine) -> int:
    from sqlalchemy import text

    sql = text("""
        SELECT count(*) FROM (
            SELECT 1 FROM gee_satellite_observations
            GROUP BY dataset, metric, region_id, observation_date HAVING count(*) > 1) d""")
    with engine.connect() as conn:
        return int(conn.execute(sql).scalar())


def build_report(obs: pd.DataFrame, *, as_of: date, years: int, sources: dict,
                 live_dupes: Optional[int]) -> dict:
    start, end = rolling_window(as_of, years)
    obs = obs.copy()
    obs["observation_date"] = pd.to_datetime(obs["observation_date"])
    obs["column"] = obs["column"].astype(str)
    inside = obs[(obs["observation_date"] >= pd.Timestamp(start)) & (obs["observation_date"] <= pd.Timestamp(end))]
    districts = int(obs["region_id"].nunique())
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "window": {"years": years, "start": start.isoformat(), "end": end.isoformat()},
        "sources": sources,
        "stored": {
            "rows_all": int(len(obs)), "rows_in_window": int(len(inside)), "districts": districts,
            "first_observation": str(obs["observation_date"].min())[:10],
            "last_observation": str(obs["observation_date"].max())[:10],
            "rows_before_window": int((obs["observation_date"] < pd.Timestamp(start)).sum()),
        },
        "columns": [column_report(inside, c, start, end, districts) for c in METRICS],
        "districts": district_report(inside, start, end),
        "live_table_duplicate_keys": live_dupes,
    }


def render(report: dict) -> str:
    w, s = report["window"], report["stored"]
    lines = [
        f"Window {w['start']} .. {w['end']} ({w['years']} years)",
        f"Stored: {s['rows_in_window']:,} rows in window ({s['rows_all']:,} in all), {s['districts']} districts, "
        f"{s['first_observation']} .. {s['last_observation']}",
        f"Sources: {json.dumps(report['sources'])}",
        "",
        f"{'column':<15}{'dataset':<11}{'first':<12}{'last':<12}{'rows':>9}  {'dist':>4}  missing years / completeness by year",
    ]
    for c in report["columns"]:
        comp = c["completeness"]
        tail = (" ".join(f"{y[2:]}:{v:.0%}" for y, v in comp.items()) if comp
                else " ".join(f"{y[2:]}:{n}" for y, n in c["rows_per_year"].items()))
        miss = f"missing {c['missing_years']} " if c["missing_years"] else ""
        lines.append(f"{c['column']:<15}{c['dataset']:<11}{str(c['first_observation']):<12}"
                     f"{str(c['last_observation']):<12}{c['rows']:>9,}  {c['districts']:>4}  {miss}{tail}")
    thin = [d for d in report["districts"] if d["missing_columns"]]
    lines += ["", f"Districts missing a whole input in the window: {len(thin)}"]
    for d in thin[:15]:
        lines.append(f"  {d['region_id']:<7}{str(d['district']):<32}missing {', '.join(d['missing_columns'])}")
    dup = sum(c["duplicates"] for c in report["columns"])
    lines.append(f"Duplicate (district, day, column) rows: {dup:,}; live-table duplicate keys: "
                 f"{report['live_table_duplicate_keys']}")
    return "\n".join(lines)


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--years", type=int, default=10)
    parser.add_argument("--as-of", type=date.fromisoformat, default=datetime.now(timezone.utc).date())
    parser.add_argument("--json", type=Path, default=Path("results") / "quality" / "data_quality.json")
    args = parser.parse_args(argv)

    from sqlalchemy import create_engine

    from db_utils import load_settings, sync_engine_url
    from history.archive import current_rows
    from serving.batch_predict import HISTORY_BEFORE, load_db_with_archive_history

    engine = create_engine(sync_engine_url(load_settings()["DATABASE_URL"]), pool_pre_ping=True)
    obs = load_db_with_archive_history(engine, HISTORY_BEFORE)
    archive = current_rows(engine, with_payload=False)
    sources = {
        "archive": {"table": "gv_history_archive", "years": [r.year for r in archive],
                    "rows": int(sum(r.rows for r in archive)), "checksums_verified": True},
        "live": {"table": "gee_satellite_observations", "from": HISTORY_BEFORE,
                 "rows": int((pd.to_datetime(obs["observation_date"]) >= pd.Timestamp(HISTORY_BEFORE)).sum())},
    }
    report = build_report(obs, as_of=args.as_of, years=args.years, sources=sources,
                          live_dupes=live_duplicates(engine))
    args.json.parent.mkdir(parents=True, exist_ok=True)
    args.json.write_text(json.dumps(report, indent=1, default=str))
    print(render(report))
    print(f"\nreport: {args.json}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
