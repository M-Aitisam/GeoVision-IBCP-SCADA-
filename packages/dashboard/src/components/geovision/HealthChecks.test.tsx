// packages/dashboard/src/components/geovision/HealthChecks.test.tsx
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import type { SystemHealth } from '@/services/api/operationsApi'
import { HealthCheckList } from './HealthChecks'

const check = (dataset: string, state: string, extra: Partial<NonNullable<SystemHealth['datasets']['checks']>[number]> = {}) => ({
  dataset, state, detail: `${dataset} detail`, cause: null, age_days: 1, staleness_threshold_days: 10,
  latest_observation: '2026-12-01', latest_available_at_source: '2026-12-01',
  last_run_at: '2026-12-03T07:25:00Z', last_status: 'success', ...extra,
})

const base: SystemHealth = {
  status: 'success',
  checked_at: '2026-12-04T09:00:00Z',
  database: { status: 'HEALTHY', detail: 'Connected; all 5 required tables present', latency_ms: 42.5, missing_tables: [] },
  datasets: {
    total: 2,
    healthy: 1,
    checks: [
      check('mod11a2', 'HEALTHY'),
      check('sentinel1', 'NO NEW DATA', { cause: 'not_ingested', detail: 'No ingestion run has covered this dataset since 2026-10-03', last_run_at: null, last_status: null }),
    ],
    error: null,
  },
}

describe('HealthCheckList', () => {
  it('lists the database and each dataset with its state, reason and last run', () => {
    render(<HealthCheckList health={base} />)
    const items = within(screen.getByRole('list', { name: 'Health checks' })).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(within(items[0]).getByText(/Connected; all 5 required tables present \(42.5 ms\)/)).toBeInTheDocument()
    expect(within(items[2]).getByText('NO NEW DATA')).toBeInTheDocument()
    expect(within(items[2]).getByText('Not ingested')).toBeInTheDocument()
    expect(within(items[2]).getByText(/since 2026-10-03/)).toBeInTheDocument()
    expect(within(items[2]).getByText('Last run never')).toBeInTheDocument()
    expect(screen.getByText(/1 of 2 datasets healthy/)).toBeInTheDocument()
  })

  it('shows a failed database and says the dataset checks did not run', () => {
    render(
      <HealthCheckList
        health={{
          ...base,
          database: { status: 'FAILED', detail: 'Database did not answer: ConnectionRefusedError', latency_ms: null, missing_tables: null },
          datasets: { total: null, healthy: null, checks: null, error: 'Dataset checks skipped: the database could not be reached' },
        }}
      />
    )
    expect(screen.getByText('FAILED')).toBeInTheDocument()
    expect(screen.getByText(/Database did not answer/)).toBeInTheDocument()
    expect(screen.getByText(/Dataset checks skipped/)).toBeInTheDocument()
    expect(screen.queryByText(/datasets healthy/)).not.toBeInTheDocument()
  })
})
