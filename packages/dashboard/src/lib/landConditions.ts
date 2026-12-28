// packages/dashboard/src/lib/landConditions.ts
//
// One shape for the Home page "Land conditions" view, whichever hazard is
// shown: wheat drought (per season) or the flood nowcast (next 8 days). Pure
// functions only, so the wording is tested without a map.
import { LAND_LEVELS, pct } from '@/lib/landDrought'
import type { LandRiskLevel, WheatDistrict, WheatSquare } from '@/services/api/landDroughtApi'
import type { FloodDistrict, FloodSquare } from '@/services/api/landFloodApi'
import type { MapSquare } from '@/components/drought/LandSquaresMap'

export type LandHazard = 'drought' | 'flood'

/** A district's land-level result, the same fields for both hazards. */
export interface LandDistrictView {
  region_id: string
  name: string
  province: string | null
  level: LandRiskLevel
  /** District chance: drought = chance of wheat loss, flood = average square chance. */
  p: number
  share: Record<Exclude<LandRiskLevel, 'normal'>, number>
  squares: number | null
  main_driver: string | null
  /** Flood only: rain forecast (mm, 8 days) and share of land under water now. */
  rain_mm?: number | null
  wet_now?: number | null
}

const RANK: Record<LandRiskLevel, number> = { normal: 0, watch: 1, warning: 2, severe: 3 }

const n0 = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(v) ? 0 : v)

function title(d: { district: string | null; region_id: string }): string {
  return d.district || d.region_id
}

export function fromDrought(d: WheatDistrict): LandDistrictView {
  return {
    region_id: d.region_id,
    name: title(d),
    province: d.province,
    level: d.risk_level,
    p: d.p_drought,
    share: { watch: n0(d.share_watch), warning: n0(d.share_warning), severe: n0(d.share_severe) },
    squares: d.farmland_squares,
    main_driver: d.main_driver,
  }
}

export function fromFlood(d: FloodDistrict): LandDistrictView {
  return {
    region_id: d.region_id,
    name: title(d),
    province: d.province,
    level: d.risk_level,
    p: d.p_mean,
    share: { watch: n0(d.share_watch), warning: n0(d.share_warning), severe: n0(d.share_severe) },
    squares: d.farmland_squares,
    main_driver: d.main_driver,
    rain_mm: d.rain_forecast_mm,
    wet_now: d.flooded_now_share,
  }
}

export function droughtSquares(items: WheatSquare[]): MapSquare[] {
  return items.map((q) => ({ cell_id: q.cell_id, lon: q.lon, lat: q.lat, risk_level: q.risk_level, p: q.p_drought, main_driver: q.main_driver }))
}

export function floodSquares(items: FloodSquare[]): MapSquare[] {
  return items.map((q) => ({
    cell_id: q.cell_id, lon: q.lon, lat: q.lat, risk_level: q.risk_level, p: q.p_flood, main_driver: q.main_driver,
    note: [q.wet_now ? 'Under water now (radar)' : null,
      q.rain_forecast_mm !== null && q.rain_forecast_mm !== undefined ? `Rain forecast ${Math.round(q.rain_forecast_mm)} mm` : null]
      .filter(Boolean).join(' · ') || null,
  }))
}

/** Share of farmland at watch or above. */
export function atRiskShare(d: LandDistrictView): number {
  return d.share.watch + d.share.warning + d.share.severe
}

/** Worst first, then by how much land is affected. */
export function rankDistricts(items: LandDistrictView[]): LandDistrictView[] {
  return [...items].sort((a, b) => RANK[b.level] - RANK[a.level] || atRiskShare(b) - atRiskShare(a) || a.name.localeCompare(b.name))
}

export function countByLevel(items: LandDistrictView[]): Record<LandRiskLevel, number> {
  const out = { normal: 0, watch: 0, warning: 0, severe: 0 } as Record<LandRiskLevel, number>
  for (const d of items) out[d.level] = (out[d.level] ?? 0) + 1
  return out
}

const NOUN: Record<LandHazard, string> = { drought: 'drought', flood: 'flood' }

/** One plain sentence for a district, e.g.
 *  "38% of farmland (2,140 of 5,630 squares) shows drought watch or worse." */
export function headline(d: LandDistrictView, hazard: LandHazard): string {
  const share = atRiskShare(d)
  if (share <= 0) {
    return hazard === 'drought'
      ? 'All farmland is in normal condition for wheat this season.'
      : 'No farmland is expected to flood in the next 8 days.'
  }
  const of = d.squares ? ` (${Math.round(share * d.squares).toLocaleString('en-US')} of ${d.squares.toLocaleString('en-US')} squares)` : ''
  const worst = d.share.severe > 0 ? 'severe' : d.share.warning > 0 ? 'warning' : 'watch'
  return hazard === 'drought'
    ? `${pct(share, share < 0.01 ? 1 : 0)} of farmland${of} shows signs of ${NOUN[hazard]}, up to ${worst} level.`
    : `${pct(share, share < 0.01 ? 1 : 0)} of farmland${of} could flood in the next 8 days, up to ${worst} level.`
}

/** Stacked bar segments, normal last so the risky levels read first. */
export function levelSegments(d: LandDistrictView): { level: LandRiskLevel; share: number }[] {
  const risky = LAND_LEVELS.filter((l) => l !== 'normal').reverse() as Exclude<LandRiskLevel, 'normal'>[]
  const segs = risky.map((l) => ({ level: l as LandRiskLevel, share: d.share[l] }))
  const normal = Math.max(0, 1 - segs.reduce((s, x) => s + x.share, 0))
  return [...segs, { level: 'normal' as LandRiskLevel, share: normal }].filter((s) => s.share > 0)
}

const LEVEL_RANK: Record<string, number> = { normal: 0, watch: 1, warning: 2, severe: 3 }

/** Grid position from a cell id "x,y" (x grows east, y grows north). */
function gridXY(cellId: string): [number, number] | null {
  const [x, y] = cellId.split(',').map(Number)
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null
}

/**
 * The outline of the risky land: edges of squares at `minLevel` or worse that
 * border a square below it (or no farmland). Returned as line segments
 * [[lat, lon], [lat, lon]] ready for one Leaflet polyline. Squares sit on a
 * 1 km grid, so neighbours are found from the cell id, not by distance.
 */
export function riskOutline(squares: MapSquare[], minLevel: Exclude<LandRiskLevel, 'normal'> = 'watch'): [number, number][][] {
  const min = LEVEL_RANK[minLevel]
  const risky = new Set<string>()
  for (const q of squares) {
    if ((LEVEL_RANK[q.risk_level] ?? 0) >= min && gridXY(q.cell_id)) risky.add(q.cell_id)
  }
  const out: [number, number][][] = []
  for (const q of squares) {
    if (!risky.has(q.cell_id)) continue
    const [x, y] = gridXY(q.cell_id) as [number, number]
    const dLat = 0.5 / 111.32
    const dLon = 0.5 / (111.32 * Math.cos((q.lat * Math.PI) / 180))
    const n = q.lat + dLat, s = q.lat - dLat, e = q.lon + dLon, w = q.lon - dLon
    if (!risky.has(`${x},${y + 1}`)) out.push([[n, w], [n, e]])
    if (!risky.has(`${x},${y - 1}`)) out.push([[s, w], [s, e]])
    if (!risky.has(`${x + 1},${y}`)) out.push([[s, e], [n, e]])
    if (!risky.has(`${x - 1},${y}`)) out.push([[s, w], [n, w]])
  }
  return out
}
