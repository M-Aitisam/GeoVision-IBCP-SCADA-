"""Geometry input checks that need no database.

These run before any SQL so a malformed polygon gets a precise message. They
are not the containment authority: whether a point or polygon lies in a
district is decided by PostGIS against the stored GAUL boundaries (trigger
gv_inspection_validate, migration 0025).

Area here is the spherical-excess formula on the WGS84 mean radius, the same
one the dashboard uses for its live preview (lib/fieldops.ts), so the number an
officer sees while drawing agrees with what is checked; the stored area is
recomputed by PostGIS on the ellipsoid (ST_Area(geography)).
"""
from __future__ import annotations

import math
from typing import Any

EARTH_RADIUS_M = 6_371_008.8
#: Vertex cap for a hand-drawn boundary: a field drawn by clicking never needs
#: more, and the cap keeps one request from carrying megabytes of coordinates.
MAX_VERTICES = 2_000
#: Largest hand-drawn inspection area. AI flood patches are taken as the
#: detector produced them and are not subject to this.
MAX_MANUAL_AREA_HA = 50_000.0
MIN_AREA_HA = 0.01  # 100 m², below which it is a mis-click, not a field

#: GPS quality bands for the reported horizontal accuracy (metres, 68%).
GPS_GOOD_M = 20.0
GPS_FAIR_M = 50.0


class GeometryError(ValueError):
    pass


def check_point(lat: float, lon: float) -> tuple[float, float]:
    if lat is None or lon is None:
        raise GeometryError("latitude and longitude are both required")
    if not (-90.0 <= lat <= 90.0) or not (-180.0 <= lon <= 180.0):
        raise GeometryError("coordinates are out of range")
    if math.isnan(lat) or math.isnan(lon):
        raise GeometryError("coordinates are not numbers")
    return float(lat), float(lon)


def _ring(raw: Any) -> list[list[float]]:
    if not isinstance(raw, list) or len(raw) < 3:
        raise GeometryError("a polygon ring needs at least three corners")
    ring: list[list[float]] = []
    for pos in raw:
        if not isinstance(pos, (list, tuple)) or len(pos) < 2:
            raise GeometryError("each corner must be [longitude, latitude]")
        lon, lat = pos[0], pos[1]
        if not isinstance(lon, (int, float)) or not isinstance(lat, (int, float)):
            raise GeometryError("each corner must be [longitude, latitude]")
        check_point(float(lat), float(lon))
        ring.append([float(lon), float(lat)])
    if ring[0] != ring[-1]:
        ring.append(list(ring[0]))
    distinct = {tuple(p) for p in ring}
    if len(distinct) < 3:
        raise GeometryError("a polygon needs at least three distinct corners")
    return ring


def normalise_polygon(geometry: Any) -> dict[str, Any]:
    """A Polygon or MultiPolygon with closed rings, as a MultiPolygon."""
    if not isinstance(geometry, dict):
        raise GeometryError("boundary must be a GeoJSON Polygon or MultiPolygon")
    kind = geometry.get("type")
    coords = geometry.get("coordinates")
    if kind == "Polygon":
        polygons = [coords]
    elif kind == "MultiPolygon":
        polygons = coords
    else:
        raise GeometryError("boundary must be a GeoJSON Polygon or MultiPolygon")
    if not isinstance(polygons, list) or not polygons:
        raise GeometryError("boundary has no coordinates")
    out = []
    total = 0
    for poly in polygons:
        if not isinstance(poly, list) or not poly:
            raise GeometryError("boundary has an empty polygon")
        rings = [_ring(r) for r in poly]
        total += sum(len(r) for r in rings)
        out.append(rings)
    if total > MAX_VERTICES:
        raise GeometryError(f"boundary has {total} corners; at most {MAX_VERTICES} are accepted")
    return {"type": "MultiPolygon", "coordinates": out}


def _ring_area_m2(ring: list[list[float]]) -> float:
    # Chamberlain & Duquette, "Some algorithms for polygons on a sphere" (JPL 2007),
    # as used by Leaflet.draw / turf.
    total = 0.0
    n = len(ring)
    if n < 4:
        return 0.0
    for i in range(n - 1):
        lon1, lat1 = ring[i]
        lon2, lat2 = ring[i + 1]
        total += math.radians(lon2 - lon1) * (2 + math.sin(math.radians(lat1)) + math.sin(math.radians(lat2)))
    return abs(total * EARTH_RADIUS_M * EARTH_RADIUS_M / 2.0)


def area_ha(multipolygon: dict[str, Any]) -> float:
    total = 0.0
    for poly in multipolygon["coordinates"]:
        if not poly:
            continue
        outer = _ring_area_m2(poly[0])
        holes = sum(_ring_area_m2(r) for r in poly[1:])
        total += max(outer - holes, 0.0)
    return total / 10_000.0


def check_manual_area(multipolygon: dict[str, Any]) -> float:
    ha = area_ha(multipolygon)
    if ha < MIN_AREA_HA:
        raise GeometryError("the boundary encloses almost no area; draw at least three separate corners")
    if ha > MAX_MANUAL_AREA_HA:
        raise GeometryError(
            f"the boundary encloses {ha:,.0f} ha; a single inspection is limited to {MAX_MANUAL_AREA_HA:,.0f} ha"
        )
    return ha


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(a))


def gps_quality(accuracy_m: float | None) -> str:
    """good / fair / poor / unknown. Poor means the fix must not be treated as the land's position."""
    if accuracy_m is None:
        return "unknown"
    if accuracy_m <= GPS_GOOD_M:
        return "good"
    if accuracy_m <= GPS_FAIR_M:
        return "fair"
    return "poor"


POSITION_SOURCES = ("gps", "map_pin", "coordinates", "ai_polygon", "locality")


def check_position_source(source: str, accuracy_m: float | None, adjusted: bool) -> None:
    if source not in POSITION_SOURCES:
        raise GeometryError(f"position_source must be one of {list(POSITION_SOURCES)}")
    if source == "gps" and accuracy_m is None:
        raise GeometryError("a GPS position must carry the accuracy the device reported")
    if source == "gps" and adjusted:
        raise GeometryError("a manually adjusted position is a map pin, not a GPS fix (send position_source=map_pin)")
