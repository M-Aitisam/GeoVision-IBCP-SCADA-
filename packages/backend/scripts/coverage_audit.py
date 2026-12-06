"""Historical coverage audit: what is genuinely stored, by layer, year, place.

    python scripts/coverage_audit.py                       # writes docs/HISTORICAL_COVERAGE_AUDIT.{json,md}
    python scripts/coverage_audit.py --transaction-pooler  # when the app holds the session pooler's slots
    python scripts/coverage_audit.py --stdout              # print the summary, write nothing

Read-only. Every figure is a count over stored rows; a value that is NULL is
not counted (a scene with no usable pixels is not an observation), and a year
or month with no rows is reported missing, never filled in.

Layers audited:
  * satellite observations (live gee_satellite_observations + archived
    gv_history_observations, through the gv_all_observations view), per metric;
  * derived indicators: drought_scores (weekly Drought Score), gv_hazard_scores
    per hazard (drought, crop_stress = agricultural stress, heat_stress, flood,
    multi_hazard) and gv_flood_extent (flood events).
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

import asyncpg

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import settings  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_JSON = REPO_ROOT / "docs" / "HISTORICAL_COVERAGE_AUDIT.json"
OUT_MD = REPO_ROOT / "docs" / "HISTORICAL_COVERAGE_AUDIT.md"
FIRST_YEAR = 2016  # GEE_HISTORICAL_START of the archive

# Satellite layers the GIS uses, and the product each is read from.
OBSERVATION_LAYERS = [
    ("ndvi", "mod13q1", "NDVI (MODIS 16-day)"),
    ("evi", "mod13q1", "EVI (MODIS 16-day)"),
    ("rainfall_mm", "chirps", "Rainfall (CHIRPS daily)"),
    ("lst_day_c", "mod11a2", "Land surface temperature, day (MODIS 8-day)"),
    ("lst_night_c", "mod11a2", "Land surface temperature, night (MODIS 8-day)"),
    ("water_fraction", "sentinel1", "Surface water fraction (Sentinel-1 SAR)"),
    ("backscatter_vv", "sentinel1", "SAR backscatter VV (Sentinel-1)"),
    ("ndvi", "sentinel2", "NDVI (Sentinel-2 scenes)"),
]
DATE_CANDIDATES = ("observation_date", "reference_date", "score_date", "event_date", "window_end", "detected_on")


def _years(found: list[int], last_year: int) -> dict[str, Any]:
    expected = list(range(FIRST_YEAR, last_year + 1))
    return {"years_available": found, "missing_years": [y for y in expected if y not in found]}


async def _date_column(conn, table: str) -> str | None:
    cols = {r["column_name"] for r in await conn.fetch(
        "select column_name from information_schema.columns where table_schema='public' and table_name=$1", table)}
    return next((c for c in DATE_CANDIDATES if c in cols), None)


async def observation_layer(conn, metric: str, dataset: str, label: str, last_year: int) -> dict[str, Any]:
    where = "metric = $1 and dataset = $2 and value is not null"
    head = await conn.fetchrow(
        f"select min(observation_date) a, max(observation_date) b, count(*) n, count(distinct region_id) r, "
        f"count(*) filter (where source = 'archive') archived from gv_all_observations where {where}", metric, dataset)
    per_year = await conn.fetch(
        f"select extract(year from observation_date)::int y, count(*) n, count(distinct region_id) r, "
        f"array_agg(distinct extract(month from observation_date)::int order by extract(month from observation_date)::int) months "
        f"from gv_all_observations where {where} group by 1 order by 1", metric, dataset)
    per_province = await conn.fetch(
        f"select coalesce(province, '(unknown)') p, count(*) n, count(distinct region_id) r, "
        f"min(observation_date) a, max(observation_date) b, "
        f"count(distinct extract(year from observation_date)) years "
        f"from gv_all_observations where {where} group by 1 order by 1", metric, dataset)
    per_district = await conn.fetch(
        f"select region_id, max(district) district, max(province) province, count(*) n, "
        f"min(observation_date) a, max(observation_date) b, "
        f"array_agg(distinct extract(year from observation_date)::int) years "
        f"from gv_all_observations where {where} group by region_id", metric, dataset)
    years = [r["y"] for r in per_year]
    expected = set(range(FIRST_YEAR, last_year + 1))
    short = sorted(
        ({"region_id": d["region_id"], "district": d["district"], "province": d["province"],
          "missing_years": sorted(expected - set(d["years"]))} for d in per_district
         if expected - set(d["years"])),
        key=lambda d: (-len(d["missing_years"]), d["province"] or "", d["district"] or ""),
    )
    return {
        "layer": f"{dataset}/{metric}", "label": label, "kind": "raw satellite observation",
        "source": "gee_satellite_observations + gv_history_observations",
        "earliest": head["a"].isoformat() if head["a"] else None,
        "latest": head["b"].isoformat() if head["b"] else None,
        "valid_observations": head["n"], "archived_observations": head["archived"],
        "districts": head["r"], **_years(years, last_year),
        "by_year": [{"year": r["y"], "observations": r["n"], "districts": r["r"], "months": list(r["months"])} for r in per_year],
        "by_province": [{"province": r["p"], "observations": r["n"], "districts": r["r"], "years": r["years"],
                          "earliest": r["a"].isoformat(), "latest": r["b"].isoformat()} for r in per_province],
        "districts_with_missing_years": short,
    }


async def derived_layer(conn, table: str, label: str, last_year: int, where: str = "", args: tuple = ()) -> dict[str, Any]:
    if not await conn.fetchval("select to_regclass($1)", f"public.{table}"):
        return {"layer": table, "label": label, "status": "table missing"}
    col = await _date_column(conn, table)
    if col is None:
        return {"layer": table, "label": label, "status": "no date column"}
    cond = f"where {where}" if where else ""
    head = await conn.fetchrow(
        f"select min({col}) a, max({col}) b, count(*) n, count(distinct region_id) r from {table} {cond}", *args)
    per_year = await conn.fetch(
        f"select extract(year from {col})::int y, count(*) n, count(distinct {col}) dates from {table} {cond} group by 1 order by 1", *args)
    years = [r["y"] for r in per_year]
    return {
        "layer": table + (f"[{args[0]}]" if args else ""), "label": label, "kind": "derived (processed) indicator",
        "source": table, "date_column": col,
        "earliest": head["a"].isoformat() if head["a"] else None,
        "latest": head["b"].isoformat() if head["b"] else None,
        "records": head["n"], "districts": head["r"], **_years(years, last_year),
        "by_year": [{"year": r["y"], "records": r["n"], "distinct_dates": r["dates"]} for r in per_year],
    }


def markdown(report: dict[str, Any]) -> str:
    lines = [
        "# Historical Coverage Audit",
        "",
        f"Generated {report['generated_at']} from the live database by `packages/backend/scripts/coverage_audit.py`.",
        "Counts are stored, non-null rows only; nothing is estimated or filled in.",
        "",
        "## Satellite observations (raw)",
        "",
        "| Layer | Earliest | Latest | Valid observations | Districts | Years | Missing years |",
        "|---|---|---|---:|---:|---:|---|",
    ]
    for l in report["observations"]:
        lines.append(
            f"| {l['label']} | {l['earliest'] or '-'} | {l['latest'] or '-'} | {l['valid_observations']:,} | "
            f"{l['districts']} | {len(l['years_available'])} | {', '.join(map(str, l['missing_years'])) or 'none'} |")
    lines += ["", "## Derived indicators (processed)", "",
              "| Indicator | Earliest | Latest | Records | Districts | Years | Missing years |",
              "|---|---|---|---:|---:|---:|---|"]
    for l in report["derived"]:
        if "records" not in l:
            lines.append(f"| {l['label']} | - | - | - | - | - | {l.get('status')} |")
            continue
        lines.append(
            f"| {l['label']} | {l['earliest'] or '-'} | {l['latest'] or '-'} | {l['records']:,} | {l['districts']} | "
            f"{len(l['years_available'])} | {', '.join(map(str, l['missing_years'])) or 'none'} |")
    lines += ["", "## By year (valid observations; districts in brackets)", ""]
    years = sorted({y["year"] for l in report["observations"] for y in l["by_year"]})
    lines.append("| Layer | " + " | ".join(map(str, years)) + " |")
    lines.append("|---|" + "---:|" * len(years))
    for l in report["observations"]:
        by = {y["year"]: y for y in l["by_year"]}
        lines.append(f"| {l['label']} | " + " | ".join(
            f"{by[y]['observations']:,} ({by[y]['districts']})" if y in by else "—" for y in years) + " |")
    lines += ["", "## By province", ""]
    for l in report["observations"]:
        if not l["by_province"]:
            continue
        lines.append(f"**{l['label']}:** " + "; ".join(
            f"{p['province']} {p['observations']:,} obs, {p['districts']} districts, {p['years']} years"
            for p in l["by_province"]))
        lines.append("")
    lines += ["## Districts with missing years", ""]
    for l in report["observations"]:
        short = l["districts_with_missing_years"]
        lines.append(f"- **{l['label']}:** " + (
            "every district has every year." if not short else
            f"{len(short)} of {l['districts']} districts miss at least one year "
            f"(worst: {', '.join(f'{d['district']} ({len(d['missing_years'])})' for d in short[:5])})."))
    lines += ["", "## Not available in this project", "",
              "- **NDWI**: no NDWI metric is ingested, and Sentinel-2 is stored without the green/SWIR bands needed to "
              "derive it. Surface water is represented by Sentinel-1 `water_fraction` instead.", ""]
    return "\n".join(lines)


async def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--transaction-pooler", action="store_true", help="connect through port 6543")
    parser.add_argument("--stdout", action="store_true", help="print the Markdown summary, write no files")
    args = parser.parse_args()

    dsn = settings.DATABASE_URL.replace("postgresql+asyncpg://", "postgresql://", 1)
    if args.transaction_pooler:
        dsn = dsn.replace(":5432/", ":6543/")
    conn = await asyncpg.connect(dsn, statement_cache_size=0)
    last_year = datetime.now(timezone.utc).year
    try:
        await conn.execute("set statement_timeout = '10min'")
        observations = [await observation_layer(conn, m, d, label, last_year) for m, d, label in OBSERVATION_LAYERS]
        derived = [
            await derived_layer(conn, "drought_scores", "Weekly Drought Score", last_year),
            await derived_layer(conn, "gv_hazard_scores", "Hazard: drought", last_year, "hazard = $1", ("drought",)),
            await derived_layer(conn, "gv_hazard_scores", "Hazard: agricultural (crop) stress", last_year, "hazard = $1", ("crop_stress",)),
            await derived_layer(conn, "gv_hazard_scores", "Hazard: flood", last_year, "hazard = $1", ("flood",)),
            await derived_layer(conn, "gv_hazard_scores", "Hazard: combined (multi-hazard)", last_year, "hazard = $1", ("multi_hazard",)),
            await derived_layer(conn, "gv_flood_extent", "Flood extent (events)", last_year),
        ]
    finally:
        await conn.close()

    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "first_year_of_record": FIRST_YEAR,
        "observations": observations,
        "derived": derived,
        "not_available": {"ndwi": "not ingested; Sentinel-2 green/SWIR bands are not stored"},
    }
    text = markdown(report)
    if args.stdout:
        print(text)
        return 0
    OUT_JSON.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    OUT_MD.write_text(text, encoding="utf-8")
    print(f"wrote {OUT_JSON.relative_to(REPO_ROOT)} and {OUT_MD.relative_to(REPO_ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
