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
import {
  alertOpsApi,
  notificationsApi,
  type AlertRecord,
  type NotificationSubscription,
  type SubscriptionResponse,
} from '@/services/api/operationsApi'
import AlertCard, { isExpired } from './AlertCard'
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

// §9.7 — the subscription panel now reads and writes real preferences. Its
// contract is that it never overstates what the server can deliver: a channel
// with no credentials says so, and saving reports the limitation back.
const CHANNELS_READY = {
  email: { provider: 'SendGrid', configured: true, missing_configuration: [] },
  push: {
    provider: 'Firebase Cloud Messaging (HTTP v1)',
    configured: true,
    missing_configuration: [],
  },
}

const SUBSCRIPTION: NotificationSubscription = {
  email_enabled: true,
  push_enabled: false,
  min_severity: 'WARNING',
  hazards: null,
  provinces: null,
  exists: true,
  updated_at: '2026-09-22T10:00:00Z',
}

function subscriptionResponse(overrides: Partial<SubscriptionResponse> = {}): SubscriptionResponse {
  return {
    status: 'success',
    subscription: SUBSCRIPTION,
    email: 'operator@example.org',
    severities: ['CRITICAL', 'WARNING', 'ADVISORY', 'WATCH'],
    hazards: ['drought', 'flood', 'heat_stress', 'crop_stress', 'multi_hazard', 'drought_forecast'],
    channels: CHANNELS_READY,
    ...overrides,
  }
}

describe('AlertSubscription', () => {
  it('loads the saved preferences of the calling user', async () => {
    vi.spyOn(notificationsApi, 'getSubscription').mockResolvedValue(subscriptionResponse())
    wrap(<AlertSubscription />)

    const email = await screen.findByRole('checkbox', { name: /email/i })
    expect(email).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /push/i })).not.toBeChecked()
    expect(await screen.findByDisplayValue('Warning')).toBeInTheDocument()
  })

  it('says which credentials are missing instead of looking functional', async () => {
    vi.spyOn(notificationsApi, 'getSubscription').mockResolvedValue(
      subscriptionResponse({
        channels: {
          ...CHANNELS_READY,
          email: {
            provider: 'SendGrid',
            configured: false,
            missing_configuration: ['SENDGRID_API_KEY'],
          },
        },
      })
    )
    wrap(<AlertSubscription />)

    expect(await screen.findByText('SENDGRID_API_KEY')).toBeInTheDocument()
    expect(screen.getAllByText('Not configured').length).toBeGreaterThan(0)
  })

  it('reports server limitations after saving rather than a bare success', async () => {
    vi.spyOn(notificationsApi, 'getSubscription').mockResolvedValue(subscriptionResponse())
    const save = vi.spyOn(notificationsApi, 'saveSubscription').mockResolvedValue({
      status: 'success',
      subscription: SUBSCRIPTION,
      warnings: ['Email delivery is not configured on the server, so email alerts will be recorded as skipped rather than sent.'],
    })

    wrap(<AlertSubscription />)
    await userEvent.click(await screen.findByRole('button', { name: /save preferences/i }))

    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(await screen.findByText('Saved, with limitations:')).toBeInTheDocument()
  })

  it('warns when no alert type is selected, rather than silently meaning all', async () => {
    vi.spyOn(notificationsApi, 'getSubscription').mockResolvedValue(
      subscriptionResponse({ subscription: { ...SUBSCRIPTION, hazards: [] } })
    )
    wrap(<AlertSubscription />)

    expect(
      await screen.findByText('No alert type selected, so nothing will be delivered.')
    ).toBeInTheDocument()
  })

  it('does not claim a save succeeded when the request fails', async () => {
    vi.spyOn(notificationsApi, 'getSubscription').mockResolvedValue(subscriptionResponse())
    vi.spyOn(notificationsApi, 'saveSubscription').mockRejectedValue(new Error('boom'))

    wrap(<AlertSubscription />)
    await userEvent.click(await screen.findByRole('button', { name: /save preferences/i }))

    expect(await screen.findByText('Could not save your preferences.')).toBeInTheDocument()
    expect(screen.queryByText('Saved, with limitations:')).not.toBeInTheDocument()
  })
})

describe('expired alerts', () => {
  const now = new Date('2026-12-07T00:00:00Z')

  it('treats a past validity window as expired, whatever the stored status says', () => {
    expect(isExpired({ ...alert, status: 'expired', expires_at: '2026-10-07T00:00:00Z' }, now)).toBe(true)
    expect(isExpired({ ...alert, status: 'active', expires_at: '2026-10-07T00:00:00Z' }, now)).toBe(true)
    expect(isExpired({ ...alert, status: 'active', expires_at: '2026-12-14T00:00:00Z' }, now)).toBe(false)
    expect(isExpired({ ...alert, status: 'active', expires_at: null }, now)).toBe(false)
  })

  it('labels an expired alert on its card', () => {
    wrap(<AlertCard alert={{ ...alert, status: 'expired', expires_at: '2026-10-07T00:00:00Z' }} canOperate={false} onOpen={() => {}} />)
    expect(screen.getAllByText(/Expired/).length).toBeGreaterThanOrEqual(2)
  })
})
