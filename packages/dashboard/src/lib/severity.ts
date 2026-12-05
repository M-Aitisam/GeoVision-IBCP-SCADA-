// packages/dashboard/src/lib/severity.ts
//
// The ONE severity scale for the map, legends, cards, tables, alerts, risk
// index and PDF reports.
//
// The backend speaks three vocabularies:
//   drought tiers  Normal · Watch · Moderate · Severe · Extreme   (Module 9.2
//                  and the intelligence hazards, upper-cased there)
//   risk levels    LOW · MEDIUM · HIGH · CRITICAL                   (multi-hazard)
//   alert severity WATCH · ADVISORY · WARNING · CRITICAL            (alert engine)
//
// Every label maps to exactly one step on one ramp, so a word always has the
// same colour wherever it appears. A label never changes meaning between
// screens: "CRITICAL" is the same deep red on the risk table and on an alert.
//
// Green → yellow → orange → red → deep red is the existing map ramp
// (mapScales.CONDITION_COLOURS) extended by one step, because five drought tiers
// need five distinct colours. Unknown is grey, never green: "not assessed" is
// not "all clear".

export type SeverityStep = 0 | 1 | 2 | 3 | 4

export const STEP_COLOURS: Record<SeverityStep | 'unknown', string> = {
  0: '#16a34a',
  1: '#eab308',
  2: '#f97316',
  3: '#dc2626',
  4: '#7f1d1d',
  unknown: '#cbd5e1',
}

const LABEL_STEP: Record<string, SeverityStep> = {
  NORMAL: 0,
  LOW: 0,
  WATCH: 1,
  MEDIUM: 1,
  MODERATE: 2,
  ADVISORY: 2,
  SEVERE: 3,
  HIGH: 3,
  WARNING: 3,
  EXTREME: 4,
  CRITICAL: 4,
  // Building damage (intelligence/damage.py): SAFE < PARTIAL < DESTROYED.
  // SAFE sits at 0 with NORMAL, PARTIAL at 2 with MODERATE, and DESTROYED at
  // 4 with the other worst-case labels, so one ramp still means one thing.
  SAFE: 0,
  PARTIAL: 2,
  DESTROYED: 4,
  // Flood (intelligence/flood.py): NONE < MINOR < MODERATE < MAJOR < SEVERE.
  // SEVERE keeps its one colour, so flood's top two levels share the red step.
  NONE: 0,
  MINOR: 1,
  MAJOR: 3,
}

/** Ramp step for any backend label, or null when it is not a severity. */
export function severityStep(label: string | null | undefined): SeverityStep | null {
  if (!label) return null
  const step = LABEL_STEP[label.trim().toUpperCase()]
  return step === undefined ? null : step
}

export function severityColour(label: string | null | undefined): string {
  const step = severityStep(label)
  return step === null ? STEP_COLOURS.unknown : STEP_COLOURS[step]
}

/** "INSUFFICIENT_DATA" → "Insufficient data", "SEVERE" → "Severe". */
export function severityLabel(label: string | null | undefined): string {
  if (!label) return 'No data'
  const text = label.replace(/_/g, ' ').toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ---------------------------------------------------------------------------
// Vocabularies, in display order
// ---------------------------------------------------------------------------

/** Module 9.2 labels, exactly as the API returns them. */
export const DROUGHT_TIERS = ['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme'] as const
export type DroughtTier = (typeof DROUGHT_TIERS)[number]

/** Module 9.2 score bands (higher = healthier). Mirrors DroughtService. */
export const DROUGHT_TIER_BANDS: Array<{ tier: DroughtTier; min: number; max: number }> = [
  { tier: 'Normal', min: 80, max: 100 },
  { tier: 'Watch', min: 60, max: 79 },
  { tier: 'Moderate', min: 40, max: 59 },
  { tier: 'Severe', min: 20, max: 39 },
  { tier: 'Extreme', min: 0, max: 19 },
]

/** Tier for a Module 9.2 score. Mirrors DroughtService.classify_severity
 *  (lower bounds inclusive). Used only to label a raw score on a chart; the
 *  stored `severity` (after hysteresis) is always shown when available. */
export function droughtTier(score: number): DroughtTier {
  return (DROUGHT_TIER_BANDS.find((b) => score >= b.min) ?? DROUGHT_TIER_BANDS[4]).tier
}

/**
 * Score bands of the single-hazard levels (intelligence/hazards.py
 * DROUGHT_BANDS, used for drought, crop stress and heat stress), lowest first.
 * Higher = more severe, the opposite direction to the Module 9.2 score above.
 * Lower bounds inclusive; backend/tests/test_map_legend_bands.py checks these
 * against the backend constants.
 */
export const HAZARD_SCORE_BANDS: Array<{ level: string; min: number }> = [
  { level: 'NORMAL', min: 0 },
  { level: 'WATCH', min: 20 },
  { level: 'MODERATE', min: 40 },
  { level: 'SEVERE', min: 60 },
  { level: 'EXTREME', min: 80 },
]

/** Multi-hazard risk bands (hazards.RISK_BANDS), lowest first. Only a fallback:
 *  /intelligence/hazards serves the bands it classified with. */
export const RISK_SCORE_BANDS: Array<{ level: string; min: number }> = [
  { level: 'LOW', min: 0 },
  { level: 'MEDIUM', min: 40 },
  { level: 'HIGH', min: 60 },
  { level: 'CRITICAL', min: 80 },
]

/**
 * Flood severity by NEW surface water as a fraction of the district's area
 * (intelligence/flood.py FloodParameters defaults), lowest first. A district
 * that could not be assessed is INSUFFICIENT_DATA, never NONE.
 */
export const FLOOD_NEW_WATER_BANDS: Array<{ level: string; min: number }> = [
  { level: 'NONE', min: 0 },
  { level: 'MINOR', min: 0.05 },
  { level: 'MODERATE', min: 0.1 },
  { level: 'MAJOR', min: 0.2 },
  { level: 'SEVERE', min: 0.35 },
]

/**
 * Range text for bands given lowest first: "< 20", "20 to < 40", …, "≥ 80".
 * Every band's lower bound is inclusive, as in the backend's classify().
 */
export function bandRangeLabels(mins: number[], format: (v: number) => string = String): string[] {
  return mins.map((min, i) => {
    if (i === mins.length - 1) return `≥ ${format(min)}`
    if (i === 0) return `< ${format(mins[1])}`
    return `${format(min)} to < ${format(mins[i + 1])}`
  })
}

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const
/** Single-hazard levels (hazards.DROUGHT_BANDS, used for every single hazard), lowest first. */
export const HAZARD_LEVELS = ['NORMAL', 'WATCH', 'MODERATE', 'SEVERE', 'EXTREME'] as const
/** Flood severities (intelligence/flood.py), lowest first. */
export const FLOOD_LEVELS = ['NONE', 'MINOR', 'MODERATE', 'MAJOR', 'SEVERE'] as const
/** Building damage classes (intelligence/damage.py), least severe first. */
export const DAMAGE_LEVELS = ['SAFE', 'PARTIAL', 'DESTROYED'] as const
export const ALERT_SEVERITIES = ['CRITICAL', 'WARNING', 'ADVISORY', 'WATCH'] as const

// ---------------------------------------------------------------------------
// SPI classes (McKee et al. 1993). A published standard, not a local choice.
// ---------------------------------------------------------------------------

export interface SpiClass {
  label: string
  colour: string
  /** Whether a value belongs to this class. */
  test: (spi: number) => boolean
}

const WET = ['#1d4ed8', '#3b82f6', '#93c5fd']

/**
 * Wettest first. Wet edges are inclusive (≥ 1.0 is moderately wet) and dry
 * edges are inclusive on the dry side (−1.0 is moderately dry), as in McKee.
 */
export const SPI_CLASSES: SpiClass[] = [
  { label: 'Extremely wet (≥ 2.0)', colour: WET[0], test: (v) => v >= 2 },
  { label: 'Very wet (1.5 to 2.0)', colour: WET[1], test: (v) => v >= 1.5 },
  { label: 'Moderately wet (1.0 to 1.5)', colour: WET[2], test: (v) => v >= 1 },
  { label: 'Near normal (−1.0 to 1.0)', colour: STEP_COLOURS[0], test: (v) => v > -1 },
  { label: 'Moderately dry (−1.5 to −1.0)', colour: STEP_COLOURS[2], test: (v) => v > -1.5 },
  { label: 'Severely dry (−2.0 to −1.5)', colour: STEP_COLOURS[3], test: (v) => v > -2 },
  { label: 'Extremely dry (≤ −2.0)', colour: STEP_COLOURS[4], test: () => true },
]

export function spiClass(spi: number | null | undefined): SpiClass | null {
  if (spi === null || spi === undefined || !Number.isFinite(spi)) return null
  return SPI_CLASSES.find((c) => c.test(spi)) ?? null
}

// ---------------------------------------------------------------------------
// Risk actions
// ---------------------------------------------------------------------------

/**
 * Standard response per risk level, from the project proposal §9.6
 * ("Multi-Hazard Risk Index Module"). The backend returns the LEVEL but no
 * action text, so this table is the documented source. It is keyed by the
 * backend's level, never by a score threshold, so the level (and therefore
 * the action) is always the backend's decision.
 */
/**
 * Fallback action text, keyed by risk level.
 *
 * The backend is the source of truth: `GET /intelligence/hazards` returns a
 * `classification` block carrying the band boundaries and the action for each
 * level, and `riskAction` prefers it. This constant exists only so a cached or
 * older response still renders an action rather than a blank cell — it must
 * stay identical to hazards.RECOMMENDED_ACTIONS, and the test suite asserts it.
 */
export const RISK_ACTIONS: Record<(typeof RISK_LEVELS)[number], string> = {
  CRITICAL: 'Immediate intervention required',
  HIGH: 'Priority monitoring and pre-positioning',
  MEDIUM: 'Regular monitoring; standby readiness',
  LOW: 'Standard monitoring protocols',
}

export const RISK_ACTION_SOURCE =
  'intelligence/hazards.py RECOMMENDED_ACTIONS, keyed by the backend risk level'

/** Level -> action, from the backend's classification when one was served. */
export function riskAction(
  level: string | null | undefined,
  bands?: Array<{ level: string; recommended_action: string }> | null
): string | null {
  const key = (level ?? '').toUpperCase()
  const served = bands?.find((b) => b.level.toUpperCase() === key)
  if (served) return served.recommended_action
  return RISK_ACTIONS[key as keyof typeof RISK_ACTIONS] ?? null
}

// ---------------------------------------------------------------------------
// Hazard names
// ---------------------------------------------------------------------------

export const HAZARD_LABELS: Record<string, string> = {
  drought: 'Drought',
  flood: 'Flood',
  heat_stress: 'Heat stress',
  crop_stress: 'Crop stress',
  multi_hazard: 'Multi-hazard risk',
  building_damage: 'Building damage',
  // §9.7 ML-predicted escalation. A separate hazard key, not a flag on drought,
  // because a district can be Moderate now and predicted Severe in two weeks —
  // two alerts an operator needs to tell apart at a glance.
  drought_forecast: 'Drought forecast',
  // Raised when an operator confirms a high or critical field report
  // (backend services/field_alerts), not by satellite analytics.
  field_incident: 'Field incident',
}

export function hazardLabel(hazard: string | null | undefined): string {
  if (!hazard) return 'Unknown hazard'
  return HAZARD_LABELS[hazard] ?? severityLabel(hazard)
}
