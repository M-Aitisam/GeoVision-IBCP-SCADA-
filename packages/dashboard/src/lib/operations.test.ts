// packages/dashboard/src/lib/operations.test.ts
//
// Pure logic behind F2–F7: the shared severity scale, SPI classes, map layer
// views, the risk join, the report model, projection, and the small helpers.
// These pin the commitments that matter operationally: one colour per label,
// no data is never a number, levels come from the backend.
import { describe, expect, it } from 'vitest'
import type { FeatureCollection } from 'geojson'

import { sortRows } from '@/components/ui/SortableTable'
import type { HazardRegion, RegionSummary } from '@/services/api/geovisionApi'
import type { AlertRecord, DroughtScoreItem } from '@/services/api/operationsApi'
import { rangeParams, resolveRange, validateCustomRange } from './dateRange'
import { projectFeatures } from './geoPath'
import { cn } from './cn'
import { buildLayerView, firstAvailableLayer } from './hazardLayers'
import { buildReport, reportAvailability, type ReportConfig, type ReportSources } from './reportData'
import { buildRiskRows, defaultHazard, driverSummary, levelsFor, priorityList, riskDistribution, scoredCount } from './riskIndex'
import { canOperate, isAdmin } from './roles'
import { mergeSeries, seriesStats } from './series'
import {
  droughtTier,
  riskAction,
  severityColour,
  severityStep,
  spiClass,
  STEP_COLOURS,
} from './severity'

// --- fixtures -----------------------------------------------------------------

function hazard(region_id: string, score: number | null, level: string, province = 'Sindh'): HazardRegion {
  return {
    region_id, province, district: `D${region_id}`, name: `D${region_id}`, score, level: level as HazardRegion['level'],
    confidence: 0.8, primary_driver: null, reason: `reason ${region_id}`, previous_level: null,
    consecutive_periods: 1, data_quality: null, status: 'ok',
  }
}

function drought(region_id: string, score: number, severity: DroughtScoreItem['severity'], spi: number | null = null): DroughtScoreItem {
  return {
    region_id, region_type: 'district', province: 'Punjab', district: `D${region_id}`,
    drought_score: score, severity, score_date: '2026-07-26', ndvi_value: 0.3, spi_value: spi, lst_anomaly_c: 1.2,
  }
}

// --- severity scale -------------------------------------------------------------

describe('severity scale', () => {
  it('gives each label exactly one colour, across vocabularies', () => {
    // The same word must never change colour between screens.
    expect(severityColour('CRITICAL')).toBe(severityColour('critical'))
    expect(severityColour('EXTREME')).toBe(severityColour('CRITICAL'))
    expect(severityColour('SEVERE')).toBe(severityColour('WARNING'))
    expect(severityColour('Normal')).toBe(severityColour('LOW'))
  })

  it('orders the drought tiers along the ramp', () => {
    expect(['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme'].map(severityStep)).toEqual([0, 1, 2, 3, 4])
  })

  it('renders unknown and insufficient data grey, never green', () => {
    expect(severityColour('INSUFFICIENT_DATA')).toBe(STEP_COLOURS.unknown)
    expect(severityColour(null)).toBe(STEP_COLOURS.unknown)
    expect(severityColour('INSUFFICIENT_DATA')).not.toBe(STEP_COLOURS[0])
  })

  it.each([
    [100, 'Normal'], [80, 'Normal'], [79, 'Watch'], [60, 'Watch'], [59, 'Moderate'],
    [40, 'Moderate'], [39, 'Severe'], [20, 'Severe'], [19, 'Extreme'], [0, 'Extreme'],
  ])('droughtTier(%i) matches the backend classifier: %s', (score, tier) => {
    expect(droughtTier(score)).toBe(tier)
  })

  it('maps risk actions by backend level, and none for insufficient data', () => {
    expect(riskAction('CRITICAL')).toBe('Immediate intervention required')
    expect(riskAction('low')).toBe('Standard monitoring protocols')
    expect(riskAction('INSUFFICIENT_DATA')).toBeNull()
  })
})

describe('SPI classes (McKee)', () => {
  it.each([
    [2.4, 'Extremely wet'], [1.5, 'Very wet'], [1.0, 'Moderately wet'], [0.99, 'Near normal'],
    [-0.99, 'Near normal'], [-1.0, 'Moderately dry'], [-1.5, 'Severely dry'], [-2.0, 'Extremely dry'], [-2.7, 'Extremely dry'],
  ])('%f is %s', (spi, label) => {
    expect(spiClass(spi)?.label.startsWith(label)).toBe(true)
  })

  it('returns null for missing values', () => {
    expect(spiClass(null)).toBeNull()
    expect(spiClass(Number.NaN)).toBeNull()
  })
})

// --- map layers -------------------------------------------------------------------

describe('buildLayerView', () => {
  it('reports the drought layer unavailable, with a reason, when nothing is scored', () => {
    const view = buildLayerView('drought', { drought: new Map() })
    expect(view.available).toBe(false)
    expect(view.unavailableReason).toMatch(/No drought scores/)
    expect(view.colourFor('X')).toBeNull()
  })

  it('colours drought by the stored tier and states the score direction', () => {
    const view = buildLayerView('drought', { drought: new Map([['1', drought('1', 31, 'Severe')]]) })
    expect(view.available).toBe(true)
    expect(view.colourFor('1')).toBe(severityColour('Severe'))
    expect(view.valueText('1')).toBe('Severe · 31/100')
    expect(view.legend.title).toMatch(/higher = healthier/)
  })

  it('treats SPI as unavailable when every score lacks it', () => {
    const view = buildLayerView('spi', { drought: new Map([['1', drought('1', 50, 'Moderate', null)]]) })
    expect(view.available).toBe(false)
    expect(view.valueText('1')).toBe('No data')
  })

  it('explains an all-insufficient hazard cycle instead of showing grey silently', () => {
    const rows = new Map([['1', hazard('1', null, 'INSUFFICIENT_DATA')]])
    const view = buildLayerView('risk', { risk: rows })
    expect(view.available).toBe(false)
    expect(view.unavailableReason).toMatch(/INSUFFICIENT_DATA/)
    expect(view.valueText('1')).toBe('Insufficient data')
  })

  it('labels LST as raw temperature, not an anomaly', () => {
    const region = { region_id: '1', metrics: { lst_day_c: { value: 38.2 } } } as unknown as RegionSummary
    const view = buildLayerView('lst', { regions: new Map([['1', region]]) })
    expect(view.valueText('1')).toBe('38.2 °C')
    expect(view.legend.title).toMatch(/raw temperature, not anomaly/)
  })
})

// --- risk index ----------------------------------------------------------------------

describe('risk index', () => {
  const multi = [hazard('1', 82, 'CRITICAL'), hazard('2', 30, 'MEDIUM'), hazard('3', null, 'INSUFFICIENT_DATA')]
  const rows = buildRiskRows(multi, [hazard('1', 70, 'SEVERE')], [hazard('2', 12, 'NORMAL')])

  it('joins drought and flood components by region', () => {
    expect(rows[0]).toMatchObject({ riskScore: 82, droughtScore: 70, floodScore: null, action: 'Immediate intervention required' })
    expect(rows[1]).toMatchObject({ floodScore: 12, droughtScore: null })
  })

  it('never assigns an action to an unscored district', () => {
    expect(rows[2].action).toBeNull()
    expect(rows[2].riskScore).toBeNull()
  })

  it('counts unscored districts as their own bucket', () => {
    const buckets = Object.fromEntries(riskDistribution(rows).map((b) => [b.level, b.count]))
    expect(buckets).toMatchObject({ CRITICAL: 1, MEDIUM: 1, HIGH: 0, LOW: 0, INSUFFICIENT_DATA: 1 })
  })

  it('orders the priority list by backend score and excludes unscored rows', () => {
    expect(priorityList(rows).map((r) => r.regionId)).toEqual(['1', '2'])
  })
})

// --- table sorting --------------------------------------------------------------

describe('sortRows', () => {
  it('sorts missing values last in both directions', () => {
    const rows = [{ v: 5 }, { v: null }, { v: 9 }]
    const get = (r: { v: number | null }) => r.v
    expect(sortRows(rows, get, 'desc').map((r) => r.v)).toEqual([9, 5, null])
    expect(sortRows(rows, get, 'asc').map((r) => r.v)).toEqual([5, 9, null])
  })
})

// --- series and dates ---------------------------------------------------------------

describe('series helpers', () => {
  it('merges regions by date and leaves gaps as absent keys, not zero', () => {
    const rows = mergeSeries({
      a: [{ date: '2026-01-02', value: 1 }, { date: '2026-01-01', value: null }],
      b: [{ date: '2026-01-01', value: 3 }],
    })
    expect(rows).toEqual([{ date: '2026-01-01', b: 3 }, { date: '2026-01-02', a: 1 }])
  })

  it('reports nulls, not zeros, for an empty series', () => {
    expect(seriesStats([{ date: '2026-01-01', value: null }])).toEqual({ count: 0, mean: null, min: null, max: null, latest: null })
  })

  it('computes mean, extremes and latest', () => {
    const s = seriesStats([
      { date: '2026-01-03', value: 40 },
      { date: '2026-01-01', value: 10 },
      { date: '2026-01-02', value: 70 },
    ])
    expect(s.mean).toBe(40)
    expect(s.min).toEqual({ value: 10, date: '2026-01-01' })
    expect(s.max).toEqual({ value: 70, date: '2026-01-02' })
    expect(s.latest).toEqual({ value: 40, date: '2026-01-03' })
  })
})

describe('date ranges', () => {
  const today = new Date('2026-09-22T12:00:00')
  it('sends presets as the backend range key', () => {
    expect(rangeParams({ kind: 'preset', preset: '3m' })).toEqual({ range: '3m' })
    expect(rangeParams({ kind: 'custom', start: '2026-01-01', end: '2026-02-01' })).toEqual({ start: '2026-01-01', end: '2026-02-01' })
  })
  it('resolves presets to concrete dates', () => {
    expect(resolveRange({ kind: 'preset', preset: '30d' }, today)).toEqual({ start: '2026-08-23', end: '2026-09-22' })
  })
  it('rejects inverted and future custom windows', () => {
    expect(validateCustomRange('2026-05-01', '2026-04-01', today)).toMatch(/on or before/)
    expect(validateCustomRange('2026-09-01', '2026-10-01', today)).toMatch(/future/)
    expect(validateCustomRange('2026-01-01', '2026-02-01', today)).toBeNull()
  })
})

describe('roles', () => {
  it('mirrors require_operator and require_admin', () => {
    expect([canOperate('admin'), canOperate('operator'), canOperate('user'), canOperate(null)]).toEqual([true, true, false, false])
    expect([isAdmin('admin'), isAdmin('operator')]).toEqual([true, false])
  })
})

// --- projection --------------------------------------------------------------------

describe('projectFeatures', () => {
  const square = (id: string, x: number): FeatureCollection['features'][number] => ({
    type: 'Feature',
    properties: { region_id: id },
    geometry: { type: 'Polygon', coordinates: [[[x, 30], [x + 1, 30], [x + 1, 31], [x, 31], [x, 30]]] },
  })
  const fc: FeatureCollection = { type: 'FeatureCollection', features: [square('a', 60), square('b', 70)] }

  it('produces one closed path per region inside the viewport', () => {
    const paths = projectFeatures(fc, 200, 100)
    expect(paths.map((p) => p.regionId)).toEqual(['a', 'b'])
    for (const p of paths) {
      expect(p.d.endsWith('Z')).toBe(true)
      const nums = p.d.match(/-?\d+(\.\d+)?/g)!.map(Number)
      expect(Math.min(...nums)).toBeGreaterThanOrEqual(0)
      expect(Math.max(...nums)).toBeLessThanOrEqual(200)
    }
  })

  it('filters to the included regions', () => {
    expect(projectFeatures(fc, 200, 100, (id) => id === 'b').map((p) => p.regionId)).toEqual(['b'])
  })

  it('returns nothing for missing geometry rather than throwing', () => {
    expect(projectFeatures(undefined, 200, 100)).toEqual([])
  })
})

// --- report model --------------------------------------------------------------------

describe('report model', () => {
  const sections = { summary: true, map: true, scores: true, charts: true, alerts: true, recommendations: true }
  const base: ReportConfig = { type: 'drought', province: null, regionId: null, range: { kind: 'preset', preset: '1y' }, sections }

  it('marks report types unavailable, with reasons, when there is no data', () => {
    expect(reportAvailability('drought', base, { drought: [] })).toEqual({
      available: false,
      reason: expect.stringMatching(/No Module 9.2 drought scores/),
    })
    expect(reportAvailability('multi_hazard', base, { multi: [hazard('1', null, 'INSUFFICIENT_DATA')] }).reason).toMatch(/insufficient data/)
    expect(reportAvailability('district', base, {}).available).toBe(false)
    expect(reportAvailability('district', { ...base, regionId: '1' }, {}).available).toBe(true)
  })

  it('computes drought statistics only from the rows it was given', () => {
    const report = buildReport(base, { drought: [drought('1', 30, 'Severe'), drought('2', 90, 'Normal')] }, new Date('2026-09-22'))
    const summary = Object.fromEntries(report.summary.map((s) => [s.label, s.value]))
    expect(summary['Districts scored']).toBe('2')
    expect(summary['Mean drought score']).toBe('60.0')
    expect(summary['Severe districts']).toBe('1')
    expect(summary['Extreme districts']).toBe('0')
    // Worst (lowest score) first.
    expect(report.table.rows[0][0]).toBe('D1')
    expect(report.recommendations.items).toEqual([])
    expect(report.recommendations.note).toMatch(/no recommended actions/)
  })

  it('prints missing values as n/a, never 0', () => {
    const report = buildReport(base, { drought: [drought('1', 30, 'Severe', null)] })
    expect(report.table.rows[0][4]).toBe('n/a')
  })

  it('attributes multi-hazard recommendations to their documented source', () => {
    const report = buildReport(
      { ...base, type: 'multi_hazard' },
      { multi: [hazard('1', 82, 'CRITICAL'), hazard('2', null, 'INSUFFICIENT_DATA')] }
    )
    expect(report.recommendations.items).toEqual(['Critical (1 district): Immediate intervention required'])
    // The wording is the backend's: intelligence/hazards.py RECOMMENDED_ACTIONS
    // is the single definition, and the report cites it rather than the
    // proposal section it originally came from.
    expect(report.recommendations.source).toMatch(/hazards\.py/)
    expect(report.notes.join(' ')).toMatch(/1 district\(s\) in scope had insufficient data/)
  })

  it('scopes rows and alerts to the chosen province and period', () => {
    const alert = (id: string, province: string, date: string) =>
      ({ alert_id: id, hazard: 'drought', region_id: id, province, reference_date: date, severity: 'WARNING', status: 'active', reason: null, district: null, region_name: null }) as unknown as AlertRecord
    const report = buildReport(
      { ...base, province: 'Punjab', range: { kind: 'custom', start: '2026-07-01', end: '2026-07-31' } },
      {
        drought: [drought('1', 30, 'Severe'), { ...drought('2', 50, 'Moderate'), province: 'Sindh' }],
        alerts: [alert('a', 'Punjab', '2026-07-10T00:00:00'), alert('b', 'Punjab', '2026-06-01'), alert('c', 'Sindh', '2026-07-10')],
      }
    )
    expect(report.table.rows.map((r) => r[0])).toEqual(['D1'])
    expect(report.alerts).toHaveLength(1)
  })
})

// --- real-data integration (hazard tabs, extra layers, extra reports) ----------

describe('hazard-aware risk index', () => {
  it('opens on multi-hazard when scored, otherwise the first hazard with scores', () => {
    expect(defaultHazard({ multi_hazard: 3, heat_stress: 119 })).toBe('multi_hazard')
    expect(defaultHazard({ multi_hazard: 0, drought: 0, flood: 0, heat_stress: 119 })).toBe('heat_stress')
    expect(defaultHazard({})).toBeNull()
  })

  it('uses each hazard’s own backend vocabulary', () => {
    expect(levelsFor('multi_hazard')).toEqual(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
    expect(levelsFor('flood')).toEqual(['NONE', 'MINOR', 'MODERATE', 'MAJOR', 'SEVERE'])
    expect(levelsFor('heat_stress')).toEqual(['NORMAL', 'WATCH', 'MODERATE', 'SEVERE', 'EXTREME'])
  })

  it('counts single-hazard levels and ignores unscored rows', () => {
    const rows = buildRiskRows([hazard('1', 42, 'MODERATE'), hazard('2', 25, 'WATCH'), hazard('3', null, 'INSUFFICIENT_DATA')])
    const buckets = Object.fromEntries(riskDistribution(rows, levelsFor('heat_stress')).map((b) => [b.level, b.count]))
    expect(buckets).toMatchObject({ MODERATE: 1, WATCH: 1, INSUFFICIENT_DATA: 1, NORMAL: 0 })
    expect(scoredCount([hazard('1', 42, 'MODERATE'), hazard('3', null, 'INSUFFICIENT_DATA')])).toBe(1)
  })

  it('summarises the backend’s primary drivers, most frequent first', () => {
    const withDriver = (id: string, driver: string | null, score: number | null = 30) => ({
      ...hazard(id, score, score === null ? 'INSUFFICIENT_DATA' : 'WATCH'),
      primary_driver: driver,
    })
    const rows = buildRiskRows([withDriver('1', 'Night LST'), withDriver('2', 'Night LST'), withDriver('3', 'Day LST'), withDriver('4', 'Day LST', null)])
    expect(driverSummary(rows)).toEqual([
      { driver: 'Night LST', count: 2 },
      { driver: 'Day LST', count: 1 },
    ])
  })

  it('gives flood levels a colour on the shared ramp', () => {
    expect(severityColour('NONE')).toBe(STEP_COLOURS[0])
    expect(severityColour('MINOR')).toBe(STEP_COLOURS[1])
    expect(severityColour('MAJOR')).toBe(STEP_COLOURS[3])
  })
})

describe('rainfall and heat layers', () => {
  const region = (id: string, total: number | null, observations: number) =>
    ({
      region_id: id,
      metrics: {},
      rainfall_window_total: { value: total, unit: 'mm', observations, period: { start: '2026-06-24', end: '2026-09-21' } },
    }) as unknown as RegionSummary

  it('shows the rainfall total with the number of stored days, never a bare total', () => {
    const view = buildLayerView('rain', { regions: new Map([['1', region('1', 15.7, 15)], ['2', region('2', 40, 20)]]) })
    expect(view.available).toBe(true)
    expect(view.valueText('1')).toBe('15.7 mm (sum of 15 stored days)')
  })

  it('treats a window with no stored days as no data, not 0 mm', () => {
    const view = buildLayerView('rain', { regions: new Map([['1', region('1', 0, 0)]]) })
    expect(view.available).toBe(false)
    expect(view.colourFor('1')).toBeNull()
    expect(view.valueText('1')).toBe('No data')
  })

  it('colours heat stress by the backend level', () => {
    const view = buildLayerView('heat', { heat: new Map([['1', hazard('1', 42, 'MODERATE')]]) })
    expect(view.available).toBe(true)
    expect(view.colourFor('1')).toBe(severityColour('MODERATE'))
    expect(view.valueText('1')).toBe('Moderate · 42/100')
  })

  it('opens the map on the first layer that has data', () => {
    const views = {
      drought: buildLayerView('drought', { drought: new Map() }),
      ndvi: buildLayerView('ndvi', {}),
      heat: buildLayerView('heat', { heat: new Map([['1', hazard('1', 42, 'MODERATE')]]) }),
    } as unknown as Parameters<typeof firstAvailableLayer>[0]
    expect(firstAvailableLayer(views, ['drought', 'ndvi', 'heat'])).toBe('heat')
    expect(firstAvailableLayer(views, ['drought', 'ndvi'])).toBe('drought')
  })
})

describe('conditions and heat stress reports', () => {
  const sections = { summary: true, map: true, scores: true, charts: true, alerts: true, recommendations: true }
  const cfg = (type: ReportConfig['type']): ReportConfig => ({ type, province: null, regionId: null, range: { kind: 'preset', preset: '1y' }, sections })
  const latest = {
    period: { start: '2026-06-24', end: '2026-09-21' },
    classification: { ndvi: [{ min: 0.5, label: 'Dense' }, { min: 0.2, label: 'Moderate' }, { min: -1, label: 'Bare' }], crop_condition: [] },
    regions: [
      {
        region_id: '1', province: 'Sindh', district: 'D1', name: 'D1', vegetation_status: 'Very low / bare', crop_condition: 'Critical',
        latest_observation: '2026-08-29',
        metrics: { ndvi: { value: 0.08 }, lst_day_c: { value: 40 } },
        rainfall_window_total: { value: 10, unit: 'mm', observations: 15, period: { start: '', end: '' } },
      },
      {
        region_id: '2', province: 'Punjab', district: 'D2', name: 'D2', vegetation_status: 'Moderate', crop_condition: 'Fair',
        latest_observation: '2026-08-29',
        metrics: { ndvi: { value: 0.3 }, lst_day_c: { value: 30 } },
        rainfall_window_total: { value: 0, unit: 'mm', observations: 0, period: { start: '', end: '' } },
      },
    ],
  } as unknown as ReportSources['latest']

  it('builds the conditions report from the latest observations only', () => {
    expect(reportAvailability('conditions', cfg('conditions'), { latest }).available).toBe(true)
    expect(reportAvailability('conditions', cfg('conditions'), {}).available).toBe(false)
    const report = buildReport(cfg('conditions'), { latest })
    const summary = Object.fromEntries(report.summary.map((s) => [s.label, s.value]))
    expect(summary['Mean NDVI']).toBe('0.190')
    expect(summary['Mean daytime LST']).toBe('35.0 °C')
    // District 2 stored no rainfall days: excluded from the mean, n/a in the table.
    expect(summary['Mean 3-month rainfall']).toBe('10.0 mm')
    expect(report.table.rows[0][0]).toBe('D1')
    expect(report.table.rows[1][5]).toBe('n/a')
    expect(report.chart && report.chart.kind === 'bar' && report.chart.bars.map((b) => [b.label, b.value])).toEqual([
      ['Bare', 1],
      ['Moderate', 1],
      ['Dense', 0],
    ])
  })

  it('builds the heat stress report in the hazard vocabulary', () => {
    const heat = [{ ...hazard('1', 42, 'MODERATE'), primary_driver: 'Night LST' }, hazard('2', null, 'INSUFFICIENT_DATA')]
    expect(reportAvailability('heat_stress', cfg('heat_stress'), { heat }).available).toBe(true)
    const report = buildReport(cfg('heat_stress'), { heat, referenceDate: '2026-09-21' })
    const summary = Object.fromEntries(report.summary.map((s) => [s.label, s.value]))
    expect(summary['Districts scored']).toBe('1')
    expect(summary['Moderate districts']).toBe('1')
    expect(summary['Most common driver']).toBe('Night LST (1)')
    expect(report.title).toBe('Heat stress report')
  })

  it('reports flood in its own backend levels', () => {
    const report = buildReport(cfg('flood'), { flood: [hazard('1', 55, 'MAJOR')] })
    expect(report.chart && report.chart.kind === 'bar' && report.chart.bars.map((b) => b.label)).toEqual([
      'None',
      'Minor',
      'Moderate',
      'Major',
      'Severe',
    ])
  })
})

describe('cn', () => {
  it('keeps the custom font sizes next to a text colour', () => {
    expect(cn('text-label text-content-muted')).toBe('text-label text-content-muted')
    expect(cn('text-caption', 'text-sm')).toBe('text-sm')
  })
})
