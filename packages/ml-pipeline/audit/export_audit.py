# packages/ml-pipeline/audit/export_audit.py
"""Completeness, duplication and quality audit of the Supabase CSV exports.

    python -m audit.export_audit                                  # combined_exports_v5
    python -m audit.export_audit --folder exports                 # any export folder
    python -m audit.export_audit --extract                        # + clean, sorted, deduplicated extract

Read-only: the export folders are never modified. Writes to
results/data_audit/<folder>/:

* export_audit.md     the report
* export_audit.json   the same numbers, machine-readable
* observations_clean.parquet   (with --extract) observations with a value,
  one row per primary key, sorted by dataset, region, date, metric

What it checks:
1. Every .csv.gz in the folder: rows, columns, nulls per column, date span.
2. gee_satellite_observations in depth:
   * primary-key duplicates (observation_timestamp, observation_key),
   * exact duplicate rows,
   * several rows for the same (dataset, region, date, metric). Normal for
     Sentinel-1/2, where several scenes can cover a district on one day; any
     MODIS/CHIRPS case would be a real duplicate,
   * coverage against each product's schedule: CHIRPS daily, MOD11A2 every 8
     days, MOD13Q1 every 16 days, for 119 districts. Sentinel-1/2 are
     scene-based with no fixed schedule, so they are reported, not scored,
   * rows and null shares per dataset, metric, year and district.
"""
from __future__ import annotations

import argparse
import gzip
import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from preprocess.config import PACKAGE_DIR, REPO_ROOT

OBS_FILE = "gee_satellite_observations.csv.gz"
EXPECTED_DISTRICTS = 119
# Primary metric and publishing interval (days) for the scheduled products.
SCHEDULED = {"chirps": ("rainfall_mm", 1), "mod11a2": ("lst_day_c", 8), "mod13q1": ("ndvi", 16)}
SCENE_BASED = {"sentinel1": "backscatter_vv", "sentinel2": "ndvi"}
DATE_HINTS = ("observation_date", "reference_date", "date", "created_at", "started_at", "computed_at", "generated_at")


# --------------------------------------------------------------- all files
def profile_file(path: Path) -> dict:
    try:
        df = pd.read_csv(path, dtype=str, keep_default_na=False, low_memory=False)
    except pd.errors.EmptyDataError:
        return {"file": path.name, "rows": 0, "columns": [], "note": "empty file"}
    out = {"file": path.name, "rows": len(df), "columns": list(df.columns),
           "null_share": {c: round(float((df[c] == "").mean()), 4) for c in df.columns} if len(df) else {}}
    for c in DATE_HINTS:
        if c in df.columns and len(df):
            vals = df[c][df[c] != ""]
            if len(vals):
                out["date_column"], out["date_min"], out["date_max"] = c, vals.min()[:10], vals.max()[:10]
                break
    for c in ("dataset", "region_id"):
        if c in df.columns:
            out[f"unique_{c}"] = int(df[c].nunique())
    return out


# ----------------------------------------------------------- observations
OBS_COLS = ["observation_timestamp", "observation_key", "observation_date", "dataset", "region_id",
            "province", "district", "metric", "value", "unit", "quality_status", "source_image_id"]


def load_observations(path: Path) -> tuple[pd.DataFrame, dict]:
    """Observations with the columns the audit needs, plus duplicate counts
    computed chunk by chunk over every column (exact-row duplicates)."""
    frames, row_hashes = [], []
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        header = fh.readline()
    all_cols = pd.read_csv(pd.io.common.StringIO(header)).columns.tolist()
    for chunk in pd.read_csv(path, dtype=str, keep_default_na=False, chunksize=250_000):
        row_hashes.append(pd.util.hash_pandas_object(chunk[all_cols], index=False).to_numpy())
        part = chunk[OBS_COLS].copy()
        for c in ("dataset", "region_id", "province", "district", "metric", "unit", "quality_status"):
            part[c] = part[c].astype("category")
        frames.append(part)
    obs = pd.concat(frames, ignore_index=True)
    for c in ("dataset", "region_id", "province", "district", "metric", "unit", "quality_status"):
        obs[c] = obs[c].astype("category")
    hashes = np.concatenate(row_hashes)
    return obs, {"exact_duplicate_rows": int(len(hashes) - len(np.unique(hashes))), "all_columns": all_cols}


def duplicates(obs: pd.DataFrame) -> dict:
    pk = pd.util.hash_pandas_object(obs[["observation_timestamp", "observation_key"]], index=False)
    logical = obs[obs["value"] != ""].groupby(["dataset", "region_id", "observation_date", "metric"],
                                              observed=True).size()
    multi = logical[logical > 1]
    by_ds = multi.groupby(level="dataset", observed=True).agg(["size", "sum"])
    return {
        "primary_key_duplicates": int(pk.duplicated().sum()),
        "same_region_date_metric_groups": {
            ds: {"groups_with_several_rows": int(r["size"]), "rows_in_them": int(r["sum"])}
            for ds, r in by_ds.iterrows()},
    }


def coverage(obs: pd.DataFrame) -> dict:
    """Distinct (district, date) pairs with a value, against the product schedule."""
    out = {}
    valued = obs[obs["value"] != ""]
    for ds, (metric, step) in SCHEDULED.items():
        sub = valued[(valued["dataset"] == ds) & (valued["metric"] == metric)]
        if sub.empty:
            out[ds] = {"metric": metric, "note": "no rows"}
            continue
        dates = pd.to_datetime(sub["observation_date"])
        last = dates.max().date()
        per_year = {}
        for year in range(2016, last.year + 1):
            start, end = date(year, 1, 1), min(date(year, 12, 31), last)
            slots = ((end - start).days // step) + 1
            got = sub[dates.dt.year == year].drop_duplicates(["region_id", "observation_date"])
            per_year[year] = {"got": int(len(got)), "expected": int(slots * EXPECTED_DISTRICTS),
                              "coverage": round(len(got) / (slots * EXPECTED_DISTRICTS), 4)}
        districts = sub.groupby("region_id", observed=True)["observation_date"].nunique()
        out[ds] = {
            "metric": metric, "interval_days": step, "first": str(dates.min().date()), "last": str(last),
            "districts": int(districts.size), "per_year": per_year,
            "districts_below_90pct_of_median": sorted(districts[districts < 0.9 * districts.median()].index.astype(str)),
        }
    for ds, metric in SCENE_BASED.items():
        sub = valued[(valued["dataset"] == ds) & (valued["metric"] == metric)]
        if sub.empty:
            out[ds] = {"metric": metric, "note": "no rows with a value"}
            continue
        dates = pd.to_datetime(sub["observation_date"])
        per_year = sub.groupby(dates.dt.year).agg(rows=("value", "size"), districts=("region_id", "nunique"))
        out[ds] = {"metric": metric, "scene_based": True, "first": str(dates.min().date()),
                   "last": str(dates.max().date()), "districts": int(sub["region_id"].nunique()),
                   "per_year": {int(y): {"rows_with_value": int(r.rows), "districts": int(r.districts)}
                                for y, r in per_year.iterrows()}}
    return out


def breakdowns(obs: pd.DataFrame) -> dict:
    year = obs["observation_date"].str[:4]
    has = obs["value"] != ""
    metric_tab = obs.assign(has=has).groupby(["dataset", "metric"], observed=True)["has"].agg(["size", "mean"])
    return {
        "rows": int(len(obs)),
        "rows_with_value": int(has.sum()),
        "per_dataset": {ds: {"rows": int(n), "with_value": int(v)} for ds, n, v in
                        obs.assign(has=has).groupby("dataset", observed=True)["has"].agg(["size", "sum"]).itertuples()},
        "per_metric": {f"{ds}/{m}": {"rows": int(r["size"]), "null_share": round(1 - float(r["mean"]), 4)}
                       for (ds, m), r in metric_tab.iterrows()},
        "per_year": {y: int(n) for y, n in year.value_counts().sort_index().items()},
        "per_year_with_value": {y: int(n) for y, n in year[has].value_counts().sort_index().items()},
        "districts": int(obs["region_id"].nunique()),
        "provinces": sorted(obs["province"].dropna().astype(str).replace("", np.nan).dropna().unique().tolist()),
        "rows_per_district": obs["region_id"].value_counts().describe().round(1).to_dict(),
        "quality_status": {str(k) if k else "(unscored)": int(v) for k, v in obs["quality_status"].value_counts().items()},
    }


# ----------------------------------------------------------------- report
def pct(x):
    return f"{100 * x:.1f}%"


def render(folder: str, files: list[dict], obs_report: dict | None) -> str:
    L = [f"# Export audit: `{folder}`", "", f"Generated {date.today().isoformat()} by `python -m audit.export_audit`.", ""]
    if obs_report:
        b, d, c = obs_report["breakdown"], obs_report["duplicates"], obs_report["coverage"]
        L += ["## Summary", "",
              f"- **{b['rows']:,} observation rows**, {b['rows_with_value']:,} with a value "
              f"({pct(b['rows_with_value'] / max(b['rows'], 1))}); {b['districts']} districts; provinces: {', '.join(b['provinces'])}.",
              f"- Primary-key duplicates: **{d['primary_key_duplicates']:,}**; exact duplicate rows: **{obs_report['exact_duplicate_rows']:,}**.",
              ""]
        L += ["## Coverage against each product's schedule", "",
              "Share of expected (district, date) slots that have a value. Expected = 119 districts × "
              "every scheduled date from 1 Jan 2016 to the product's last date.", "",
              "| Dataset | Metric | Every | " + " | ".join(str(y) for y in range(2016, 2027)) + " |",
              "|---|---|---|" + "---|" * 11]
        for ds in SCHEDULED:
            r = c.get(ds, {})
            py = r.get("per_year", {})
            L.append(f"| {ds} | {r.get('metric')} | {r.get('interval_days', '-')} d | " +
                     " | ".join(pct(py[y]["coverage"]) if y in py else "–" for y in range(2016, 2027)) + " |")
        L += ["", "Scene-based products (no fixed schedule; rows with a value, districts covered):", "",
              "| Dataset | " + " | ".join(str(y) for y in range(2016, 2027)) + " |", "|---|" + "---|" * 11]
        for ds in SCENE_BASED:
            py = c.get(ds, {}).get("per_year", {})
            L.append(f"| {ds} | " + " | ".join(f"{py[y]['rows_with_value']:,} ({py[y]['districts']})" if y in py else "–"
                                              for y in range(2016, 2027)) + " |")
        weak = {ds: c[ds].get("districts_below_90pct_of_median") for ds in SCHEDULED if c.get(ds, {}).get("districts_below_90pct_of_median")}
        L += ["", "Districts with under 90% of the median number of dates: " +
              (", ".join(f"{ds}: {len(v)} ({', '.join(v[:8])}{'…' if len(v) > 8 else ''})" for ds, v in weak.items()) or "none") + ".", ""]
        L += ["## Rows per dataset", "", "| Dataset | Rows | With a value | Null share |", "|---|---|---|---|"]
        L += [f"| {ds} | {v['rows']:,} | {v['with_value']:,} | {pct(1 - v['with_value'] / max(v['rows'], 1))} |"
              for ds, v in b["per_dataset"].items()]
        L += ["", "## Null share per metric", "", "| Dataset / metric | Rows | Null share |", "|---|---|---|"]
        L += [f"| {k} | {v['rows']:,} | {pct(v['null_share'])} |" for k, v in b["per_metric"].items()]
        L += ["", "## Rows per year", "", "| Year | Rows | With a value |", "|---|---|---|"]
        L += [f"| {y} | {n:,} | {b['per_year_with_value'].get(y, 0):,} |" for y, n in b["per_year"].items()]
        L += ["", "## Duplicates", "",
              f"- Same primary key (observation_timestamp, observation_key): {d['primary_key_duplicates']:,}",
              f"- Identical rows (all columns): {obs_report['exact_duplicate_rows']:,}",
              "- Several valued rows for the same (dataset, district, date, metric):", ""]
        L += [f"  - {ds}: {v['groups_with_several_rows']:,} groups, {v['rows_in_them']:,} rows"
              + (" (expected: several scenes per day)" if ds in SCENE_BASED else " (**check**: one value per date expected)")
              for ds, v in d["same_region_date_metric_groups"].items()] or ["  - none"]
        L += ["", f"Rows per district: {json.dumps(b['rows_per_district'])}",
              f"Quality status: {json.dumps(b['quality_status'])}", ""]
    L += ["## All files", "", "| File | Rows | Columns | Date span | Datasets | Regions |", "|---|---|---|---|---|---|"]
    for f in files:
        span = f"{f.get('date_min', '')} – {f.get('date_max', '')} ({f.get('date_column')})" if f.get("date_column") else "–"
        L.append(f"| {f['file']} | {f['rows']:,} | {len(f['columns'])} | {span} | {f.get('unique_dataset', '–')} | "
                 f"{f.get('unique_region_id', '–')} |")
    L.append("")
    return "\n".join(L)


def extract_clean(obs: pd.DataFrame, out: Path) -> dict:
    clean = obs[obs["value"] != ""].drop_duplicates(["observation_timestamp", "observation_key"]).copy()
    clean["observation_date"] = pd.to_datetime(clean["observation_date"])
    clean["value"] = clean["value"].astype("float64")
    clean = clean.sort_values(["dataset", "region_id", "observation_date", "metric"]).reset_index(drop=True)
    clean.to_parquet(out, index=False)
    return {"rows": int(len(clean)), "file": str(out), "mb": round(out.stat().st_size / 1e6, 1)}


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--folder", default="combined_exports_v5", help="Export folder at the repo root")
    parser.add_argument("--extract", action="store_true", help="Also write observations_clean.parquet")
    args = parser.parse_args(argv)
    folder = REPO_ROOT / args.folder
    out_dir = PACKAGE_DIR / "results" / "data_audit" / args.folder
    out_dir.mkdir(parents=True, exist_ok=True)

    files = []
    for path in sorted(folder.glob("*.csv.gz")):
        if path.name == OBS_FILE:
            continue
        files.append(profile_file(path))
        print(f"  {path.name:<48} {files[-1]['rows']:>9,} rows")

    obs_report = None
    obs_path = folder / OBS_FILE
    if obs_path.exists():
        print(f"reading {OBS_FILE} ...", flush=True)
        obs, extra = load_observations(obs_path)
        obs_report = {**extra, "duplicates": duplicates(obs), "coverage": coverage(obs), "breakdown": breakdowns(obs)}
        files.insert(0, {"file": OBS_FILE, "rows": len(obs), "columns": extra["all_columns"],
                         "date_column": "observation_date", "date_min": obs["observation_date"].min(),
                         "date_max": obs["observation_date"].max(), "unique_dataset": int(obs["dataset"].nunique()),
                         "unique_region_id": int(obs["region_id"].nunique())})
        if args.extract:
            obs_report["extract"] = extract_clean(obs, out_dir / "observations_clean.parquet")
            print(f"extract: {obs_report['extract']}")

    (out_dir / "export_audit.json").write_text(json.dumps({"folder": args.folder, "files": files,
                                                            "observations": obs_report}, indent=1, default=str))
    report = render(args.folder, files, obs_report)
    (out_dir / "export_audit.md").write_text(report, encoding="utf-8")
    print(f"wrote {out_dir / 'export_audit.md'}")


if __name__ == "__main__":
    main()
