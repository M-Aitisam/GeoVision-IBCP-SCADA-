// packages/dashboard/src/lib/riskIndex.ts
//
// Joins the three hazard lists the risk dashboard needs (multi-hazard, drought,
// flood) into one row per district.
//
// Levels are the BACKEND's (hazards.RISK_BANDS / DROUGHT_BANDS); nothing here
// re-derives a level from a score, so the dashboard can never disagree with
// the alert engine about which band a district is in.
//
// Note the direction: these intelligence-layer hazard scores run 0–100 with
// HIGHER = MORE SEVERE, the opposite of the Module 9.2 drought score.
import type { HazardRegion } from '@/services/api/geovisionApi'
import {
  DAMAGE_LEVELS,
  FLOOD_LEVELS,
  HAZARD_LEVELS,
  RISK_LEVELS,
  riskAction,
} from './severity'
import type { RiskBand } from '@/services/api/geovisionApi'

export interface RiskRow {
  regionId: string
  name: string
  province: string | null
  district: string | null
  riskScore: number | null
  riskLevel: string
  riskReason: string | null
  primaryDriver: string | null
  confidence: number | null
  droughtScore: number | null
  droughtLevel: string | null
  floodScore: number | null
  floodLevel: string | null
  /** Module 5 area-level damage index, when a damage cycle has run. */
  damageScore: number | null
  damageLevel: string | null
  /**
   * The action for this district's risk level.
   *
   * Taken from the backend's `classification` block when the response carried
   * one, so the wording lives in `intelligence/hazards.py` and not in each
   * component that renders it. Null when the district is not scored.
   */
  action: string | null
}

export const NOT_SCORED = 'INSUFFICIENT_DATA'

/** Hazards the risk index can show, in tab order. */
export const RISK_HAZARDS = [
  'multi_hazard',
  'drought',
  'flood',
  'building_damage',
  'heat_stress',
  'crop_stress',
] as const
export type RiskHazard = (typeof RISK_HAZARDS)[number]

/**
 * Level vocabulary for a hazard, lowest first, as the backend writes it:
 * multi-hazard uses the risk bands (LOW..CRITICAL), flood its own severities
 * (NONE..SEVERE), every other hazard the hazard bands (NORMAL..EXTREME).
 */
export function levelsFor(hazard: string): readonly string[] {
  if (hazard === 'multi_hazard') return RISK_LEVELS
  if (hazard === 'flood') return FLOOD_LEVELS
  // Module 5 has its own three-class vocabulary; using the five-band hazard
  // scale would invent two levels the damage engine never assigns.
  if (hazard === 'building_damage') return DAMAGE_LEVELS
  return HAZARD_LEVELS
}

/** Number of districts with an actual score in a hazard list. */
export function scoredCount(regions: HazardRegion[] | undefined): number {
  return (regions ?? []).filter((r) => r.score !== null && r.score !== undefined).length
}

/**
 * The hazard the page should open on: multi-hazard when it holds any scores,
 * otherwise the first hazard that does, so the landing view shows real data
 * rather than 119 grey districts. Null when nothing is scored anywhere.
 */
export function defaultHazard(scored: Partial<Record<RiskHazard, number>>): RiskHazard | null {
  return RISK_HAZARDS.find((h) => (scored[h] ?? 0) > 0) ?? null
}

/** The most common primary drivers among scored districts, most frequent first. */
export function driverSummary(rows: RiskRow[], limit = 5): Array<{ driver: string; count: number }> {
  const counts = new Map<string, number>()
  for (const r of rows) {
    if (r.riskScore === null || !r.primaryDriver) continue
    counts.set(r.primaryDriver, (counts.get(r.primaryDriver) ?? 0) + 1)
  }
  return Array.from(counts, ([driver, count]) => ({ driver, count }))
    .sort((a, b) => b.count - a.count || a.driver.localeCompare(b.driver))
    .slice(0, limit)
}

export function buildRiskRows(
  multi: HazardRegion[] = [],
  drought: HazardRegion[] = [],
  flood: HazardRegion[] = [],
  damage: HazardRegion[] = [],
  bands?: RiskBand[] | null
): RiskRow[] {
  const droughtBy = new Map(drought.map((r) => [r.region_id, r]))
  const floodBy = new Map(flood.map((r) => [r.region_id, r]))
  const damageBy = new Map(damage.map((r) => [r.region_id, r]))
  return multi.map((r) => {
    const d = droughtBy.get(r.region_id)
    const f = floodBy.get(r.region_id)
    const dm = damageBy.get(r.region_id)
    const scored = r.score !== null && r.score !== undefined
    return {
      regionId: r.region_id,
      name: r.name ?? r.district ?? r.region_id,
      province: r.province ?? null,
      district: r.district ?? null,
      riskScore: scored ? r.score : null,
      riskLevel: r.level,
      riskReason: r.reason,
      primaryDriver: r.primary_driver,
      confidence: r.confidence,
      droughtScore: d?.score ?? null,
      droughtLevel: d?.level ?? null,
      floodScore: f?.score ?? null,
      floodLevel: f?.level ?? null,
      damageScore: dm?.score ?? null,
      damageLevel: dm?.level ?? null,
      action: scored ? riskAction(r.level, bands) : null,
    }
  })
}

export interface DistributionBucket {
  level: string
  count: number
  pct: number
}

/** Districts per backend level, plus the ones that could not be scored. */
export function riskDistribution(rows: RiskRow[], levels: readonly string[] = RISK_LEVELS): DistributionBucket[] {
  const total = rows.length
  const counts = new Map<string, number>()
  for (const r of rows) {
    const key = r.riskScore === null ? NOT_SCORED : r.riskLevel
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const order = [...levels, NOT_SCORED]
  return order.map((level) => {
    const count = counts.get(level) ?? 0
    return { level, count, pct: total ? (count / total) * 100 : 0 }
  })
}

/** Scored districts, highest backend risk score first. */
export function priorityList(rows: RiskRow[], limit = 10): RiskRow[] {
  return rows
    .filter((r) => r.riskScore !== null)
    .sort((a, b) => (b.riskScore as number) - (a.riskScore as number))
    .slice(0, limit)
}
