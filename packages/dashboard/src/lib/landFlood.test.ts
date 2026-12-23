import { describe, expect, it } from 'vitest'

import { DISTRICT_FLOODED_SHARE, floodOutcome, floodVerdict, rainText } from './landFlood'

const row = (over: Partial<Parameters<typeof floodVerdict>[0]>) => ({
  held_out: true,
  risk_level: 'warning',
  observed_flood_share: 0.05,
  observed_squares: 2000,
  ...over,
})

describe('floodVerdict', () => {
  it('judges held-out rows the radar has seen', () => {
    expect(floodVerdict(row({}))).toBe('hit')
    expect(floodVerdict(row({ risk_level: 'severe', observed_flood_share: 0 }))).toBe('false_alarm')
    expect(floodVerdict(row({ risk_level: 'watch' }))).toBe('missed')
    expect(floodVerdict(row({ risk_level: 'normal', observed_flood_share: 0.001 }))).toBe('correct_normal')
  })

  it('uses the 1% district rule', () => {
    expect(floodVerdict(row({ observed_flood_share: DISTRICT_FLOODED_SHARE }))).toBe('hit')
    expect(floodVerdict(row({ observed_flood_share: DISTRICT_FLOODED_SHARE / 2 }))).toBe('false_alarm')
  })

  it('does not judge training rows or windows without radar', () => {
    expect(floodVerdict(row({ held_out: false }))).toBeNull()
    expect(floodVerdict(row({ observed_flood_share: null }))).toBeNull()
    expect(floodVerdict(row({ observed_squares: 0 }))).toBeNull()
  })
})

describe('text helpers', () => {
  it('describes the radar outcome', () => {
    expect(floodOutcome(null, null)).toBe('No radar pass yet')
    expect(floodOutcome(0, 100)).toBe('No flooding seen')
    expect(floodOutcome(0.004, 100)).toBe('0.4% of squares under water')
    expect(floodOutcome(0.31, 100)).toBe('31% of squares under water')
  })

  it('formats rain', () => {
    expect(rainText(null)).toBe('—')
    expect(rainText(97.6)).toBe('98 mm')
  })
})
