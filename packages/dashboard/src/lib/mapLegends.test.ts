// packages/dashboard/src/lib/mapLegends.test.ts
//
// The map legend says what the map draws: the right layer, the classes the
// backend actually uses with their ranges, and no colour key for a layer that
// has no data.
import { describe, expect, it } from 'vitest'

import { VEGETATION_COLOURS } from '@/components/geovision/mapScales'
import type { ClassBand, HazardRegion, RegionSummary } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'
import { buildLayerView, HAZARD_LAYERS } from './hazardLayers'
import { floodExtentLegend, legendForView, reliefLegend } from './mapLegends'
import { DROUGHT_TIER_BANDS, severityColour, STEP_COLOURS } from './severity'

// The backend's NDVI_CLASSES, highest first, as /geovision/regions serves them.
const NDVI_BANDS: ClassBand[] = [
  { min: 0.6, label: 'Very healthy' },
  { min: 0.45, label: 'Healthy' },
  { min: 0.3, label: 'Moderate' },
  { min: 0.15, label: 'Low' },
  { min: -1.01, label: 'Very low / bare' },
]

const region = (id: string, ndvi: number) =>
  ({ region_id: id, metrics: { ndvi: { value: ndvi } } }) as unknown as RegionSummary
const hazard = (id: string, score: number | null, level: string) =>
  ({ region_id: id, score, level }) as unknown as HazardRegion
const drought = (id: string, score: number, severity: string) =>
  ({ region_id: id, drought_score: score, severity, spi_value: -1.2 }) as unknown as DroughtScoreItem

describe('legendForView', () => {
  it('NDVI: five vegetation classes, dark green to dark red, with the server thresholds as ranges', () => {
    const view = buildLayerView('ndvi', {
      regions: new Map([['1', region('1', 0.52)]]),
      ndviBands: NDVI_BANDS,
    })
    const legend = legendForView(view)
    expect(legend.heading).toBe('Crop health')
    expect(legend.status).toBe('ok')
    expect(legend.items.map((i) => i.label)).toEqual([
      'Very healthy',
      'Healthy',
      'Moderate',
      'Low',
      'Very low / bare',
      'No data',
    ])
    // The thresholds stay on the view; the legend shows class names only.
    expect(legend.items.every((i) => i.range === undefined)).toBe(true)
    expect(legend.note).toBeUndefined()
    expect(legend.footer).toBeUndefined()
    expect(view.legend.items.map((i) => i.range)).toEqual([
      '≥ 0.60',
      '0.45 to < 0.60',
      '0.30 to < 0.45',
      '0.15 to < 0.30',
      '< 0.15',
      undefined,
    ])
    // Dark green for very healthy, dark red for bare: the conventional NDVI ramp.
    expect(legend.items[0].colour).toBe(VEGETATION_COLOURS[4])
    expect(legend.items[4].colour).toBe(VEGETATION_COLOURS[0])
    // The legend swatch is the colour the map paints for a value in that band.
    expect(view.colourFor('1')).toBe(legend.items[1].colour)
  })

  it('drought: the five tiers by name, without score ranges or the formula', () => {
    const view = buildLayerView('drought', { drought: new Map([['1', drought('1', 45, 'Moderate')]]) })
    const legend = legendForView(view)
    expect(legend.heading).toBe('Drought')
    // "Drought level" under "Drought" would repeat itself.
    expect(legend.subtitle).toBeUndefined()
    expect(legend.note).toBeUndefined()
    expect(legend.footer).toBeUndefined()
    const tiers = legend.items.filter((i) => i.label !== 'No data')
    expect(tiers.map((i) => i.label)).toEqual(DROUGHT_TIER_BANDS.map((b) => b.tier))
    expect(tiers.every((i) => i.range === undefined)).toBe(true)
    expect(view.legend.items.slice(0, 5).map((i) => i.range)).toEqual(['80–100', '60–79', '40–59', '20–39', '0–19'])
    expect(tiers[0].colour).toBe(severityColour('Normal'))
    expect(tiers[3].colour).toBe(severityColour('Severe'))
  })

  it('flood: the flood engine levels with their new-water thresholds', () => {
    const view = buildLayerView('flood', { flood: new Map([['1', hazard('1', 40, 'MODERATE')]]) })
    const legend = legendForView(view)
    const levels = legend.items.filter((i) => i.label !== 'No data')
    expect(levels.map((i) => i.label)).toEqual(['Severe', 'Major', 'Moderate', 'Minor', 'None'])
    expect(view.legend.items.slice(0, 5).map((i) => i.range)).toEqual([
      '≥ 35% new water',
      '20% to < 35% new water',
      '10% to < 20% new water',
      '5% to < 10% new water',
      '< 5% new water',
    ])
  })

  it('agricultural stress: crop stress hazard bands, higher = more severe', () => {
    const view = buildLayerView('crop', { crop: new Map([['1', hazard('1', 27, 'WATCH')]]) })
    const legend = legendForView(view)
    expect(HAZARD_LAYERS.some((l) => l.key === 'crop')).toBe(true)
    expect(legend.heading).toBe('Crop stress')
    expect(view.legend.items.slice(0, 5).map((i) => `${i.label} ${i.range}`)).toEqual([
      'Extreme ≥ 80',
      'Severe 60 to < 80',
      'Moderate 40 to < 60',
      'Watch 20 to < 40',
      'Normal < 20',
    ])
    expect(view.colourFor('1')).toBe(severityColour('WATCH'))
  })

  it('combined risk: uses the bands the API served', () => {
    const view = buildLayerView('risk', {
      risk: new Map([['1', hazard('1', 35, 'LOW')]]),
      riskBands: [
        { level: 'LOW', min_score: 0, max_score: 39, recommended_action: '' },
        { level: 'CRITICAL', min_score: 80, max_score: 100, recommended_action: '' },
        { level: 'MEDIUM', min_score: 40, max_score: 59, recommended_action: '' },
        { level: 'HIGH', min_score: 60, max_score: 79, recommended_action: '' },
      ],
    })
    const legend = legendForView(view)
    expect(legend.heading).toBe('Overall risk (all hazards)')
    expect(legend.items.map((i) => i.label)).toEqual(['Critical', 'High', 'Medium', 'Low', 'No data'])
    expect(view.legend.items.map((i) => `${i.label} ${i.range ?? ''}`.trim())).toEqual([
      'Critical 80–100',
      'High 60–79',
      'Medium 40–59',
      'Low 0–39',
      'No data',
    ])
  })

  it('never keeps the previous layer: each layer gets its own card id and heading', () => {
    const a = legendForView(buildLayerView('heat', { heat: new Map([['1', hazard('1', 22, 'WATCH')]]) }))
    const b = legendForView(buildLayerView('risk', { risk: new Map([['1', hazard('1', 22, 'LOW')]]) }))
    expect(a.id).not.toBe(b.id)
    expect(a.heading).not.toBe(b.heading)
  })

  it('a layer still loading says so instead of showing classes', () => {
    const legend = legendForView(buildLayerView('drought', {}), { loading: true })
    expect(legend.status).toBe('loading')
    expect(legend.items).toHaveLength(0)
  })

  it('an all-insufficient cycle is unavailable, with no swatches', () => {
    const legend = legendForView(buildLayerView('risk', { risk: new Map([['1', hazard('1', null, 'INSUFFICIENT_DATA')]]) }))
    expect(legend.status).toBe('unavailable')
    expect(legend.items).toHaveLength(0)
    expect(legend.reason).toMatch(/not enough information/)
  })

  it('no-data swatch is the shared grey, never green', () => {
    const legend = legendForView(buildLayerView('heat', { heat: new Map([['1', hazard('1', 22, 'WATCH')]]) }))
    expect(legend.items[legend.items.length - 1]).toEqual({ label: 'No data', colour: STEP_COLOURS.unknown })
  })
})

describe('overlay and 3D legends', () => {
  it('flood extent: a single blue class and the period, with no radar jargon', () => {
    const legend = floodExtentLegend({ colour: '#1d4ed8', thresholdDb: -15, dates: ['2026-09-02', '2026-08-28'] })
    expect(legend.items[0]).toEqual({ label: 'Newly flooded land', colour: '#1d4ed8' })
    expect(legend.items[1].colour).toBe('transparent')
    expect(legend.subtitle).toBe('Detected 2026-08-28 to 2026-09-02')
    expect(legend.note).toMatch(/not how deep/)
  })

  it('3D: column height is stated as a data encoding, terrain as measured elevation', () => {
    const view = buildLayerView('risk', { risk: new Map([['1', hazard('1', 35, 'LOW')]]) })
    const legend = reliefLegend({ columns: view.height, terrain: { exaggeration: 1.5 } })!
    expect(legend.items[0].label).toBe('Height: overall risk score 0–100 (taller = more severe)')
    expect(legend.items[1].label).toMatch(/measured elevation .*×1\.5/)
    expect(legend.note).toMatch(/not ground elevation/)
    expect(reliefLegend({ columns: null, terrain: null })).toBeNull()
  })

  it('drought columns rise with dryness, not with the health score', () => {
    const view = buildLayerView('drought', { drought: new Map([['1', drought('1', 85, 'Normal')], ['2', drought('2', 15, 'Extreme')]]) })
    expect(view.height.valueFor('2')!).toBeGreaterThan(view.height.valueFor('1')!)
    expect(view.height.label).toMatch(/taller = drier/)
  })
})
