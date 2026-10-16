// packages/dashboard/src/lib/intelligence.ts
//
// Pure helpers shared by the intelligence drawer, the command palette and the
// situation view: cross-module links, risk direction and data confidence.
//
// Nothing here produces a hazard value. Every function either builds a URL or
// classifies values the backend already returned, and each one says what it
// does when an input is missing rather than defaulting it to zero or "safe".
import type { HazardContributor } from '@/services/api/geovisionApi'
import { RISK_LEVELS } from './severity'

// ---------------------------------------------------------------------------
// Cross-module links (Phase 28)
// ---------------------------------------------------------------------------

/** Map layers the District map understands via ?layer= (see hazardLayers). */
export type MapLayerParam = 'drought' | 'flood' | 'damage' | 'risk' | 'heat' | 'ndvi' | 'lst' | 'rain' | 'spi'

function query(params: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v)
  const s = q.toString()
  return s ? `?${s}` : ''
}

export const links = {
  map: (regionId?: string | null, layer?: MapLayerParam | null) =>
    `/geovision/${query({ view: 'map', region: regionId, layer })}`,
  situation: () => `/geovision/${query({ view: 'situation' })}`,
  risk: (regionId?: string | null, hazard?: string | null) =>
    `/geovision/risk-index/${query({ region: regionId, hazard })}`,
  trends: (regionId?: string | null) => `/geovision/trends/${query({ region: regionId })}`,
  report: (regionId?: string | null, type?: string | null) =>
    `/geovision/reports/${query({ region: regionId, type: type ?? (regionId ? 'district' : null) })}`,
  alerts: (opts: { alert?: string | null; hazard?: string | null; severity?: string | null } = {}) =>
    `/geovision/alerts/${query(opts)}`,
  forecast: (regionId?: string | null) => `/predictions/${query({ region: regionId })}`,
}

/** The map layer that shows a hazard best, for "View on map" from that hazard. */
export function layerForHazard(hazard: string | null | undefined): MapLayerParam | null {
  switch (hazard) {
    case 'flood':
      return 'flood'
    case 'building_damage':
      return 'damage'
    case 'drought':
      return 'drought'
    case 'heat_stress':
      return 'heat'
    case 'multi_hazard':
      return 'risk'
    case 'crop_stress':
      return 'ndvi'
    default:
      return null
  }
}

/** The report type closest to a hazard; district summary when none fits. */
export function reportTypeForHazard(hazard: string | null | undefined): string {
  switch (hazard) {
    case 'flood':
    case 'drought':
    case 'heat_stress':
    case 'multi_hazard':
    case 'building_damage':
      return hazard
    default:
      return 'district'
  }
}

// ---------------------------------------------------------------------------
// Risk direction (Phase 13)
// ---------------------------------------------------------------------------

export type Direction = 'increasing' | 'stable' | 'decreasing'

const LEVEL_ORDER: Record<string, number> = {
  // Risk bands
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
  // Hazard bands
  NORMAL: 0,
  WATCH: 1,
  MODERATE: 2,
  SEVERE: 3,
  EXTREME: 4,
}

/**
 * Direction between two stored levels. Null when either side is missing or
 * unscored — "no previous cycle" is not the same as "stable".
 */
export function levelDirection(
  previous: string | null | undefined,
  current: string | null | undefined
): Direction | null {
  if (!previous || !current) return null
  const a = LEVEL_ORDER[previous]
  const b = LEVEL_ORDER[current]
  if (a === undefined || b === undefined) return null
  return b > a ? 'increasing' : b < a ? 'decreasing' : 'stable'
}

/** Proposal §9.6 bands, used only to label a score the backend returned. */
export function riskBandLabel(score: number | null | undefined): (typeof RISK_LEVELS)[number] | null {
  if (score === null || score === undefined || Number.isNaN(score)) return null
  if (score >= 80) return 'CRITICAL'
  if (score >= 60) return 'HIGH'
  if (score >= 40) return 'MEDIUM'
  return 'LOW'
}

// ---------------------------------------------------------------------------
// Explainability (Phase 9)
// ---------------------------------------------------------------------------

/**
 * Whether a contributor carried any measurement. Anomaly-based inputs (e.g. a
 * nighttime LST anomaly in SD) report the anomaly with a null raw `value`, and
 * are fully present — only both being null means the input was missing.
 */
export function hasMeasurement(c: HazardContributor): boolean {
  return c.value !== null || c.anomaly !== null
}

/**
 * Contributors ranked by their signed contribution, strongest first. Ones
 * without any measurement are kept but sorted last, so the panel can list them
 * as "data unavailable" instead of hiding the gap.
 */
export function rankContributors(items: HazardContributor[] | undefined): HazardContributor[] {
  return [...(items ?? [])].sort((a, b) => {
    const av = hasMeasurement(a) ? a.contribution : -Infinity
    const bv = hasMeasurement(b) ? b.contribution : -Infinity
    return bv - av
  })
}

/** Share of the summed contribution, 0–100; null when the total is not positive. */
export function contributionShare(item: HazardContributor, items: HazardContributor[]): number | null {
  const total = items.reduce((sum, c) => sum + (hasMeasurement(c) ? Math.max(0, c.contribution) : 0), 0)
  if (total <= 0 || !hasMeasurement(item)) return null
  return (Math.max(0, item.contribution) / total) * 100
}

// ---------------------------------------------------------------------------
// Data confidence (Phase 16)
// ---------------------------------------------------------------------------

export type ConfidenceTier = 'HIGH' | 'MODERATE' | 'LIMITED'

const TIER_RANK: Record<ConfidenceTier, number> = { LIMITED: 0, MODERATE: 1, HIGH: 2 }

/** The weaker of two tiers: a confident score on thin inputs is not high confidence. */
export function lowerTier(a: ConfidenceTier, b: ConfidenceTier): ConfidenceTier {
  return TIER_RANK[a] <= TIER_RANK[b] ? a : b
}

export interface EvidenceInput {
  label: string
  /** true = present, false = known missing, null = could not be checked. */
  available: boolean | null
  detail?: string
}

/**
 * Tier from the backend's own score confidence when it reported one, otherwise
 * from how many of the listed inputs are actually present. Both rules are
 * shown to the user next to the tier, so the label is never a black box.
 */
export function confidenceTier(
  backendConfidence: number | null | undefined,
  inputs: EvidenceInput[]
): { tier: ConfidenceTier; basis: string } {
  if (backendConfidence !== null && backendConfidence !== undefined) {
    const pct = Math.round(backendConfidence * 100)
    const tier: ConfidenceTier = backendConfidence >= 0.7 ? 'HIGH' : backendConfidence >= 0.4 ? 'MODERATE' : 'LIMITED'
    return { tier, basis: `Score confidence ${pct}% reported by the analytics engine` }
  }
  const checked = inputs.filter((i) => i.available !== null)
  const present = checked.filter((i) => i.available).length
  if (checked.length === 0) return { tier: 'LIMITED', basis: 'No input could be checked' }
  const ratio = present / checked.length
  const tier: ConfidenceTier = ratio >= 0.8 ? 'HIGH' : ratio >= 0.5 ? 'MODERATE' : 'LIMITED'
  return { tier, basis: `${present} of ${checked.length} supporting inputs available` }
}

// ---------------------------------------------------------------------------
// Freshness (Phase 17)
// ---------------------------------------------------------------------------

/** "today", "1d ago", "12d ago"; null for a missing or unparseable date. */
export function ageLabel(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return null
  const hours = Math.max(0, (now.getTime() - t) / 3_600_000)
  if (hours < 1) return 'just now'
  if (hours < 24) return `${Math.floor(hours)}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}
