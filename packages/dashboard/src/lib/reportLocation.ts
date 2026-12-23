// packages/dashboard/src/lib/reportLocation.ts
//
// Where a field report was observed: the point picked on the map, from the
// device GPS, or typed in; which assigned district it falls in; and the
// place name around it (village / town, then larger areas).
//
// Place names come from OpenStreetMap's Nominatim reverse geocoder: it is
// free, keyless and has the village names our own boundaries do not. It
// receives only the point's coordinates. Its usage policy allows at most one
// request per second, so lookups are made only when the point changes and
// are cached.

/** Picked on the map, from the device GPS, or typed in the form. */
export type PinSource = 'map' | 'gps' | 'typed'

export interface ReportPin {
  lat: number
  lng: number
  source: PinSource
}

type Ring = number[][]
interface Geometry {
  type: string
  coordinates?: unknown
}
interface RegionFeature {
  geometry: Geometry | null
  properties?: Record<string, unknown> | null
}

/** Ray casting; `ring` is [lng, lat] pairs as in GeoJSON. */
function inRing(lng: number, lat: number, ring: Ring): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Outer ring in, holes out. */
function inPolygon(lng: number, lat: number, rings: Ring[]): boolean {
  if (!rings.length || !inRing(lng, lat, rings[0])) return false
  return !rings.slice(1).some((hole) => inRing(lng, lat, hole))
}

/** The id of the region containing the point, or null when it is in none of them. */
export function regionAt(features: RegionFeature[], lat: number, lng: number): string | null {
  for (const f of features) {
    const g = f.geometry
    const id = f.properties?.region_id
    if (!g || (typeof id !== 'string' && typeof id !== 'number')) continue
    if (g.type === 'Polygon' && inPolygon(lng, lat, g.coordinates as Ring[])) return String(id)
    if (g.type === 'MultiPolygon' && (g.coordinates as Ring[][]).some((p) => inPolygon(lng, lat, p))) {
      return String(id)
    }
  }
  return null
}

/** Both typed coordinates as numbers inside the valid range, else null. */
export function parsePin(latText: string, lngText: string): { lat: number; lng: number } | null {
  if (!latText.trim() || !lngText.trim()) return null
  const lat = Number(latText)
  const lng = Number(lngText)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

/** OpenStreetMap address fields. In Pakistan a tehsil is `municipality` or
 *  `subdistrict`, a district `county`, a division `state_district`. */
export interface NominatimAddress {
  hamlet?: string
  village?: string
  neighbourhood?: string
  suburb?: string
  town?: string
  city?: string
  municipality?: string
  subdistrict?: string
  county?: string
  state_district?: string
  state?: string
}

/** "Village or area, town, tehsil, district, province", without repeats
 *  (the division is left out). */
export function formatPlace(address: NominatimAddress | null | undefined): string | null {
  if (!address) return null
  const parts = [
    address.hamlet ?? address.village ?? address.neighbourhood ?? address.suburb,
    address.town ?? address.city,
    address.municipality ?? address.subdistrict,
    address.county,
    address.state,
  ]
    .map((p) => p?.trim())
    .filter((p): p is string => Boolean(p))
  const unique = parts.filter((p, i) => parts.findIndex((q) => q.toLowerCase() === p.toLowerCase()) === i)
  return unique.length ? unique.join(', ') : null
}

const cache = new Map<string, string | null>()

/** Place name around a point; null when the service knows none. Throws on network errors. */
export async function placeName(lat: number, lng: number, signal?: AbortSignal): Promise<string | null> {
  // ~10 m: points this close share a name and a lookup.
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`
  if (cache.has(key)) return cache.get(key) ?? null
  const url =
    'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&accept-language=en' +
    `&lat=${encodeURIComponent(lat.toFixed(6))}&lon=${encodeURIComponent(lng.toFixed(6))}`
  const res = await fetch(url, { signal, headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`Place lookup failed (${res.status})`)
  const body = (await res.json()) as { address?: NominatimAddress; error?: string }
  const name = body.error ? null : formatPlace(body.address)
  cache.set(key, name)
  return name
}
