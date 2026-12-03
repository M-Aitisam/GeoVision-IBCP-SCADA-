// packages/dashboard/src/app/flood/flood.test.tsx
//
// Module 9.3 on the Flood page: the satellite panel lists real change
// detection or says none has run; the SCADA panel still says telemetry is not
// connected rather than showing sample readings.
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import type { DamageSummary } from '@/services/api/buildingDamageApi'
import type { FloodExtentResponse } from '@/services/api/geovisionApi'

const extentState: { data: FloodExtentResponse | undefined } = { data: undefined }
const damageState: { data: DamageSummary | undefined } = { data: undefined }

vi.mock('@/hooks/useGeovision', () => ({
  useFloodExtent: () => ({ isLoading: false, isError: false, data: extentState.data, refetch: vi.fn() }),
  useBuildingDamageSummary: () => ({ isLoading: false, isError: false, data: damageState.data, refetch: vi.fn() }),
}))
// The page's chrome (auth gate, shell) is not what is under test here.
vi.mock('@/components/shared/ProtectedRoute', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/shell/AppShell', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))

import FloodPage from './page'

const base: FloodExtentResponse = { status: 'success', data_source: 'timestampdb', mode: 'current', count: 0 }

describe('Flood page — satellite flood detection', () => {
  it('says no extent has been computed instead of drawing sample data', () => {
    extentState.data = { ...base, data_source: 'no_data', regions: [] }
    render(<FloodPage />)
    expect(screen.getByText('No flood extent has been computed')).toBeInTheDocument()
    expect(screen.getByText('SCADA telemetry is not yet connected')).toBeInTheDocument()
  })

  it('lists districts by new inundation, and an unassessable one without numbers', () => {
    extentState.data = {
      ...base,
      count: 2,
      regions: [
        {
          region_id: '1', district: 'Small', province: 'Sindh', observation_date: '2026-08-30',
          severity: 'MINOR', water_area_km2: 70, new_water_area_km2: null, polygon_count: 3,
          status: 'ok', inundation_area_km2: 10, permanent_water_area_km2: 60, inundation_low_lying_km2: 5,
        },
        {
          region_id: '2', district: 'Large', province: 'Punjab', observation_date: '2026-08-30',
          severity: 'MAJOR', water_area_km2: 400, new_water_area_km2: 320, polygon_count: 40,
          status: 'ok', inundation_area_km2: 300, permanent_water_area_km2: 100, inundation_low_lying_km2: 240,
          inundation_seasonal_km2: 75,
        },
        {
          region_id: '3', district: 'Uncovered', province: 'Balochistan', observation_date: '2026-08-30',
          severity: null, water_area_km2: null, new_water_area_km2: null, polygon_count: 0,
          status: 'no_pre_reference', inundation_area_km2: null, permanent_water_area_km2: null,
        },
      ],
    }
    render(<FloodPage />)
    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('Large')).toBeInTheDocument()
    expect(within(rows[0]).getByText('300')).toBeInTheDocument()
    expect(within(rows[0]).getByText('80%')).toBeInTheDocument()
    // fx4: the share of new water that recurs each season is shown beside it.
    expect(within(rows[0]).getByText('25%')).toBeInTheDocument()
    expect(within(rows[1]).getByText('Small')).toBeInTheDocument()
    expect(within(rows[2]).getByText(/Not assessable: No pre-flood pass/)).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Module 9.5 — building damage summary on the Flood page
// ---------------------------------------------------------------------------

describe('Flood page — building damage summary', () => {
  it('says no assessment exists instead of showing zeros', () => {
    extentState.data = { ...base, data_source: 'no_data', regions: [] }
    damageState.data = { status: 'success', data_source: 'no_data', totals: null, districts: [] }
    render(<FloodPage />)
    expect(screen.getByText('No building damage assessment is available for this event.')).toBeInTheDocument()
    expect(screen.queryByText('Damage density')).not.toBeInTheDocument()
  })

  it('shows summed counts, density, the population status and the district breakdown', () => {
    extentState.data = { ...base, data_source: 'no_data', regions: [] }
    const counts = {
      insufficient_reasons: {}, destroyed_share_pct: 10, partial_share_pct: 20, damage_index: 20,
    }
    damageState.data = {
      status: 'success',
      data_source: 'timestampdb',
      totals: {
        ...counts, total_buildings: 50, assessed: 20, destroyed: 2, partial: 4, safe: 14,
        insufficient_data: 30, damage_density_pct: 30, districts_assessed: 1, districts_affected: 1,
        buildings_in_flood_areas: 50,
      },
      affected_population: null,
      population_status: 'Population estimate unavailable',
      districts: [{
        ...counts, region_id: '40308', province: 'Balochistan', district: 'Nasirabad District',
        assessment_id: 'a1', event_id: null, status: 'ok', post_window_end: '2026-09-20',
        buildings_in_area: 50, affected_tehsils: null, total_buildings: 50, assessed: 20,
        destroyed: 2, partial: 4, safe: 14, insufficient_data: 30, damage_density_pct: 30,
      }],
      tehsil_note: 'Tehsil aggregation is unavailable.',
    }
    render(<FloodPage />)
    expect(screen.getByText('Population estimate unavailable')).toBeInTheDocument()
    expect(screen.getByText('not counted as safe')).toBeInTheDocument()
    expect(screen.getAllByText('30.0%').length).toBeGreaterThan(0)
    expect(screen.getByText('Nasirabad District')).toBeInTheDocument()
    expect(screen.getByText(/Tehsil aggregation is unavailable/)).toBeInTheDocument()
  })
})
