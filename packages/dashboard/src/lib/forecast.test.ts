import { describe, expect, it } from 'vitest'

import type { ForecastSummary } from '@/services/api/forecastApi'
import { classIndex, districtName, forecastStyleKey, horizonText, outlook, pct, priorityOrder, probabilityRows } from './forecast'

const row = (over: Partial<ForecastSummary>): ForecastSummary => ({
  region_id: '1',
  district: 'Quetta District',
  province: 'Balochistan',
  data_as_of: '2026-08-19',
  prediction_date: '2026-09-02',
  horizon_days: 14,
  current_class: 2,
  current_class_name: 'Moderate',
  current_score: 57,
  predicted_class: 2,
  class_name: 'Moderate',
  probabilities: null,
  confidence: 0.7,
  model: 'catboost',
  model_version: 'v',
  generated_at: null,
  inference: 'stored',
  actual_class_name: null,
  ...over,
})

describe('forecast helpers', () => {
  it('maps classes onto the 0..4 scale', () => {
    expect(classIndex('Normal')).toBe(0)
    expect(classIndex('Extreme')).toBe(4)
    expect(classIndex('nonsense')).toBeNull()
    expect(classIndex(null)).toBeNull()
  })

  it('reads the outlook from today to the forecast (higher = drier)', () => {
    expect(outlook(row({ current_class_name: 'Watch', class_name: 'Moderate' }))).toBe('worsening')
    expect(outlook(row({ current_class_name: 'Moderate', class_name: 'Watch' }))).toBe('improving')
    expect(outlook(row({}))).toBe('stable')
    expect(outlook(row({ current_class_name: null }))).toBe('unknown')
  })

  it('puts the driest forecast first, and the least confident first within a class', () => {
    const order = priorityOrder([
      row({ region_id: 'a', class_name: 'Watch', confidence: 0.9 }),
      row({ region_id: 'b', class_name: 'Severe', confidence: 0.8 }),
      row({ region_id: 'c', class_name: 'Severe', confidence: 0.5 }),
    ]).map((r) => r.region_id)
    expect(order).toEqual(['c', 'b', 'a'])
  })

  it('lists probabilities in scale order and never drops a class', () => {
    const rows = probabilityRows({ Moderate: 0.6, Watch: 0.4 })
    expect(rows.map((r) => r.label)).toEqual(['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme'])
    expect(rows.find((r) => r.label === 'Severe')?.value).toBe(0)
  })

  it('changes the map style key when a class changes even if the district count does not', () => {
    const before = new Map([['1', row({})], ['2', row({ region_id: '2' })]])
    const after = new Map([['1', row({ class_name: 'Severe' })], ['2', row({ region_id: '2' })]])
    const nextDay = new Map([['1', row({ prediction_date: '2026-09-03' })], ['2', row({ region_id: '2' })]])
    expect(forecastStyleKey(before)).not.toBe(forecastStyleKey(after))
    expect(forecastStyleKey(before)).not.toBe(forecastStyleKey(nextDay))
    expect(forecastStyleKey(before)).toBe(forecastStyleKey(new Map(Array.from(before).reverse())))
  })

  it('formats names and percentages', () => {
    expect(districtName(row({}))).toBe('Quetta')
    expect(pct(0.634)).toBe('63%')
    expect(pct(null)).toBe('–')
  })
})

describe('horizonText', () => {
  it('renders the horizon the API reported', () => {
    expect(horizonText(7)).toBe('7 days')
    expect(horizonText(14)).toBe('14 days')
    expect(horizonText(1)).toBe('1 day')
  })

  it('returns null when no horizon was reported', () => {
    expect(horizonText(null)).toBeNull()
    expect(horizonText(undefined)).toBeNull()
  })
})
