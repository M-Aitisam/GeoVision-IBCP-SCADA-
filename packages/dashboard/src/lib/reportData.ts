// packages/dashboard/src/lib/reportData.ts
//
// The report model. ONE pure function turns API data into ReportData, and both
// the on-screen preview and the PDF render that same object. Two renderers
// computing their own statistics would eventually disagree about a number.
//
// Rules, same as the rest of the dashboard:
//   - every figure is computed from rows the API returned
//   - a report type with no data is unavailable, with the reason stated
//   - missing values print as "n/a", never 0
//   - recommendations appear only where the project has a documented source
//     (proposal §9.6 risk actions keyed by the backend level)
import { categoricalColour, paletteFor } from '@/components/geovision/mapScales'
import { CLASS_COLOUR, type DamageSummary } from '@/services/api/buildingDamageApi'
import type {
  HazardRegion,
  HierarchyResponse,
  RegionDetail,
  RegionsResponse,
  SeriesPoint,
} from '@/services/api/geovisionApi'
import type {
  AlertRecord,
  DroughtScoreDetail,
  DroughtScoreItem,
} from '@/services/api/operationsApi'
import { formatDay, rangeLabel, resolveRange, type DateRange } from './dateRange'
import { buildRiskRows, riskDistribution } from './riskIndex'
import {
  DROUGHT_TIERS,
  FLOOD_LEVELS,
  HAZARD_LEVELS,
  RISK_ACTION_SOURCE,
  RISK_ACTIONS,
  RISK_LEVELS,
  STEP_COLOURS,
  hazardLabel,
  severityColour,
  severityLabel,
} from './severity'

export type ReportType =
  | 'conditions'
  | 'drought'
  | 'flood'
  | 'heat_stress'
  | 'multi_hazard'
  | 'building_damage'
  | 'district'
export type SectionKey = 'summary' | 'map' | 'scores' | 'charts' | 'alerts' | 'recommendations'

export const SECTION_LABELS: Record<SectionKey, string> = {
  summary: 'Executive summary',
  map: 'Map',
  scores: 'Scores table',
  charts: 'Charts',
  alerts: 'Alert history',
  recommendations: 'Recommendations',
}

export const REPORT_TYPES: Array<{ key: ReportType; label: string; description: string }> = [
  { key: 'conditions', label: 'Vegetation & climate conditions', description: 'Latest NDVI, land surface temperature and rainfall per district' },
  { key: 'drought', label: 'Drought report', description: 'Module 9.2 weekly drought scores' },
  { key: 'heat_stress', label: 'Heat stress report', description: 'Heat stress hazard scores, latest analytics cycle' },
  { key: 'flood', label: 'Flood report', description: 'Flood hazard scores, latest analytics cycle' },
  { key: 'multi_hazard', label: 'Multi-hazard risk report', description: 'Risk index with drought and flood components' },
  { key: 'building_damage', label: 'Building damage report', description: 'Module 9.5 building-level damage from pre/post-flood Sentinel-1' },
  { key: 'district', label: 'District summary', description: 'Everything known about one district' },
]

export interface ReportConfig {
  type: ReportType
  province: string | null
  regionId: string | null
  range: DateRange
  sections: Record<SectionKey, boolean>
}

export interface ReportSources {
  regions?: HierarchyResponse['regions']
  drought?: DroughtScoreItem[]
  droughtHazard?: HazardRegion[]
  flood?: HazardRegion[]
  heat?: HazardRegion[]
  multi?: HazardRegion[]
  /** Latest observations per district (/geovision/regions). */
  latest?: RegionsResponse
  referenceDate?: string | null
  alerts?: AlertRecord[]
  /** Module 9.5 summary (latest assessment per district). */
  damage?: DamageSummary
  district?: {
    detail: DroughtScoreDetail | null | undefined
    observations: RegionDetail | undefined
    ndviSeries: SeriesPoint[] | undefined
  }
}

export interface ReportData {
  title: string
  geography: string
  period: string
  generatedAt: string
  sections: Record<SectionKey, boolean>
  summary: Array<{ label: string; value: string }>
  map: { colours: Record<string, string>; include: string[]; legend: Array<{ label: string; colour: string }> }
  table: { title: string; columns: string[]; rows: string[][] }
  chart:
    | { kind: 'bar'; title: string; bars: Array<{ label: string; value: number; colour: string }> }
    | { kind: 'line'; title: string; unit: string; points: Array<{ date: string; value: number }> }
    | null
  alerts: Array<{ date: string; severity: string; type: string; place: string; status: string; reason: string }>
  recommendations: { items: string[]; source: string | null; note: string | null }
  notes: string[]
}

const NA = 'n/a'
const num = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? NA : v.toFixed(d))

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

function inScope(config: ReportConfig, sources: ReportSources) {
  const provinceOf = new Map((sources.regions ?? []).map((r) => [r.region_id, r.province]))
  return (regionId: string, province?: string | null) => {
    if (config.regionId) return regionId === config.regionId
    if (config.province) return (province ?? provinceOf.get(regionId)) === config.province
    return true
  }
}

function geographyLabel(config: ReportConfig, sources: ReportSources): string {
  if (config.regionId) {
    const r = sources.regions?.find((x) => x.region_id === config.regionId)
    return r ? `${r.district ?? r.name}${r.province ? `, ${r.province}` : ''} (district)` : `District ${config.regionId}`
  }
  return config.province ? `${config.province} province` : 'Pakistan (all monitored districts)'
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

export function reportAvailability(
  type: ReportType,
  config: Pick<ReportConfig, 'province' | 'regionId'>,
  sources: ReportSources
): { available: boolean; reason: string | null } {
  const scope = inScope({ ...config, type, range: { kind: 'preset', preset: '1y' }, sections: {} as ReportConfig['sections'] }, sources)
  if (type === 'district') {
    return config.regionId
      ? { available: true, reason: null }
      : { available: false, reason: 'Choose a district for a district summary.' }
  }
  if (type === 'drought') {
    const n = (sources.drought ?? []).filter((d) => scope(d.region_id, d.province)).length
    return n > 0
      ? { available: true, reason: null }
      : { available: false, reason: 'No Module 9.2 drought scores exist for this area yet.' }
  }
  if (type === 'building_damage') {
    const n = (sources.damage?.districts ?? []).filter((d) => scope(d.region_id, d.province)).length
    return n > 0
      ? { available: true, reason: null }
      : { available: false, reason: 'No building damage assessment is available for this event.' }
  }
  if (type === 'conditions') {
    const n = (sources.latest?.regions ?? []).filter(
      (r) => scope(r.region_id, r.province) && Object.values(r.metrics).some((m) => m?.value != null)
    ).length
    return n > 0
      ? { available: true, reason: null }
      : { available: false, reason: 'No satellite observations in the last 3 months for this area.' }
  }
  const rows = (type === 'flood' ? sources.flood : type === 'heat_stress' ? sources.heat : sources.multi) ?? []
  const scored = rows.filter((r) => r.score !== null && scope(r.region_id, r.province)).length
  const name = hazardLabel(type).toLowerCase()
  if (scored > 0) return { available: true, reason: null }
  return {
    available: false,
    reason:
      rows.length === 0
        ? `No ${name} scores have been computed yet.`
        : `The latest cycle has no ${name} score for any district in this area (insufficient data).`,
  }
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

function countBars<T>(rows: T[], levelOf: (r: T) => string, levels: string[]) {
  return levels.map((level) => ({
    label: severityLabel(level),
    value: rows.filter((r) => levelOf(r).toUpperCase() === level.toUpperCase()).length,
    colour: severityColour(level),
  }))
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null
}

export function buildReport(config: ReportConfig, sources: ReportSources, now: Date = new Date()): ReportData {
  const scope = inScope(config, sources)
  const { start, end } = resolveRange(config.range)
  const typeMeta = REPORT_TYPES.find((t) => t.key === config.type)!
  const notes: string[] = []

  const alertHazards: Record<ReportType, string[] | null> = {
    conditions: null,
    drought: ['drought'],
    flood: ['flood'],
    heat_stress: ['heat_stress'],
    multi_hazard: ['multi_hazard', 'drought', 'flood'],
    building_damage: ['building_damage'],
    district: null,
  }
  const hazards = alertHazards[config.type]
  const alerts = (sources.alerts ?? [])
    .filter((a) => scope(a.region_id, a.province))
    .filter((a) => !hazards || hazards.includes(a.hazard))
    .filter((a) => a.reference_date.slice(0, 10) >= start && a.reference_date.slice(0, 10) <= end)
    .sort((a, b) => b.reference_date.localeCompare(a.reference_date))
    .map((a) => ({
      date: formatDay(a.reference_date),
      severity: severityLabel(a.severity),
      type: hazardLabel(a.hazard),
      place: [a.region_name ?? a.district, a.province].filter(Boolean).join(', ') || a.region_id,
      status: severityLabel(a.status),
      reason: a.reason ?? '',
    }))

  const base = {
    title: typeMeta.label,
    geography: geographyLabel(config, sources),
    period: `${rangeLabel(config.range)} (${formatDay(start)} to ${formatDay(end)})`,
    generatedAt: now.toISOString(),
    sections: config.sections,
    alerts,
  }

  if (config.type === 'drought') {
    const rows = (sources.drought ?? []).filter((d) => scope(d.region_id, d.province))
    const latest = rows.map((r) => r.score_date).sort().slice(-1)[0]
    notes.push('Drought scores are the latest weekly score per district (0–100, higher = healthier); the period applies to alert history.')
    return {
      ...base,
      summary: [
        { label: 'Districts scored', value: String(rows.length) },
        { label: 'Mean drought score', value: num(mean(rows.map((r) => r.drought_score)), 1) },
        ...DROUGHT_TIERS.map((t) => ({ label: `${t} districts`, value: String(rows.filter((r) => r.severity === t).length) })),
        { label: 'Latest score week', value: latest ? formatDay(latest) : NA },
      ],
      map: {
        colours: Object.fromEntries(rows.map((r) => [r.region_id, severityColour(r.severity)])),
        include: rows.map((r) => r.region_id),
        legend: [...DROUGHT_TIERS.map((t) => ({ label: t, colour: severityColour(t) })), { label: 'No score', colour: STEP_COLOURS.unknown }],
      },
      table: {
        title: 'Drought scores by district',
        columns: ['District', 'Province', 'Score', 'Tier', 'SPI', 'NDVI', 'LST anomaly °C', 'Week ending'],
        rows: [...rows]
          .sort((a, b) => a.drought_score - b.drought_score)
          .map((r) => [
            r.district ?? r.region_id,
            r.province ?? NA,
            String(r.drought_score),
            r.severity,
            num(r.spi_value, 2),
            num(r.ndvi_value, 3),
            num(r.lst_anomaly_c, 1),
            formatDay(r.score_date),
          ]),
      },
      chart: { kind: 'bar', title: 'Districts per drought tier', bars: countBars(rows, (r) => r.severity, [...DROUGHT_TIERS]) },
      recommendations: { items: [], source: null, note: 'The backend produces no recommended actions for drought scores, so none are included.' },
      notes,
    }
  }

  if (config.type === 'building_damage') {
    const rows = (sources.damage?.districts ?? []).filter((d) => scope(d.region_id, d.province))
    // Totals summed from building counts in scope — never averaged percentages.
    const sum = (f: (d: (typeof rows)[number]) => number) => rows.reduce((a, d) => a + f(d), 0)
    const destroyed = sum((d) => d.destroyed)
    const partial = sum((d) => d.partial)
    const safe = sum((d) => d.safe)
    const insufficient = sum((d) => d.insufficient_data)
    const assessed = destroyed + partial + safe
    const density = assessed ? ((destroyed + partial) / assessed) * 100 : null
    const band = (v: number | null) =>
      v === null ? STEP_COLOURS.unknown : v >= 50 ? CLASS_COLOUR.DESTROYED : v >= 25 ? CLASS_COLOUR.PARTIAL : CLASS_COLOUR.SAFE
    notes.push(
      'Building-level change: |σ⁰ post − σ⁰ pre| / σ⁰ pre × 100 on linear Sentinel-1 VV intensity per footprint; >50% destroyed, 25–50% partial, <25% safe.',
      'Damage density = (destroyed + partial) / assessed buildings × 100. Insufficient-data buildings are excluded and never counted as safe.',
      sources.damage?.population_status ?? 'Population estimate unavailable',
      sources.damage?.tehsil_note ?? 'Tehsil aggregation is unavailable.',
      `GeoJSON: /api/v1/intelligence/damage/buildings/geojson${config.regionId ? `?region_id=${config.regionId}` : ''}`
    )
    return {
      ...base,
      summary: [
        { label: 'Districts assessed', value: String(rows.length) },
        { label: 'Buildings assessed', value: String(assessed) },
        { label: 'Destroyed', value: String(destroyed) },
        { label: 'Partial damage', value: String(partial) },
        { label: 'Safe', value: String(safe) },
        { label: 'Insufficient data', value: String(insufficient) },
        { label: 'Damage density', value: density === null ? NA : `${density.toFixed(1)}%` },
        { label: 'Affected population', value: 'Population estimate unavailable' },
      ],
      map: {
        colours: Object.fromEntries(rows.map((d) => [d.region_id, band(d.damage_density_pct)])),
        include: rows.map((d) => d.region_id),
        legend: [
          { label: 'Damage density ≥ 50%', colour: CLASS_COLOUR.DESTROYED },
          { label: '25–50%', colour: CLASS_COLOUR.PARTIAL },
          { label: '< 25%', colour: CLASS_COLOUR.SAFE },
          { label: 'Not assessed', colour: STEP_COLOURS.unknown },
        ],
      },
      table: {
        title: 'Building damage by district',
        columns: ['District', 'Province', 'Assessed', 'Destroyed', 'Partial', 'Safe', 'Insufficient', 'Damage density', 'Post-flood to'],
        rows: [...rows]
          .sort((a, b) => (b.damage_density_pct ?? -1) - (a.damage_density_pct ?? -1))
          .map((d) => [
            d.district ?? d.region_id,
            d.province ?? NA,
            String(d.assessed),
            String(d.destroyed),
            String(d.partial),
            String(d.safe),
            String(d.insufficient_data),
            d.damage_density_pct === null ? NA : `${d.damage_density_pct.toFixed(1)}%`,
            d.post_window_end ? formatDay(d.post_window_end) : NA,
          ]),
      },
      chart: {
        kind: 'bar',
        title: 'Buildings by damage class',
        bars: [
          { label: 'Destroyed', value: destroyed, colour: CLASS_COLOUR.DESTROYED },
          { label: 'Partial', value: partial, colour: CLASS_COLOUR.PARTIAL },
          { label: 'Safe', value: safe, colour: CLASS_COLOUR.SAFE },
          { label: 'Insufficient data', value: insufficient, colour: CLASS_COLOUR.INSUFFICIENT_DATA },
        ],
      },
      recommendations: { items: [], source: null, note: 'The backend produces no recommended actions for building damage, so none are included.' },
      notes,
    }
  }

  if (config.type === 'flood' || config.type === 'heat_stress') {
    const hazard = config.type
    const name = hazardLabel(hazard)
    const list = hazard === 'flood' ? sources.flood : sources.heat
    const rows = (list ?? []).filter((r) => r.score !== null && scope(r.region_id, r.province))
    // Each hazard in its own backend vocabulary: flood.py writes NONE..SEVERE,
    // the other hazards use DROUGHT_BANDS (NORMAL..EXTREME).
    const levels: readonly string[] = hazard === 'flood' ? FLOOD_LEVELS : HAZARD_LEVELS
    const drivers = new Map<string, number>()
    for (const r of rows) if (r.primary_driver) drivers.set(r.primary_driver, (drivers.get(r.primary_driver) ?? 0) + 1)
    const topDriver = Array.from(drivers).sort((a, b) => b[1] - a[1])[0]
    notes.push(`${name} scores from the analytics cycle of ${formatDay(sources.referenceDate)} (0–100, higher = more severe).`)
    return {
      ...base,
      summary: [
        { label: 'Districts scored', value: String(rows.length) },
        { label: `Mean ${name.toLowerCase()}`, value: num(mean(rows.map((r) => r.score as number)), 1) },
        { label: 'Highest', value: rows.length ? num(Math.max(...rows.map((r) => r.score as number))) : NA },
        ...[...levels]
          .reverse()
          .map((l) => ({ label: `${severityLabel(l)} districts`, value: String(rows.filter((r) => r.level === l).length) })),
        { label: 'Most common driver', value: topDriver ? `${topDriver[0]} (${topDriver[1]})` : NA },
      ],
      map: {
        colours: Object.fromEntries(rows.map((r) => [r.region_id, severityColour(r.level)])),
        include: (list ?? []).filter((r) => scope(r.region_id, r.province)).map((r) => r.region_id),
        legend: [...levels.map((l) => ({ label: severityLabel(l), colour: severityColour(l) })), { label: 'Not scored', colour: STEP_COLOURS.unknown }],
      },
      table: {
        title: `${name} by district`,
        columns: ['District', 'Province', 'Score', 'Level', 'Primary driver', 'Reason'],
        rows: [...rows]
          .sort((a, b) => (b.score as number) - (a.score as number))
          .map((r) => [r.name ?? r.district ?? r.region_id, r.province ?? NA, num(r.score), severityLabel(r.level), r.primary_driver ?? NA, r.reason ?? '']),
      },
      chart: { kind: 'bar', title: `Districts per ${name.toLowerCase()} level`, bars: countBars(rows, (r) => r.level, [...levels]) },
      recommendations: {
        items: [],
        source: null,
        note: `The backend produces no recommended actions for ${name.toLowerCase()} scores, so none are included.`,
      },
      notes,
    }
  }

  if (config.type === 'conditions') {
    const latest = sources.latest
    type Row = NonNullable<typeof latest>['regions'][number]
    const rows = (latest?.regions ?? []).filter((r) => scope(r.region_id, r.province))
    const bands = latest?.classification?.ndvi ?? []
    const palette = paletteFor('ndvi')
    const ndviOf = (r: Row) => r.metrics.ndvi?.value ?? null
    const lstOf = (r: Row) => r.metrics.lst_day_c?.value ?? null
    const rainOf = (r: Row) =>
      r.rainfall_window_total && r.rainfall_window_total.observations > 0 ? r.rainfall_window_total.value : null
    const values = (f: (r: Row) => number | null) => rows.map(f).filter((v): v is number => v !== null)
    const ndvis = values(ndviOf)
    const lsts = values(lstOf)
    const rains = values(rainOf)
    // Bands arrive highest-first; the palette runs low→high.
    const bandColour = (i: number) => palette[Math.max(0, palette.length - 1 - i)] ?? STEP_COLOURS.unknown
    const bandIndex = (v: number) => {
      const i = bands.findIndex((b) => v >= b.min)
      return i === -1 ? bands.length - 1 : i
    }
    const window = latest?.period ? `${formatDay(latest.period.start)} to ${formatDay(latest.period.end)}` : 'the last 3 months'
    notes.push(
      `Latest stored observation per district in ${window}: MODIS NDVI (MOD13Q1), MODIS daytime LST (MOD11A2, raw °C, not an anomaly) and CHIRPS rainfall.`
    )
    notes.push('Rainfall is the sum of the CHIRPS days stored in the window. The day count is shown because the rainfall record is still being backfilled.')
    return {
      ...base,
      summary: [
        { label: 'Districts with data', value: String(rows.length) },
        { label: 'Mean NDVI', value: num(mean(ndvis), 3) },
        { label: 'Lowest NDVI', value: ndvis.length ? num(Math.min(...ndvis), 3) : NA },
        { label: 'Mean daytime LST', value: lsts.length ? `${num(mean(lsts), 1)} °C` : NA },
        { label: 'Hottest district LST', value: lsts.length ? `${num(Math.max(...lsts), 1)} °C` : NA },
        { label: 'Mean 3-month rainfall', value: rains.length ? `${num(mean(rains), 1)} mm` : NA },
      ],
      map: {
        colours: Object.fromEntries(
          rows.filter((r) => ndviOf(r) !== null).map((r) => [r.region_id, categoricalColour(ndviOf(r), bands, palette)])
        ),
        include: rows.map((r) => r.region_id),
        legend: [
          ...bands.map((b, i) => ({ label: `NDVI ${b.label} (≥ ${b.min})`, colour: bandColour(i) })),
          { label: 'No data', colour: STEP_COLOURS.unknown },
        ],
      },
      table: {
        title: 'Latest conditions by district (lowest NDVI first)',
        columns: ['District', 'Province', 'NDVI', 'Vegetation', 'LST day °C', 'Rain mm (days)', 'Crop condition', 'Latest obs.'],
        rows: [...rows]
          .sort((a, b) => (ndviOf(a) ?? Infinity) - (ndviOf(b) ?? Infinity))
          .map((r) => {
            const rain = rainOf(r)
            return [
              r.district ?? r.name,
              r.province ?? NA,
              num(ndviOf(r), 3),
              r.vegetation_status ?? NA,
              num(lstOf(r), 1),
              rain !== null ? `${num(rain, 1)} (${r.rainfall_window_total?.observations})` : NA,
              r.crop_condition ?? NA,
              r.latest_observation ? formatDay(r.latest_observation) : NA,
            ]
          }),
      },
      chart: {
        kind: 'bar',
        title: 'Districts per NDVI band (server classification)',
        bars: bands
          .map((b, i) => ({ label: b.label, value: ndvis.filter((v) => bandIndex(v) === i).length, colour: bandColour(i) }))
          .reverse(),
      },
      recommendations: {
        items: [],
        source: null,
        note: 'Observations carry no recommended actions. The multi-hazard risk report holds the documented response matrix.',
      },
      notes,
    }
  }

  if (config.type === 'multi_hazard') {
    const rows = buildRiskRows(sources.multi, sources.droughtHazard, sources.flood).filter((r) => scope(r.regionId, r.province))
    const scored = rows.filter((r) => r.riskScore !== null)
    const buckets = riskDistribution(rows)
    notes.push(`Risk scores from the analytics cycle of ${formatDay(sources.referenceDate)} (0–100, higher = more severe).`)
    if (scored.length < rows.length) notes.push(`${rows.length - scored.length} district(s) in scope had insufficient data for a risk score and are excluded from the table.`)
    return {
      ...base,
      summary: [
        { label: 'Districts assessed', value: String(rows.length) },
        { label: 'Districts scored', value: String(scored.length) },
        ...[...RISK_LEVELS].reverse().map((l) => ({ label: `${severityLabel(l)} risk`, value: String(buckets.find((b) => b.level === l)?.count ?? 0) })),
      ],
      map: {
        colours: Object.fromEntries(scored.map((r) => [r.regionId, severityColour(r.riskLevel)])),
        include: rows.map((r) => r.regionId),
        legend: [...RISK_LEVELS.map((l) => ({ label: severityLabel(l), colour: severityColour(l) })), { label: 'Not scored', colour: STEP_COLOURS.unknown }],
      },
      table: {
        title: 'Multi-hazard risk by district',
        columns: ['District', 'Province', 'Drought', 'Flood', 'Risk', 'Level', 'Recommended action'],
        rows: [...scored]
          .sort((a, b) => (b.riskScore as number) - (a.riskScore as number))
          .map((r) => [r.name, r.province ?? NA, num(r.droughtScore), num(r.floodScore), num(r.riskScore), severityLabel(r.riskLevel), r.action ?? NA]),
      },
      chart: {
        kind: 'bar',
        title: 'Districts per risk level',
        bars: buckets.map((b) => ({ label: b.level === 'INSUFFICIENT_DATA' ? 'Not scored' : severityLabel(b.level), value: b.count, colour: severityColour(b.level) })),
      },
      recommendations: {
        items: [...RISK_LEVELS]
          .reverse()
          .filter((l) => (buckets.find((b) => b.level === l)?.count ?? 0) > 0)
          .map((l) => {
          const n = buckets.find((b) => b.level === l)?.count ?? 0
          return `${severityLabel(l)} (${n} district${n === 1 ? '' : 's'}): ${RISK_ACTIONS[l]}`
        }),
        source: RISK_ACTION_SOURCE,
        note: null,
      },
      notes,
    }
  }

  // --- district summary ------------------------------------------------------
  const id = config.regionId as string
  const detail = sources.district?.detail
  const region = sources.district?.observations?.region
  const pick = (list: HazardRegion[] | undefined) => list?.find((r) => r.region_id === id)
  const multi = pick(sources.multi)
  const dHaz = pick(sources.droughtHazard)
  const flood = pick(sources.flood)
  const heat = pick(sources.heat)
  const rain = region?.rainfall_window_total
  const ndvi = region?.metrics.ndvi
  const lst = region?.metrics.lst_day_c
  const series = (sources.district?.ndviSeries ?? [])
    .filter((p): p is SeriesPoint & { value: number } => p.value !== null)
    .map((p) => ({ date: p.bucket_start, value: p.value }))
  const action = multi && multi.score !== null ? RISK_ACTIONS[multi.level as keyof typeof RISK_ACTIONS] : undefined
  if (!detail) notes.push('No Module 9.2 drought score has been computed for this district.')

  return {
    ...base,
    summary: [
      { label: 'Drought score (9.2)', value: detail ? `${detail.drought_score}/100 · ${detail.severity}` : NA },
      { label: 'Drought score week', value: detail ? formatDay(detail.score_date) : NA },
      { label: 'SPI (30-day)', value: num(detail?.spi_value, 2) },
      { label: 'LST anomaly', value: detail?.lst_anomaly_c != null ? `${num(detail.lst_anomaly_c, 1)} °C` : NA },
      { label: 'Latest NDVI', value: ndvi ? `${num(ndvi.value, 3)} (${formatDay(ndvi.observation_date)})` : NA },
      { label: 'Latest LST (day, raw)', value: lst ? `${num(lst.value, 1)} °C (${formatDay(lst.observation_date)})` : NA },
      {
        label: 'Rainfall, 3 months',
        value: rain && rain.observations > 0 ? `${num(rain.value, 1)} mm (${rain.observations} stored days)` : NA,
      },
      { label: 'Heat stress', value: heat ? (heat.score !== null ? `${num(heat.score)} · ${severityLabel(heat.level)}` : severityLabel(heat.level)) : NA },
      { label: 'Multi-hazard risk', value: multi ? (multi.score !== null ? `${num(multi.score)} · ${severityLabel(multi.level)}` : severityLabel(multi.level)) : NA },
    ],
    map: {
      colours: detail ? { [id]: severityColour(detail.severity) } : {},
      include: [id],
      legend: [...DROUGHT_TIERS.map((t) => ({ label: t, colour: severityColour(t) })), { label: 'No score', colour: STEP_COLOURS.unknown }],
    },
    table: {
      title: 'Hazard scores (latest analytics cycle)',
      columns: ['Hazard', 'Score', 'Level', 'Reason'],
      rows: (
        [
          ['multi_hazard', multi],
          ['drought', dHaz],
          ['flood', flood],
          ['heat_stress', heat],
        ] as Array<[string, HazardRegion | undefined]>
      ).map(([h, r]) => [hazardLabel(h), num(r?.score), r ? severityLabel(r.level) : 'Not assessed', r?.reason ?? '']),
    },
    chart: series.length ? { kind: 'line', title: 'NDVI over the report period', unit: 'NDVI', points: series } : null,
    recommendations: action
      ? { items: [`${severityLabel(multi!.level)} risk: ${action}`], source: RISK_ACTION_SOURCE, note: null }
      : { items: [], source: null, note: 'No risk score for this district, so no recommended action applies.' },
    notes,
  }
}
