// packages/dashboard/src/lib/buildingDamage.test.tsx
//
// Module 9.5 in the shared report model and the building detail panel.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import BuildingDamagePanel from '@/app/geovision/components/BuildingDamagePanel'
import { buildReport, reportAvailability, type ReportConfig, type ReportSources } from '@/lib/reportData'
import { buildingDamageApi, type DamageSummary, type DistrictDamage } from '@/services/api/buildingDamageApi'

function district(over: Partial<DistrictDamage>): DistrictDamage {
  return {
    region_id: '1', province: 'Sindh', district: 'A', assessment_id: 'a', event_id: null, status: 'ok',
    post_window_end: '2026-09-20', buildings_in_area: 10, affected_tehsils: null, total_buildings: 10,
    assessed: 10, destroyed: 0, partial: 0, safe: 10, insufficient_data: 0, insufficient_reasons: {},
    damage_density_pct: 0, destroyed_share_pct: 0, partial_share_pct: 0, damage_index: 0,
    ...over,
  }
}

const summary = (districts: DistrictDamage[]): DamageSummary => ({
  status: 'success', data_source: 'timestampdb', totals: null, districts,
  population_status: 'Population estimate unavailable', tehsil_note: 'Tehsil aggregation is unavailable.',
})

const config: ReportConfig = {
  type: 'building_damage', province: null, regionId: null,
  range: { kind: 'preset', preset: '1y' },
  sections: { summary: true, map: true, scores: true, charts: true, alerts: true, recommendations: true },
}

describe('building damage report', () => {
  it('is unavailable, with the reason, when nothing has been assessed', () => {
    expect(reportAvailability('building_damage', config, { damage: summary([]) })).toEqual({
      available: false,
      reason: 'No building damage assessment is available for this event.',
    })
  })

  it('sums counts in scope and computes density from them, not from district percentages', () => {
    const sources: ReportSources = {
      damage: summary([
        district({ region_id: '1', province: 'Sindh', destroyed: 1, safe: 1, assessed: 2, damage_density_pct: 50 }),
        district({ region_id: '2', province: 'Sindh', destroyed: 1, safe: 99, assessed: 100, damage_density_pct: 1 }),
        district({ region_id: '3', province: 'Punjab', destroyed: 50, safe: 0, assessed: 50, damage_density_pct: 100 }),
      ]),
      alerts: [],
    }
    const report = buildReport({ ...config, province: 'Sindh' }, sources)
    const value = (label: string) => report.summary.find((s) => s.label === label)?.value
    expect(value('Districts assessed')).toBe('2')
    expect(value('Destroyed')).toBe('2')
    expect(value('Buildings assessed')).toBe('102')
    expect(value('Damage density')).toBe(`${((2 / 102) * 100).toFixed(1)}%`)
    expect(value('Affected population')).toBe('Population estimate unavailable')
    expect(report.table.rows).toHaveLength(2)
    expect(report.notes.join(' ')).toMatch(/never counted as safe/)
  })
})

describe('building detail panel', () => {
  it('explains an insufficient-data building instead of calling it safe', async () => {
    vi.spyOn(buildingDamageApi, 'building').mockResolvedValue({
      building: {
        building_id: 'b-1', assessment_id: 'a', region_id: '40308', tehsil: null, latitude: 28.59,
        longitude: 68.1, area_m2: 40, pixel_count: 1, pre_vv_db: -8, post_vv_db: -6,
        post_water_fraction: 0, change_pct: null, classification: 'INSUFFICIENT_DATA',
        reason: 'footprint_below_min_pixels', district: 'Nasirabad District', province: 'Balochistan',
        event_id: 'GV-FLOOD-1', pre_window: ['2026-07-19', '2026-08-17'], post_window: ['2026-08-31', '2026-09-23'],
        footprint_source: 'Microsoft Global ML Building Footprints (x)',
      },
    })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <BuildingDamagePanel assessmentId="a" buildingId="b-1" onBack={vi.fn()} onClose={vi.fn()} />
      </QueryClientProvider>
    )
    expect(await screen.findByText('Insufficient data')).toBeInTheDocument()
    expect(screen.getByText(/too small for a reliable 10 m Sentinel-1 reading/)).toBeInTheDocument()
    expect(screen.getByText(/It is not counted as safe/)).toBeInTheDocument()
    expect(screen.getByText('GV-FLOOD-1')).toBeInTheDocument()
    expect(screen.getByText('no tehsil boundaries in this project')).toBeInTheDocument()
  })
})
