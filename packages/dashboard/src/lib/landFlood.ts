// packages/dashboard/src/lib/landFlood.ts
//
// Display rules for the land-level (1 km) flood nowcast. Same four levels and
// colours as land drought (landLevelColour / landLevelLabel).
import type { LandRiskLevel } from '@/services/api/landDroughtApi'

/** Measured on the held-out test (3 districts never trained on, 2022
 *  floods, real GFS forecast; report_gfs.json, combined model): the share of
 *  square-weeks at each level that the radar really saw under water. Shown so
 *  a level means something checkable, not just a colour. (The other districts
 *  in 2022, a year they never saw: 0.3% / 26% / 58% / 83%.) */
export const FLOOD_LEVEL_HIT_RATE: Record<LandRiskLevel, number> = {
  normal: 0.004,
  watch: 0.4,
  warning: 0.76,
  severe: 0.92,
}

/** Share of a district's radar-seen squares under water: at or above this
 *  the district counts as flooded in that window (the same 1% rule the
 *  pipeline uses to give a district its level). */
export const DISTRICT_FLOODED_SHARE = 0.01

export function rainText(mm: number | null | undefined): string {
  if (mm === null || mm === undefined || Number.isNaN(mm)) return '—'
  return `${Math.round(mm)} mm`
}

/** What the radar saw in the window, in words. */
export function floodOutcome(share: number | null | undefined, squares: number | null | undefined): string {
  if (share === null || share === undefined || !squares) return 'No radar pass yet'
  if (share === 0) return 'No flooding seen'
  const p = share * 100
  return `${p < 1 ? p.toFixed(1) : Math.round(p)}% of squares under water`
}

/** Was the warning right? Only judged for held-out rows the radar has seen. */
export function floodVerdict(p: {
  held_out: boolean
  risk_level: string
  observed_flood_share: number | null
  observed_squares: number | null
}): 'hit' | 'missed' | 'false_alarm' | 'correct_normal' | null {
  if (!p.held_out || p.observed_flood_share === null || !p.observed_squares) return null
  const warned = p.risk_level === 'warning' || p.risk_level === 'severe'
  const flooded = p.observed_flood_share >= DISTRICT_FLOODED_SHARE
  if (warned && flooded) return 'hit'
  if (!warned && flooded) return 'missed'
  if (warned && !flooded) return 'false_alarm'
  return 'correct_normal'
}

export const FLOOD_VERDICT_LABEL: Record<NonNullable<ReturnType<typeof floodVerdict>>, string> = {
  hit: 'Warned, and it flooded',
  missed: 'Missed: flooded without a warning',
  false_alarm: 'Warned, no flooding seen',
  correct_normal: 'No warning, no flooding',
}
