// Modules 3, 5 and 6 — the frontend's half of the contract.
//
// The backend owns every calculation and every threshold. What is tested here
// is that the frontend reads them rather than restating them, and that an
// unassessed district is never rendered as safe.
import { describe, expect, it } from 'vitest'

import { buildLayerView, HAZARD_LAYERS, type LayerData } from './hazardLayers'
import { buildRiskRows, levelsFor, RISK_HAZARDS } from './riskIndex'
import { DAMAGE_LEVELS, RISK_ACTIONS, riskAction, severityColour } from './severity'
import type { HazardRegion, RiskBand } from '@/services/api/geovisionApi'

function region(id: string, score: number | null, level: string): HazardRegion {
  return {
    region_id: id,
    name: `District ${id}`,
    province: 'Sindh',
    district: `District ${id}`,
    score,
    level: level as HazardRegion['level'],
    confidence: 0.6,
    primary_driver: 'SAR amplitude change over built-up area',
    reason: 'test',
    previous_level: null,
    consecutive_periods: 1,
    data_quality: 80,
    status: score === null ? 'insufficient_data' : 'ok',
  }
}

// ---------------------------------------------------------------------------
// Module 6 — the action text comes from the backend
// ---------------------------------------------------------------------------

const BANDS: RiskBand[] = [
  { level: 'CRITICAL', min_score: 80, max_score: 100, recommended_action: 'Immediate intervention required' },
  { level: 'HIGH', min_score: 60, max_score: 79, recommended_action: 'Priority monitoring and pre-positioning' },
  { level: 'MEDIUM', min_score: 40, max_score: 59, recommended_action: 'Regular monitoring; standby readiness' },
  { level: 'LOW', min_score: 0, max_score: 39, recommended_action: 'Standard monitoring protocols' },
]

describe('riskAction', () => {
  it('prefers the action the backend served', () => {
    const served: RiskBand[] = [
      { ...BANDS[0], recommended_action: 'Evacuate immediately' },
    ]
    expect(riskAction('CRITICAL', served)).toBe('Evacuate immediately')
  })

  it('falls back to the mirrored constant when no classification was served', () => {
    expect(riskAction('HIGH', null)).toBe('Priority monitoring and pre-positioning')
  })

  it('keeps the fallback identical to the backend wording', () => {
    // If these drift, a cached response renders different advice from a fresh
    // one for the same district.
    for (const band of BANDS) {
      expect(RISK_ACTIONS[band.level as keyof typeof RISK_ACTIONS]).toBe(
        band.recommended_action
      )
    }
  })

  it('gives an unassessed district no action at all', () => {
    expect(riskAction('INSUFFICIENT_DATA', BANDS)).toBeNull()
    expect(riskAction(null, BANDS)).toBeNull()
  })
})

describe('buildRiskRows', () => {
  it('carries the damage component alongside drought and flood', () => {
    const rows = buildRiskRows(
      [region('1', 85, 'CRITICAL')],
      [region('1', 70, 'SEVERE')],
      [region('1', 40, 'MODERATE')],
      [region('1', 62, 'DESTROYED')],
      BANDS
    )
    expect(rows[0].droughtScore).toBe(70)
    expect(rows[0].floodScore).toBe(40)
    expect(rows[0].damageScore).toBe(62)
    expect(rows[0].damageLevel).toBe('DESTROYED')
    expect(rows[0].action).toBe('Immediate intervention required')
  })

  it('gives an unscored district no action', () => {
    const rows = buildRiskRows([region('2', null, 'INSUFFICIENT_DATA')], [], [], [], BANDS)
    expect(rows[0].riskScore).toBeNull()
    expect(rows[0].action).toBeNull()
  })

  it('leaves damage null when no damage cycle has run', () => {
    const rows = buildRiskRows([region('1', 50, 'MEDIUM')], [], [], [], BANDS)
    expect(rows[0].damageScore).toBeNull()
    expect(rows[0].damageLevel).toBeNull()
  })
})

describe('risk hazard tabs', () => {
  it('offers building damage as its own hazard', () => {
    expect(RISK_HAZARDS).toContain('building_damage')
  })

  it('uses the damage engine three-class vocabulary, not the five-band one', () => {
    expect(levelsFor('building_damage')).toEqual(DAMAGE_LEVELS)
    expect(levelsFor('building_damage')).toHaveLength(3)
  })

  it('keeps each hazard on its own vocabulary', () => {
    expect(levelsFor('multi_hazard')).toEqual(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
    expect(levelsFor('flood')).toEqual(['NONE', 'MINOR', 'MODERATE', 'MAJOR', 'SEVERE'])
    expect(levelsFor('drought')).toEqual(['NORMAL', 'WATCH', 'MODERATE', 'SEVERE', 'EXTREME'])
  })
})

// ---------------------------------------------------------------------------
// Module 5 — the damage map layer
// ---------------------------------------------------------------------------

describe('damage layer', () => {
  it('is offered as a map layer', () => {
    expect(HAZARD_LAYERS.map((l) => l.key)).toContain('damage')
  })

  it('says in its source line that it is not a per-building count', () => {
    const meta = HAZARD_LAYERS.find((l) => l.key === 'damage')!
    expect(meta.source).toMatch(/not a per-building count/i)
  })

  it('colours a district by its damage class', () => {
    const data: LayerData = {
      damage: new Map([
        ['1', region('1', 80, 'DESTROYED')],
        ['2', region('2', 30, 'PARTIAL')],
        ['3', region('3', 5, 'SAFE')],
      ]),
    }
    const view = buildLayerView('damage', data)
    expect(view.available).toBe(true)
    expect(view.valueCount).toBe(3)
    expect(view.colourFor('1')).toBe(severityColour('DESTROYED'))
    expect(view.colourFor('3')).toBe(severityColour('SAFE'))
  })

  it('shows an unassessed district as not assessed, never as safe', () => {
    const data: LayerData = {
      damage: new Map([['1', region('1', null, 'INSUFFICIENT_DATA')]]),
    }
    const view = buildLayerView('damage', data)
    expect(view.available).toBe(false)
    expect(view.colourFor('1')).toBeNull()
    expect(view.valueText('9')).toBe('Not assessed')
    expect(view.unavailableReason).toMatch(/INSUFFICIENT_DATA/)
  })

  it('states why it is empty when no damage cycle has run', () => {
    const view = buildLayerView('damage', {})
    expect(view.available).toBe(false)
    expect(view.unavailableReason).toMatch(/no building damage scores/i)
  })

  it('labels its legend as an area measure', () => {
    const data: LayerData = { damage: new Map([['1', region('1', 80, 'DESTROYED')]]) }
    const view = buildLayerView('damage', data)
    expect(view.legend.title).toMatch(/area-level not per-building/i)
    // Three damage classes plus the no-data entry.
    expect(view.legend.items).toHaveLength(DAMAGE_LEVELS.length + 1)
  })
})

// ---------------------------------------------------------------------------
// Module 3 — flood keeps its own vocabulary on the same ramp
// ---------------------------------------------------------------------------

describe('flood and damage share one severity ramp', () => {
  it('puts the worst class of each vocabulary on the same colour', () => {
    expect(severityColour('DESTROYED')).toBe(severityColour('CRITICAL'))
    expect(severityColour('SAFE')).toBe(severityColour('NORMAL'))
  })

  it('never colours an unknown level green', () => {
    expect(severityColour('INSUFFICIENT_DATA')).not.toBe(severityColour('SAFE'))
  })
})
