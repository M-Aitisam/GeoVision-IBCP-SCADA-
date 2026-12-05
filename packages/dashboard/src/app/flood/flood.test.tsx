// packages/dashboard/src/app/flood/flood.test.tsx
//
// Module 9.3 on the Flood page: the satellite panel lists real change
// detection or says none has run; the SCADA panel still says telemetry is not
// connected rather than showing sample readings.
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import type { FloodExtentResponse } from '@/services/api/geovisionApi'

const extentState: { data: FloodExtentResponse | undefined } = { data: undefined }

vi.mock('@/hooks/useGeovision', () => ({
  useFloodExtent: () => ({ isLoading: false, isError: false, data: extentState.data, refetch: vi.fn() }),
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

describe('Flood page — building damage removed', () => {
  it('no longer shows a building damage section', () => {
    extentState.data = { ...base, data_source: 'no_data', regions: [] }
    render(<FloodPage />)
    expect(screen.queryByText(/building damage/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Damage density')).not.toBeInTheDocument()
  })
})
