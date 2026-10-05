// packages/dashboard/src/app/geovision/components/TehsilDetailsPanel.test.tsx
//
// Module 9.2 in the district panel: every input behind the Drought Score is
// shown, the score can be traced to its scaled components, and a district the
// job skipped says so instead of showing a number.
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { FloodProgressionPoint, FloodProgressionResponse } from '@/services/api/geovisionApi'
import type { DroughtScoreDetail } from '@/services/api/operationsApi'

const droughtState: { data: DroughtScoreDetail | null } = { data: null }

vi.mock('@/hooks/useOperations', () => ({
  useDroughtDetail: () => ({ isLoading: false, isError: false, data: droughtState.data, refetch: vi.fn() }),
  useDistrictObservations: () => ({ isLoading: false, isError: false, data: undefined, refetch: vi.fn() }),
}))

const floodState: { data: FloodProgressionResponse | undefined } = { data: undefined }
vi.mock('@/hooks/useGeovision', () => ({
  useFloodProgression: () => ({ isLoading: false, isError: false, data: floodState.data, refetch: vi.fn() }),
}))

import TehsilDetailsPanel from './TehsilDetailsPanel'

const SCORED: DroughtScoreDetail = {
  region_id: '40308',
  region_type: 'district',
  province: 'Punjab',
  district: 'Bahawalpur',
  drought_score: 40,
  severity: 'Severe',
  score_date: '2026-08-09',
  ndvi_value: 0.214,
  spi_value: -1.42,
  lst_anomaly_c: 2.6,
  // 40 is Moderate on its own; the final tier stays Severe because the
  // change has held for only one week (two-week hysteresis).
  previous_severity: 'Severe',
  raw_severity: 'Moderate',
  ndvi_scaled: 60.7,
  spi_scaled: 26.3,
  lst_scaled: 24.0,
  ndvi_observation_date: '2026-07-28',
  spi_reference_years: 10,
  lst_observation_date: '2026-08-05',
  calculation_version: 'd1',
}

function renderPanel() {
  render(
    <TehsilDetailsPanel
      identity={{ regionId: '40308', name: 'Bahawalpur', province: 'Punjab', district: 'Bahawalpur' }}
      flood={undefined}
      risk={undefined}
      onClose={vi.fn()}
    />
  )
}

describe('district panel — drought (Module 9.2)', () => {
  it('shows score, NDVI, SPI and LST anomaly with their provenance', () => {
    droughtState.data = SCORED
    renderPanel()
    expect(screen.getByText('40/100')).toBeInTheDocument()
    expect(screen.getByText('0.214')).toBeInTheDocument()
    expect(screen.getByText('-1.42')).toBeInTheDocument()
    expect(screen.getByText('10 reference years')).toBeInTheDocument()
    expect(screen.getByText('+2.6 °C')).toBeInTheDocument()
  })

  it('traces the score to its scaled, weighted components', () => {
    droughtState.data = SCORED
    renderPanel()
    expect(screen.getByText('NDVI 61 · SPI 26 · LST 24')).toBeInTheDocument()
    expect(screen.getByText('scaled 0–100, weighted 40 / 40 / 20')).toBeInTheDocument()
    // The fixture obeys the formula: 0.4×60.7 + 0.4×26.3 + 0.2×24.0 = 39.6 → 40.
    const { ndvi_scaled, spi_scaled, lst_scaled } = SCORED
    expect(Math.round(0.4 * ndvi_scaled! + 0.4 * spi_scaled! + 0.2 * lst_scaled!)).toBe(SCORED.drought_score)
  })

  it('says a district was skipped rather than inventing a score', () => {
    droughtState.data = null
    renderPanel()
    expect(screen.getByText(/no drought score has been computed/i)).toBeInTheDocument()
    expect(screen.queryByText(/\/100/)).not.toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Module 9.3 — flood extent section
// ---------------------------------------------------------------------------

function point(over: Partial<FloodProgressionPoint>): FloodProgressionPoint {
  return {
    observation_date: '2026-08-30',
    window_start: '2026-08-18',
    pre_window_start: '2026-07-19',
    pre_window_end: '2026-08-17',
    status: 'ok',
    inundation_area_km2: 0,
    permanent_water_area_km2: 60,
    water_area_km2: 60,
    low_lying_area_km2: 800,
    inundation_low_lying_km2: 0,
    severity: null,
    event_id: null,
    calculation_version: 'fx2',
    phase: 'no_inundation',
    ...over,
  }
}

function progression(points: FloodProgressionPoint[]): FloodProgressionResponse {
  return {
    status: 'success',
    region_id: '40308',
    count: points.length,
    pre_flood_reference: null,
    points,
    min_inundation_km2: 1,
    detail: points.length ? null : 'no flood extent stored for this district',
  }
}

describe('district panel — flood extent (Module 9.3)', () => {
  it('shows new inundation, permanent water and the low-lying share, then the progression', () => {
    droughtState.data = null
    floodState.data = progression([
      point({ observation_date: '2026-08-18', inundation_area_km2: 12, inundation_low_lying_km2: 9, phase: 'initial' }),
      point({ observation_date: '2026-08-30', inundation_area_km2: 95.5, inundation_low_lying_km2: 80, phase: 'peak' }),
    ])
    renderPanel()
    expect(screen.getByText('95.5 km²')).toBeInTheDocument()
    expect(screen.getByText('60 km²')).toBeInTheDocument()
    // 80 of 95.5 km² on low-lying ground = 84 %.
    expect(screen.getByText(/84% of new inundation lies on it/)).toBeInTheDocument()
    expect(screen.getByText(/context only/)).toBeInTheDocument()
    const steps = screen.getByRole('list', { name: 'Flood progression' })
    expect(steps).toHaveTextContent('Initial inundation')
    expect(steps).toHaveTextContent('Peak')
  })

  it('refuses to show an extent without a pre-flood reference', () => {
    droughtState.data = null
    floodState.data = progression([point({ status: 'no_pre_reference', inundation_area_km2: null, phase: 'unavailable' })])
    renderPanel()
    expect(screen.getByText(/not assessable — no Sentinel-1 pass in the pre-flood reference window/)).toBeInTheDocument()
    expect(screen.queryByText(/km²/)).not.toBeInTheDocument()
  })

  it('says when no change detection has run', () => {
    droughtState.data = null
    floodState.data = progression([])
    renderPanel()
    expect(screen.getByText(/no sentinel-1 change detection has been run/i)).toBeInTheDocument()
  })
})
