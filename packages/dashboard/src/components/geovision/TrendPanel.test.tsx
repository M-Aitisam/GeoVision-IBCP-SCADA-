// packages/dashboard/src/components/geovision/TrendPanel.test.tsx
//
// The coverage line under each 5-/10-year chart: real stored dates and
// missing years, said in words, and nothing at all when the window is fully
// stored.
import { describe, expect, it } from 'vitest'
import type { HistoryCoverageLayer } from '@/services/api/geovisionApi'
import { coverageNote } from './TrendPanel'

const layer = (over: Partial<HistoryCoverageLayer>): HistoryCoverageLayer => ({
  metric: 'ndvi', label: 'NDVI', dataset: 'mod13q1', aggregation: 'mean', status: 'complete',
  window: { start: '2016-12-07', end: '2026-12-06' },
  first_observation: '2016-12-18', last_observation: '2026-08-29',
  stored_earliest: '2016-01-01', stored_latest: '2026-08-29',
  observations: 30000, regions: 119,
  years_requested: [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026],
  years_available: [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026],
  missing_years: [], months_in_window: 121, months_covered: 117, completeness: 0.967,
  months_by_year: {}, start_gap_days: null, ...over,
})

describe('coverageNote', () => {
  it('says nothing when the window is fully stored', () => {
    expect(coverageNote(layer({}))).toBeNull()
    expect(coverageNote(undefined)).toBeNull()
  })

  it('names the stored span, the years and the missing ones for a partial window', () => {
    const note = coverageNote(layer({
      status: 'partial', first_observation: '2025-01-01',
      years_available: [2025, 2026], missing_years: [2021, 2022, 2023, 2024],
      years_requested: [2021, 2022, 2023, 2024, 2025, 2026], months_covered: 20, months_in_window: 61,
    }))
    expect(note).toBe(
      'Partial coverage: stored 2025-01-01 to 2026-08-29 (2 of 6 years, 20 of 61 months). Missing: 2021, 2022, 2023, 2024.'
    )
  })

  it('distinguishes an empty window from an empty record', () => {
    expect(coverageNote(layer({ status: 'no_data' }))).toMatch(/No NDVI stored in this window. Stored record: 2016-01-01/)
    expect(coverageNote(layer({ status: 'no_data', stored_earliest: null, stored_latest: null })))
      .toBe('No NDVI observations are stored.')
  })
})
