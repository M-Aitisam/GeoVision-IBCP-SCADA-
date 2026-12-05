// packages/dashboard/src/components/officer/insights.test.tsx
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { floodCheckResult } from '@/lib/officer'
import type { ForecastDetail, ForecastSummary } from '@/services/api/forecastApi'
import type { HazardDetail } from '@/services/api/officerApi'
import { CombinedRiskPanel, ForecastPanel, trackRecord } from './insights'

const hazard = (h: string, score: number | null, level: string | null, extra: Partial<HazardDetail> = {}): HazardDetail => ({
  hazard: h, score, level, confidence: null, primary_driver: null, reason: null, status: null, contributors: [], ...extra,
})

describe('CombinedRiskPanel', () => {
  // Shaped like the stored 2026-12-03 cycle for Kalat District.
  const hazards = [
    hazard('multi_hazard', 15, 'LOW', {
      contributors: [
        { component: 'crop_stress', contribution: 8.3, weight: 0.3 },
        { component: 'heat_stress', contribution: 1.5, weight: 0.2 },
        { component: 'drought', contribution: 0.5, weight: 0.35 },
      ],
    }),
    hazard('drought', 1, 'NORMAL'),
    hazard('crop_stress', 42, 'MODERATE'),
    hazard('heat_stress', 10, 'NORMAL'),
  ]

  it('shows the combined score, each contribution and how many hazards were assessed', () => {
    render(<CombinedRiskPanel hazards={hazards} referenceDate="2026-12-03" />)
    expect(screen.getByText('15')).toBeInTheDocument()
    expect(screen.getByText('3 of 4 hazards assessed')).toBeInTheDocument()
    expect(screen.getByText(/Contributes \+8\.3 to the combined score \(weight 0\.30\)/)).toBeInTheDocument()
  })

  it('marks an unscored hazard as not assessed, never as zero', () => {
    render(<CombinedRiskPanel hazards={hazards} referenceDate="2026-12-03" />)
    const flood = screen.getByText('Flood').closest('li')!
    expect(within(flood).getByText('Not assessed')).toBeInTheDocument()
    expect(within(flood).getByText('—')).toBeInTheDocument()
    expect(within(flood).queryByText('0')).not.toBeInTheDocument()
  })

  it('says when no cycle has scored the district', () => {
    render(<CombinedRiskPanel hazards={[]} referenceDate={null} />)
    expect(screen.getByText(/No analytics cycle has scored this district yet/)).toBeInTheDocument()
  })
})

describe('ForecastPanel', () => {
  const forecast = {
    region_id: '40297', district: 'Kalat District', province: 'Balochistan',
    data_as_of: '2026-09-30', prediction_date: '2026-10-07', horizon_days: 7,
    current_class: 1, current_class_name: 'Watch', current_score: 0.31, predicted_class: 2,
    class_name: 'Moderate', probabilities: { Normal: 0.05, Watch: 0.1, Moderate: 0.84, Severe: 0.01 },
    confidence: 0.835, model: 'catboost', model_version: 'drought-catboost-v2-9c6edeab',
    generated_at: '2026-12-03T07:26:21Z', inference: 'stored', actual_class_name: null,
    inference_ms: null, missing_inputs: [], disclaimer: '',
  } as unknown as ForecastDetail

  it('shows the model, when it ran, and that its inputs are old', () => {
    render(<ForecastPanel forecast={forecast} note={null} history={[]} />)
    expect(screen.getAllByText('Moderate').length).toBe(2) // the badge and its probability row
    expect(screen.getByText('drought-catboost-v2-9c6edeab')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Class probabilities' })).getByText('84%')).toBeInTheDocument()
    expect(screen.getByText(/outdated/)).toBeInTheDocument()
    expect(screen.getByText(/No earlier forecast for this district has been checked/)).toBeInTheDocument()
  })

  it('explains a missing forecast', () => {
    render(<ForecastPanel forecast={null} note="no stored forecast for region" history={[]} />)
    expect(screen.getByText(/No stored forecast for this district: no stored forecast for region/)).toBeInTheDocument()
  })

  it('counts only forecasts whose outcome has been observed', () => {
    const h = (c: string, a: string | null) => ({ class_name: c, actual_class_name: a }) as ForecastSummary
    expect(trackRecord([h('Watch', 'Watch'), h('Watch', 'Normal'), h('Moderate', null)])).toEqual({ checked: 2, matched: 1 })
  })
})

describe('floodCheckResult', () => {
  it('reads a completed check with no water as a real result', () => {
    expect(floodCheckResult({ status: 'ok', severity: null, inundation_area_km2: 0 })).toEqual({ label: 'No new water detected', tone: 'ok' })
  })
  it('uses the stored severity when there is one', () => {
    expect(floodCheckResult({ status: 'ok', severity: 'HIGH', inundation_area_km2: 12 }).label).toBe('High')
  })
  it('does not call a failed or unknown check an all-clear', () => {
    expect(floodCheckResult({ status: 'insufficient_scenes', severity: null, inundation_area_km2: null }).label).toBe('insufficient scenes')
    expect(floodCheckResult({ status: null, severity: null, inundation_area_km2: null }).label).toBe('Not assessed')
  })
})
