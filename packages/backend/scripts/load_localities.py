"""Load official tehsil / union council / mouza / village boundaries.

gv_admin_localities is created empty: this project holds no reliable dataset
below district level, and the field-operations API says so rather than
inventing one. This script loads a file an authority supplies (for example a
PBS or provincial Board of Revenue GeoJSON export) so the locality search in
Field Operations and Explore My District starts working.

Nothing is generated: every row is a feature from the file, with its own
geometry. Each feature is matched to a district by PostGIS (the district that
contains a point on its surface). A feature that falls in no stored district
is skipped and reported, never forced into one.

Usage (from packages/backend, with DATABASE_URL in .env):
    python -m scripts.load_localities FILE.geojson --level tehsil \\
        --source "PBS 2023 tehsil boundaries" --name-field TEHSIL \\
        [--id-field TEHSIL_ID] [--alt-field NAME_UR] [--parent-field DISTRICT] \\
        [--dry-run]

The file must be GeoJSON in WGS84 (EPSG:4326). Reloading the same source
updates rows in place (unique on level + source + source_id).
"""
import argparse
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import text

from app.db.database import engine

LEVELS = ("tehsil", "union_council", "mouza", "village")

UPSERT = text("""
WITH g AS (
  SELECT ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:geom), 4326)) AS geom
), d AS (
  SELECT public.gv_district_at(ST_X(ST_PointOnSurface(g.geom)), ST_Y(ST_PointOnSurface(g.geom))) AS region_id FROM g
)
INSERT INTO gv_admin_localities (level, name, name_alt, parent_name, region_id, geom, source, source_id)
SELECT :level, :name, :alt, :parent, d.region_id, g.geom, :source, :sid
  FROM g, d
 WHERE d.region_id IS NOT NULL
ON CONFLICT (level, source, source_id) DO UPDATE
   SET name = EXCLUDED.name, name_alt = EXCLUDED.name_alt, parent_name = EXCLUDED.parent_name,
       region_id = EXCLUDED.region_id, geom = EXCLUDED.geom, loaded_at = now()
RETURNING region_id
""")


def _prop(props: dict, field: str | None) -> str | None:
    if not field:
        return None
    value = props.get(field)
    return None if value is None or str(value).strip() == "" else str(value).strip()[:200]


async def load(args: argparse.Namespace) -> int:
    data = json.loads(Path(args.file).read_text(encoding="utf-8"))
    features = data.get("features") if data.get("type") == "FeatureCollection" else None
    if not features:
        print("Not a GeoJSON FeatureCollection with features.", file=sys.stderr)
        return 1
    crs = (data.get("crs") or {}).get("properties", {}).get("name", "")
    if crs and "4326" not in crs and "CRS84" not in crs:
        print(f"File CRS is {crs}; reproject to EPSG:4326 first.", file=sys.stderr)
        return 1

    loaded = skipped_no_name = skipped_no_geom = skipped_outside = 0
    async with engine.connect() as conn:
        tx = await conn.begin()
        for i, feature in enumerate(features):
            props = feature.get("properties") or {}
            geom = feature.get("geometry")
            name = _prop(props, args.name_field)
            if not name:
                skipped_no_name += 1
                continue
            if not geom or geom.get("type") not in ("Polygon", "MultiPolygon", "Point"):
                skipped_no_geom += 1
                continue
            sid = _prop(props, args.id_field) or f"feature-{i}"
            row = (await conn.execute(UPSERT, {
                "geom": json.dumps(geom), "level": args.level, "name": name,
                "alt": _prop(props, args.alt_field), "parent": _prop(props, args.parent_field),
                "source": args.source[:255], "sid": sid[:128],
            })).first()
            if row is None:
                skipped_outside += 1
            else:
                loaded += 1
        if args.dry_run:
            await tx.rollback()
        else:
            await tx.commit()

    print(f"{'Would load' if args.dry_run else 'Loaded'} {loaded} {args.level} feature(s) from {args.source!r}.")
    print(f"Skipped: {skipped_no_name} without a name, {skipped_no_geom} without usable geometry, "
          f"{skipped_outside} outside every stored district boundary.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file")
    parser.add_argument("--level", required=True, choices=LEVELS)
    parser.add_argument("--source", required=True, help="Who published the file, and which edition")
    parser.add_argument("--name-field", required=True)
    parser.add_argument("--id-field")
    parser.add_argument("--alt-field")
    parser.add_argument("--parent-field")
    parser.add_argument("--dry-run", action="store_true", help="Run every insert, then roll back")
    return asyncio.run(load(parser.parse_args()))


if __name__ == "__main__":
    sys.exit(main())
