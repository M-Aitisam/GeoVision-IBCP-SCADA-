// packages/dashboard/src/lib/landDrought.ts
//
// Display rules for the land-level (1 km) drought results. Four levels on the
// shared severity ramp; "warning" gets its own orange step because the
// shared WARNING label is red, and warning and severe must look different.
import { STEP_COLOURS } from '@/lib/severity'
import type { LandRiskLevel } from '@/services/api/landDroughtApi'

export const LAND_LEVELS: LandRiskLevel[] = ['normal', 'watch', 'warning', 'severe']

const STEP: Record<LandRiskLevel, 0 | 1 | 2 | 3> = { normal: 0, watch: 1, warning: 2, severe: 3 }

export function landLevelColour(level: string | null | undefined): string {
  const s = level ? STEP[level as LandRiskLevel] : undefined
  return s === undefined ? STEP_COLOURS.unknown : STEP_COLOURS[s]
}

export function landLevelLabel(level: string | null | undefined): string {
  if (!level || !(level in STEP)) return 'No data'
  return level.charAt(0).toUpperCase() + level.slice(1)
}

/** Measured on held-out years (drought_map_report.json): the share of
 *  district-years at each level that really lost >= 15% of their wheat yield
 *  to drought. Shown so a level means something checkable, not a colour. */
export const LEVEL_OBSERVED_LOSS_RATE: Record<LandRiskLevel, number> = {
  normal: 0.05,
  watch: 0.15,
  warning: 0.24,
  severe: 0.44,
}

export function pct(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  return `${(v * 100).toFixed(digits)}%`
}

/** Yield vs the district's own trend, e.g. -0.31 -> "31% below normal". */
export function yieldOutcome(anomaly: number | null | undefined, cause: string | null | undefined): string {
  if (anomaly === null || anomaly === undefined || Number.isNaN(anomaly)) return 'Not known yet'
  const size = Math.round(Math.abs(anomaly) * 100)
  const dir = anomaly < 0 ? 'below' : 'above'
  const text = size === 0 ? 'Normal yield' : `${size}% ${dir} normal`
  return cause && cause !== 'none' ? `${text} (${cause})` : text
}

/** Was the warning right? Only judged for held-out rows with a known outcome
 *  and no flood / pest cause. */
export function warningVerdict(p: {
  held_out: boolean
  risk_level: string
  drought_impact: boolean | null
  loss_cause: string | null
}): 'hit' | 'missed' | 'false_alarm' | 'correct_normal' | null {
  if (!p.held_out || p.drought_impact === null || (p.loss_cause && p.loss_cause !== 'none')) return null
  const warned = p.risk_level === 'warning' || p.risk_level === 'severe'
  if (warned && p.drought_impact) return 'hit'
  if (!warned && p.drought_impact) return 'missed'
  if (warned && !p.drought_impact) return 'false_alarm'
  return 'correct_normal'
}

export const VERDICT_LABEL: Record<NonNullable<ReturnType<typeof warningVerdict>>, string> = {
  hit: 'Warned, and the crop was lost',
  missed: 'Missed: crop lost without a warning',
  false_alarm: 'Warned, crop was fine',
  correct_normal: 'No warning, crop was fine',
}

/** Half a 1 km square in degrees at this latitude (squares are drawn as
 *  rectangles around their centre). */
export function squareHalfSize(lat: number): { dLat: number; dLon: number } {
  const dLat = 0.5 / 111.32
  const dLon = 0.5 / (111.32 * Math.cos((lat * Math.PI) / 180))
  return { dLat, dLon }
}
