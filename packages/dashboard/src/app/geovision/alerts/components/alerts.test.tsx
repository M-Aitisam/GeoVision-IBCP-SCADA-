// packages/dashboard/src/app/geovision/alerts/components/alerts.test.tsx
//
// The acknowledgement contract: never "Acknowledged" before the server says so,
// failures are shown with a retry, and viewers get no button at all.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/components/ui/Toast'
import { alertOpsApi, type AlertRecord } from '@/services/api/operationsApi'
import AlertCard from './AlertCard'
import AlertSubscription from './AlertSubscription'

const alert: AlertRecord = {
  alert_id: 'al-1',
  hazard: 'drought',
  region_id: '40308',
  region_name: 'Nasirabad',
  province: 'Balochistan',
  district: 'Nasirabad District',
  severity: 'WARNING',
  previous_severity: 'ADVISORY',
  status: 'active',
  score: 67,
  confidence: 0.8,
  reason: 'Drought hazard SEVERE for 2 cycles',
  rule_id: 'drought.persist',
  evidence: null,
  occurrence_count: 2,
  escalation_count: 1,
  first_detected: '2026-09-10',
  reference_date: '2026-09-21',
  acknowledged_at: null,
  acknowledged_by: null,
  is_official_warning: false,
  created_at: null,
  updated_at: null,
  expires_at: null,
  classification: 'satellite-derived analytical indicator',
}

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )
}

afterEach(() => vi.restoreAllMocks())

describe('AlertCard acknowledgement', () => {
  it('shows Acknowledged only after the server confirms', async () => {
    let resolve!: (v: Awaited<ReturnType<typeof alertOpsApi.acknowledge>>) => void
    vi.spyOn(alertOpsApi, 'acknowledge').mockImplementation(
      () => new Promise((r) => { resolve = r })
    )
    wrap(<AlertCard alert={alert} canOperate onOpen={() => {}} />)

    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
    // In flight: pending wording, and not yet acknowledged.
    expect(await screen.findByText('Acknowledging…')).toBeInTheDocument()
    expect(screen.queryByText(/^Acknowledged/)).not.toBeInTheDocument()

    resolve({ status: 'success', alert: { ...alert, acknowledged_at: '2026-09-22T10:00:00Z', acknowledged_by: 'op1' } })
    expect(await screen.findByText('Acknowledged by op1')).toBeInTheDocument()
  })

  it('keeps the alert unacknowledged and offers a retry when the server fails', async () => {
    vi.spyOn(alertOpsApi, 'acknowledge').mockRejectedValue(new Error('network down'))
    wrap(<AlertCard alert={alert} canOperate onOpen={() => {}} />)

    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
    expect(await screen.findByRole('button', { name: 'Retry acknowledge' })).toBeInTheDocument()
    expect(screen.getByText(/Not acknowledged: network down/)).toBeInTheDocument()
    expect(screen.queryByText(/^Acknowledged/)).not.toBeInTheDocument()
  })

  it('gives viewers no acknowledge control', () => {
    wrap(<AlertCard alert={alert} canOperate={false} onOpen={() => {}} />)
    expect(screen.queryByRole('button', { name: /acknowledge/i })).not.toBeInTheDocument()
    expect(screen.getByText('Not acknowledged')).toBeInTheDocument()
  })

  it('titles the card from the backend fields', () => {
    wrap(<AlertCard alert={alert} canOperate={false} onOpen={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Drought: Nasirabad' })).toBeInTheDocument()
    expect(screen.getByText('Warning')).toBeInTheDocument()
  })
})

describe('AlertSubscription', () => {
  it('states that notifications are unavailable and cannot be saved', async () => {
    wrap(<AlertSubscription />)
    expect(screen.getByText('Notifications are not available yet.')).toBeInTheDocument()
    // Every control is disabled: nothing can pretend to be saved.
    await waitFor(() => {
      for (const box of screen.getAllByRole('checkbox')) expect(box).toBeDisabled()
    })
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument()
  })
})
