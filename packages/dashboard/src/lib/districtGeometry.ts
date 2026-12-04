// packages/dashboard/src/lib/districtGeometry.ts
//
// Geometry derived from the district boundaries the backend serves
// (/geovision/regions/geometry: FAO GAUL 2015 level 2, simplified to ~1 km).
// Nothing here adds or moves a boundary. Province and national borders are
// the district edges themselves, picked out by what lies on their other side,
// because the project stores no separate province polygons.
//
// Coordinates are WGS84 longitude/latitude (EPSG:4326), as GeoJSON requires
// and as both Leaflet and MapLibre take them.
import type { Feature, FeatureCollection, MultiLineString, Point, Position } from 'geojson'

type Ring = Position[]
type PolygonRings = Ring[] // outer ring, then holes

export interface District {
  id: string
  name: string
  province: string | null
  polygons: PolygonRings[]
  bbox: [number, number, number, number] // minLon, minLat, maxLon, maxLat
}

/** Polygonal districts from a boundary FeatureCollection; other geometry is skipped. */
export function districtsFrom(fc: FeatureCollection | undefined): District[] {
  const out: District[] = []
  for (const f of fc?.features ?? []) {
    const g = f?.geometry as { type?: string; coordinates?: unknown } | null
    let polygons: PolygonRings[] = []
    if (g?.type === 'Polygon') polygons = [g.coordinates as PolygonRings]
    else if (g?.type === 'MultiPolygon') polygons = g.coordinates as PolygonRings[]
    else continue
    polygons = polygons
      .filter((p) => Array.isArray(p) && p.length > 0 && p[0].length >= 3)
      // GeoJSON rings are closed (last = first); close any that are not, so
      // every edge, including the closing one, is walked.
      .map((p) =>
        p.map((ring) => {
          const [f, l] = [ring[0], ring[ring.length - 1]]
          return f[0] === l[0] && f[1] === l[1] ? ring : [...ring, f]
        })
      )
    if (polygons.length === 0) continue
    const props = (f.properties ?? {}) as { region_id?: string; name?: string; district?: string; province?: string | null }
    const id = String(props.region_id ?? '')
    if (!id) continue
    let minLon = Infinity
    let minLat = Infinity
    let maxLon = -Infinity
    let maxLat = -Infinity
    for (const poly of polygons) {
      for (const [lon, lat] of poly[0]) {
        if (lon < minLon) minLon = lon
        if (lon > maxLon) maxLon = lon
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
      }
    }
    out.push({
      id,
      name: props.name ?? props.district ?? id,
      province: props.province ?? null,
      polygons,
      bbox: [minLon, minLat, maxLon, maxLat],
    })
  }
  return out
}

/**
 * Edges of a ring bucketed by latitude band, so a point-in-polygon test only
 * looks at the edges its horizontal ray can cross. Border derivation runs a
 * few hundred thousand such tests; scanning every vertex each time is
 * quadratic in district size.
 */
interface RingIndex {
  ring: Ring
  minLat: number
  step: number
  buckets: number[][]
}

const ringIndexCache = new WeakMap<Ring, RingIndex>()

function ringIndex(ring: Ring): RingIndex {
  const cached = ringIndexCache.get(ring)
  if (cached) return cached
  let minLat = Infinity
  let maxLat = -Infinity
  for (const p of ring) {
    if (p[1] < minLat) minLat = p[1]
    if (p[1] > maxLat) maxLat = p[1]
  }
  const count = Math.max(1, Math.min(512, Math.floor(ring.length / 4)))
  const step = Math.max((maxLat - minLat) / count, 1e-9)
  const buckets: number[][] = Array.from({ length: count }, () => [])
  for (let i = 0; i < ring.length - 1; i += 1) {
    const y1 = ring[i][1]
    const y2 = ring[i + 1][1]
    const lo = Math.max(0, Math.floor((Math.min(y1, y2) - minLat) / step))
    const hi = Math.min(count - 1, Math.floor((Math.max(y1, y2) - minLat) / step))
    for (let b = lo; b <= hi; b += 1) buckets[b].push(i)
  }
  const index = { ring, minLat, step, buckets }
  ringIndexCache.set(ring, index)
  return index
}

function inRing(lon: number, lat: number, ring: Ring): boolean {
  const { minLat, step, buckets } = ringIndex(ring)
  const b = Math.floor((lat - minLat) / step)
  if (b < 0 || b >= buckets.length) return false
  let inside = false
  for (const i of buckets[b]) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[i + 1]
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Even-odd test over every ring, so holes are respected. */
export function containsPoint(d: District, lon: number, lat: number): boolean {
  const [minLon, minLat, maxLon, maxLat] = d.bbox
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return false
  let inside = false
  for (const poly of d.polygons) {
    for (const ring of poly) {
      if (inRing(lon, lat, ring)) inside = !inside
    }
  }
  return inside
}

function districtAt(districts: District[], lon: number, lat: number, skip: District): District | null {
  for (const d of districts) {
    if (d !== skip && containsPoint(d, lon, lat)) return d
  }
  return null
}

/**
 * Probe distances, in degrees, for "what is on the other side of this edge".
 * Neighbouring districts were simplified independently, so a shared border
 * can have a gap of up to about the 1 km tolerance between the two copies;
 * the second, wider probe steps over it before an edge is called external.
 */
const PROBES_DEG = [0.02, 0.06]

export interface DerivedBorders {
  /** Edges where the neighbouring district is in another province. Each drawn once. */
  province: FeatureCollection<MultiLineString>
  /** Edges with no district on the other side: the outer edge of the mapped area. */
  outer: FeatureCollection<MultiLineString>
}

/**
 * Province and outer borders from district polygons.
 *
 * Every polygon edge is probed a short distance to either side. The side that
 * is not inside the district itself is the far side; the district found there
 * decides the edge: same province → internal (not drawn), other province →
 * province border, nothing → outer border. A province border is kept from one
 * side only (the alphabetically first province), so it is not drawn twice.
 */
export function deriveBorders(districts: District[]): DerivedBorders {
  const provinceLines: Position[][] = []
  const outerLines: Position[][] = []

  for (const d of districts) {
    for (const poly of d.polygons) {
      for (const ring of poly) {
        // Consecutive edges of the same kind join into one line.
        const run: { kind: 'province' | 'outer' | null; line: Position[] } = { kind: null, line: [] }
        const flush = () => {
          if (run.kind && run.line.length >= 2) {
            ;(run.kind === 'province' ? provinceLines : outerLines).push(run.line)
          }
          run.kind = null
          run.line = []
        }
        for (let i = 0; i < ring.length - 1; i += 1) {
          const a = ring[i]
          const b = ring[i + 1]
          const kind = classifyEdge(districts, d, a, b)
          if (kind === null) {
            flush()
          } else if (run.kind === kind) {
            run.line.push(b)
          } else {
            flush()
            run.kind = kind
            run.line = [a, b]
          }
        }
        flush()
      }
    }
  }

  const collection = (lines: Position[][]): FeatureCollection<MultiLineString> => ({
    type: 'FeatureCollection',
    features: lines.length
      ? [{ type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: lines } }]
      : [],
  })
  return { province: collection(provinceLines), outer: collection(outerLines) }
}

function classifyEdge(
  districts: District[],
  own: District,
  a: Position,
  b: Position
): 'province' | 'outer' | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const midLat = (a[1] + b[1]) / 2
  // Work in locally-isotropic units: a degree of longitude is cos(lat) of a
  // degree of latitude, which matters for the normal's direction at 24–37°N.
  const k = Math.cos((midLat * Math.PI) / 180)
  const ex = dx * k
  const len = Math.hypot(ex, dy)
  if (len === 0) return null
  const nx = -dy / len / k // back to degrees of longitude
  const ny = ex / len
  const mx = (a[0] + b[0]) / 2
  const my = midLat

  for (const step of PROBES_DEG) {
    const left: [number, number] = [mx + nx * step, my + ny * step]
    const right: [number, number] = [mx - nx * step, my - ny * step]
    const leftOwn = containsPoint(own, left[0], left[1])
    const rightOwn = containsPoint(own, right[0], right[1])
    // Far side(s): whichever probe is not inside the district itself.
    const far = [leftOwn ? null : left, rightOwn ? null : right].filter(Boolean) as Array<[number, number]>
    if (far.length === 0) return null // a sliver narrower than the probe; leave it
    for (const p of far) {
      const other = districtAt(districts, p[0], p[1], own)
      if (other) {
        if (other.province === own.province) return null
        // Keep a province border from one side only.
        return (own.province ?? '') < (other.province ?? '') ? 'province' : null
      }
    }
  }
  return 'outer'
}

/** Signed planar area of a ring in square degrees (sign = orientation). */
function ringArea(ring: Ring): number {
  let sum = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1])
  }
  return sum / 2
}

function ringCentroid(ring: Ring): [number, number] {
  let a = 0
  let cx = 0
  let cy = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
    a += f
    cx += (ring[j][0] + ring[i][0]) * f
    cy += (ring[j][1] + ring[i][1]) * f
  }
  if (a === 0) return [ring[0][0], ring[0][1]]
  return [cx / (3 * a), cy / (3 * a)]
}

/**
 * A point inside the district for its name label: the centroid of its largest
 * part when that falls inside (most districts), otherwise the interior grid
 * point closest to it (crescent-shaped districts).
 */
export function labelPoint(d: District): [number, number] {
  let largest = d.polygons[0]
  let best = -Infinity
  for (const poly of d.polygons) {
    const area = Math.abs(ringArea(poly[0]))
    if (area > best) {
      best = area
      largest = poly
    }
  }
  const c = ringCentroid(largest[0])
  if (containsPoint(d, c[0], c[1])) return c
  const [minLon, minLat, maxLon, maxLat] = d.bbox
  let pick: [number, number] | null = null
  let pickDist = Infinity
  const N = 24
  for (let i = 1; i < N; i += 1) {
    for (let j = 1; j < N; j += 1) {
      const lon = minLon + ((maxLon - minLon) * i) / N
      const lat = minLat + ((maxLat - minLat) * j) / N
      if (!containsPoint(d, lon, lat)) continue
      const dist = (lon - c[0]) ** 2 + (lat - c[1]) ** 2
      if (dist < pickDist) {
        pickDist = dist
        pick = [lon, lat]
      }
    }
  }
  return pick ?? [largest[0][0][0], largest[0][0][1]]
}

/** Name labels as GeoJSON points, one per district. */
export function labelPoints(districts: District[]): FeatureCollection<Point> {
  return {
    type: 'FeatureCollection',
    features: districts.map(
      (d): Feature<Point> => ({
        type: 'Feature',
        properties: { region_id: d.id, label: shortName(d.name) },
        geometry: { type: 'Point', coordinates: labelPoint(d) },
      })
    ),
  }
}

/** "Nasirabad District" → "Nasirabad", for labels only. */
export function shortName(name: string): string {
  return name.replace(/\s+District$/i, '').trim() || name
}

/** Bounds of a set of districts: [[minLon, minLat], [maxLon, maxLat]]. */
export function boundsOf(districts: District[]): [[number, number], [number, number]] | null {
  if (districts.length === 0) return null
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  for (const d of districts) {
    minLon = Math.min(minLon, d.bbox[0])
    minLat = Math.min(minLat, d.bbox[1])
    maxLon = Math.max(maxLon, d.bbox[2])
    maxLat = Math.max(maxLat, d.bbox[3])
  }
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ]
}
