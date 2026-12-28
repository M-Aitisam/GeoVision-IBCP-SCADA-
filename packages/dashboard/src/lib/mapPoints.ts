// packages/dashboard/src/lib/mapPoints.ts
//
// The points drawn over the district map: active alerts and field reports, and
// how nearby ones are grouped into one numbered marker.
//
// Both maps (Leaflet and MapLibre) group with clusterPoints, so a place shows
// the same number on each. An alert belongs to a district, not to a spot, so
// it is drawn at the district's label point; a report is drawn at its GPS fix,
// or there too when it has none.
import { severityStep, STEP_COLOURS } from './severity'

export interface MapPoint {
  id: string
  kind: 'alert' | 'report'
  lat: number
  lng: number
  label: string
  detail: string
  severity: string | null
  href: string
}

export interface Cluster {
  id: string
  lat: number
  lng: number
  points: MapPoint[]
}

/** Position in pixels on the Web Mercator world at a zoom level (256px tiles). */
export function worldPixel(lat: number, lng: number, zoom: number): [number, number] {
  const size = 256 * 2 ** zoom
  const sin = Math.sin((Math.min(85, Math.max(-85, lat)) * Math.PI) / 180)
  return [((lng + 180) / 360) * size, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size]
}

/** Groups points closer than `radius` pixels at this zoom. Each point lands in exactly one group. */
export function clusterPoints(points: MapPoint[], zoom: number, radius = 44): Cluster[] {
  const groups: { x: number; y: number; points: MapPoint[] }[] = []
  for (const p of points) {
    const [x, y] = worldPixel(p.lat, p.lng, zoom)
    const near = groups.find((g) => Math.hypot(g.x - x, g.y - y) <= radius)
    if (near) near.points.push(p)
    else groups.push({ x, y, points: [p] })
  }
  return groups.map(({ points: members }) => ({
    id: members.map((p) => p.id).join('|'),
    lat: members.reduce((sum, p) => sum + p.lat, 0) / members.length,
    lng: members.reduce((sum, p) => sum + p.lng, 0) / members.length,
    points: members,
  }))
}

/** True when zooming in cannot separate a group: every member is at one spot. */
export function isOneSpot(cluster: Cluster): boolean {
  const [first] = cluster.points
  return cluster.points.every((p) => Math.abs(p.lat - first.lat) < 1e-4 && Math.abs(p.lng - first.lng) < 1e-4)
}

/** The most severe member decides a group's colour. */
export function clusterColour(cluster: Cluster): string {
  const steps = cluster.points.flatMap((p) => severityStep(p.severity) ?? [])
  return steps.length ? STEP_COLOURS[Math.max(...steps) as keyof typeof STEP_COLOURS] : '#475569'
}

/** Dark text on yellow and orange, white on the rest. */
export function markerInk(colour: string): string {
  return colour === STEP_COLOURS[1] || colour === STEP_COLOURS[2] ? '#1c1917' : '#ffffff'
}

/** How much a point adds to the heatmap, 0.4 to 1. Without a severity it counts the least. */
export function heatWeight(p: MapPoint): number {
  return 0.4 + ((severityStep(p.severity) ?? 0) / 4) * 0.6
}

/** Heatmap colours from few to many, over transparent. */
export const HEAT_STOPS: [number, string][] = [
  [0.15, '#38bdf8'],
  [0.4, '#a3e635'],
  [0.65, '#facc15'],
  [0.85, '#f97316'],
  [1, '#dc2626'],
]
/** Reach of one point, in pixels. */
export const HEAT_RADIUS = 42
