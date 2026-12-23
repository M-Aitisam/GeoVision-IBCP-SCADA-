import { describe, expect, it } from 'vitest'
import { STEP_COLOURS } from '@/lib/severity'
import {
  LAND_LEVELS,
  landLevelColour,
  landLevelLabel,
  pct,
  squareHalfSize,
  warningVerdict,
  yieldOutcome,
} from './landDrought'

describe('land drought levels', () => {
  it('gives every level its own colour, warning distinct from severe', () => {
    const colours = LAND_LEVELS.map(landLevelColour)
    expect(new Set(colours).size).toBe(4)
    expect(landLevelColour('warning')).not.toBe(landLevelColour('severe'))
  })

  it('never shows an unknown level as green', () => {
    expect(landLevelColour('bogus')).toBe(STEP_COLOURS.unknown)
    expect(landLevelColour(null)).toBe(STEP_COLOURS.unknown)
    expect(landLevelLabel(undefined)).toBe('No data')
    expect(landLevelLabel('severe')).toBe('Severe')
  })
})

describe('outcome wording', () => {
  it('describes yield against normal', () => {
    expect(yieldOutcome(-0.31, 'none')).toBe('31% below normal')
    expect(yieldOutcome(0.2, null)).toBe('20% above normal')
    expect(yieldOutcome(0.001, 'none')).toBe('Normal yield')
    expect(yieldOutcome(-0.4, 'flood')).toBe('40% below normal (flood)')
    expect(yieldOutcome(null, null)).toBe('Not known yet')
  })

  it('formats shares', () => {
    expect(pct(0.443)).toBe('44%')
    expect(pct(null)).toBe('—')
  })
})

describe('warning verdict', () => {
  const base = { held_out: true, loss_cause: 'none' }
  it('scores held-out rows only', () => {
    expect(warningVerdict({ ...base, risk_level: 'severe', drought_impact: true })).toBe('hit')
    expect(warningVerdict({ ...base, risk_level: 'watch', drought_impact: true })).toBe('missed')
    expect(warningVerdict({ ...base, risk_level: 'warning', drought_impact: false })).toBe('false_alarm')
    expect(warningVerdict({ ...base, risk_level: 'normal', drought_impact: false })).toBe('correct_normal')
  })

  it('does not judge rows the model saw, unknown outcomes, or flood/pest losses', () => {
    expect(warningVerdict({ held_out: false, loss_cause: 'none', risk_level: 'severe', drought_impact: true })).toBeNull()
    expect(warningVerdict({ ...base, risk_level: 'severe', drought_impact: null })).toBeNull()
    expect(warningVerdict({ held_out: true, loss_cause: 'flood', risk_level: 'severe', drought_impact: true })).toBeNull()
  })
})

describe('square geometry', () => {
  it('is about 1 km across and wider in degrees of longitude away from the equator', () => {
    const { dLat, dLon } = squareHalfSize(30)
    expect(dLat * 2 * 111.32).toBeCloseTo(1, 5)
    expect(dLon).toBeGreaterThan(dLat)
  })
})
