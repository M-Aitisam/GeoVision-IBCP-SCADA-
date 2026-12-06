// packages/dashboard/src/lib/fieldops.ts
//
// Pure helpers for Field Operations: area and distance, GPS quality, status
// and marker vocabulary, navigation links. No React, no Leaflet, so every rule
// here is unit-tested (fieldops.test.ts).
//
// The area formula is the spherical-excess one the backend uses for its input
// check (app/services/fieldops/geo.py). The figure shown while drawing is a
// preview; the stored area is computed by PostGIS on the ellipsoid.
import type { BadgeTone } from '@/components/ui/Badge'

export const EARTH_RADIUS_M = 6_371_008.8
export const GPS_GOOD_M = 20
export const GPS_FAIR_M = 50
export const HA_PER_ACRE = 0.40468564224

export type LngLat = [number, number]

const rad = (d: number) => (d * Math.PI) / 180

/** Area of one closed or open ring of [lon, lat] in square metres. */
export function ringAreaM2(ring: LngLat[]): number {
  const pts = ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])
    ? [...ring, ring[0]]
    : ring
  if (pts.length < 4) return 0
  let total = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const [lon1, lat1] = pts[i]
    const [lon2, lat2] = pts[i + 1]
    total += rad(lon2 - lon1) * (2 + Math.sin(rad(lat1)) + Math.sin(rad(lat2)))
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2)
}

export function ringAreaHa(ring: LngLat[]): number {
  return ringAreaM2(ring) / 10_000
}

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dp = rad(lat2 - lat1)
  const dl = rad(lon2 - lon1)
  const a = Math.sin(dp / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a))
}

/** Initial compass bearing from point 1 to point 2, degrees 0–360. */
export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2))
  const x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) - Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1))
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

export function compass(deg: number): string {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]
}

export function formatDistance(m: number | null | undefined): string {
  if (m == null || !Number.isFinite(m)) return '—'
  if (m < 1000) return `${Math.round(m)} m`
  return `${(m / 1000).toFixed(m < 10_000 ? 2 : 1)} km`
}

/** "12.65 ha (31.3 acres)"; hectares are the stored unit, acres what farmers use. */
export function formatArea(ha: number | null | undefined): string {
  if (ha == null || !Number.isFinite(ha)) return '—'
  const acres = ha / HA_PER_ACRE
  const fmt = (n: number) => (n >= 100 ? n.toLocaleString(undefined, { maximumFractionDigits: 0 }) : n.toFixed(n >= 10 ? 1 : 2))
  return `${fmt(ha)} ha (${fmt(acres)} acres)`
}

export type GpsQuality = 'good' | 'fair' | 'poor' | 'unknown'

export function gpsQuality(accuracyM: number | null | undefined): GpsQuality {
  if (accuracyM == null || !Number.isFinite(accuracyM)) return 'unknown'
  if (accuracyM <= GPS_GOOD_M) return 'good'
  if (accuracyM <= GPS_FAIR_M) return 'fair'
  return 'poor'
}

export const GPS_QUALITY_TEXT: Record<GpsQuality, string> = {
  good: 'Good fix',
  fair: 'Fair fix — check the marker against the imagery',
  poor: 'Poor fix — do not rely on it; place the marker on the map instead',
  unknown: 'Accuracy not reported',
}

export const GPS_QUALITY_TONE: Record<GpsQuality, BadgeTone> = {
  good: 'ok', fair: 'watch', poor: 'high', unknown: 'unknown',
}

/** Coordinates typed as "31.5497, 74.3436" or "31.5497 74.3436"; null when not a valid pair. */
export function parseCoordinates(input: string): { lat: number; lon: number } | null {
  const parts = input.trim().split(/[\s,;]+/).filter(Boolean)
  if (parts.length !== 2) return null
  const lat = Number(parts[0])
  const lon = Number(parts[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
  return { lat, lon }
}

// ------------------------------------------------------------ lifecycle vocabulary
export const STATUS_LABEL: Record<string, string> = {
  created: 'Detected / created',
  pending_approval: 'Pending approval',
  assigned: 'Assigned',
  accepted: 'Accepted',
  in_progress: 'In progress',
  submitted: 'Submitted',
  under_review: 'Under review',
  verified: 'Verified',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
}

export const STATUS_TONE: Record<string, BadgeTone> = {
  created: 'unknown',
  pending_approval: 'watch',
  assigned: 'brand',
  accepted: 'brand',
  in_progress: 'brand',
  submitted: 'watch',
  under_review: 'watch',
  verified: 'ok',
  rejected: 'high',
  cancelled: 'neutral',
}

export const SOURCE_LABEL: Record<string, string> = {
  ai: 'AI-detected',
  admin: 'Admin-created',
  officer: 'Officer-discovered',
}

export const HAZARD_LABEL: Record<string, string> = {
  flood: 'Flood',
  drought: 'Drought',
  crop_stress: 'Agricultural stress',
  other: 'Other',
}

export const PRIORITY_TONE: Record<string, BadgeTone> = {
  low: 'neutral', normal: 'brand', high: 'high', urgent: 'critical',
}

export const CONDITION_LABEL: Record<string, string> = {
  normal: 'Normal / healthy',
  drought_affected: 'Drought-affected',
  flood_affected: 'Flood-affected',
  crop_stress: 'Crop stress',
  mixed: 'Mixed conditions',
  not_agricultural: 'Not agricultural land',
  not_accessible: 'Not accessible',
}

export const RESULT_LABEL: Record<string, string> = {
  confirmed: 'Confirmed',
  partially_confirmed: 'Partially confirmed',
  not_confirmed: 'Not confirmed',
  inconclusive: 'Inconclusive',
}

export const ACTIVE = ['assigned', 'accepted', 'in_progress']
export const TERMINAL = ['verified', 'rejected', 'cancelled']

// ------------------------------------------------------------ map markers
/**
 * Marker kind for the admin map. Completion and pending state take precedence
 * over origin, because "is it done / waiting on me" is what the map is read
 * for; origin is shown for everything still in the field.
 */
export type MarkerKind = 'completed' | 'pending' | 'ai' | 'admin' | 'officer' | 'closed'

export function markerKind(i: { status: string; source: string }): MarkerKind {
  if (i.status === 'verified') return 'completed'
  if (i.status === 'rejected' || i.status === 'cancelled') return 'closed'
  if (i.status === 'pending_approval' || i.status === 'created' || i.status === 'submitted' || i.status === 'under_review') return 'pending'
  return i.source === 'ai' ? 'ai' : i.source === 'officer' ? 'officer' : 'admin'
}

export const MARKER_STYLE: Record<MarkerKind, { colour: string; shape: 'circle' | 'diamond' | 'square' | 'triangle' | 'check' | 'cross'; label: string; description: string }> = {
  ai: { colour: '#7c3aed', shape: 'diamond', label: 'AI-generated', description: 'Task from a satellite/AI detection, in the field' },
  admin: { colour: '#0284c7', shape: 'square', label: 'Admin-created', description: 'Location chosen by an administrator, in the field' },
  officer: { colour: '#d97706', shape: 'triangle', label: 'Officer-discovered', description: 'Location reported by a field officer, in the field' },
  pending: { colour: '#e11d48', shape: 'circle', label: 'Pending', description: 'Awaiting approval, an officer, or review of submitted findings' },
  completed: { colour: '#16a34a', shape: 'check', label: 'Completed', description: 'Verified by an administrator' },
  closed: { colour: '#64748b', shape: 'cross', label: 'Rejected / cancelled', description: 'Closed without verification' },
}

// ------------------------------------------------------------ navigation
export function googleMapsDirections(lat: number, lon: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lon.toFixed(6)}&travelmode=driving`
}

export function osmDirections(lat: number, lon: number, from?: { lat: number; lon: number } | null): string {
  const to = `${lat.toFixed(6)}%2C${lon.toFixed(6)}`
  const origin = from ? `${from.lat.toFixed(6)}%2C${from.lon.toFixed(6)}` : ''
  return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${origin}%3B${to}`
}

/** geo: URI — opens the phone's default maps app on Android. */
export function geoUri(lat: number, lon: number, label?: string): string {
  return `geo:${lat.toFixed(6)},${lon.toFixed(6)}?q=${lat.toFixed(6)},${lon.toFixed(6)}${label ? `(${encodeURIComponent(label)})` : ''}`
}

/** The point to navigate to: the inspection's own location, else its district's interior point. */
export function targetOf(i: { latitude: number | null; longitude: number | null; district_lat?: number | null; district_lon?: number | null }): { lat: number; lon: number; exact: boolean } | null {
  if (i.latitude != null && i.longitude != null) return { lat: i.latitude, lon: i.longitude, exact: true }
  if (i.district_lat != null && i.district_lon != null) return { lat: i.district_lat, lon: i.district_lon, exact: false }
  return null
}

export function geolocationError(code: number | undefined): string {
  switch (code) {
    case 1: return 'Location permission was denied. Allow location access for this site in the browser settings, or place the marker on the map.'
    case 2: return 'Your position is unavailable (no GPS signal or location services are off). Place the marker on the map instead.'
    case 3: return 'Getting a GPS fix took too long. Move to open sky and try again, or place the marker on the map.'
    default: return 'This browser does not provide geolocation. Place the marker on the map instead.'
  }
}
