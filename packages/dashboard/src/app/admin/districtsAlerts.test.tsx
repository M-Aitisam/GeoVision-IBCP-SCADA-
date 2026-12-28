// packages/dashboard/src/app/admin/districtsAlerts.test.tsx
//
// The Districts and Alerts tables: paging, one detail panel beside them,
// dashes for missing values, and only legal moves offered on an alert.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/components/ui/Toast'
import { forecastApi, type ForecastSummary } from '@/services/api/forecastApi'
import { fieldApi } from '@/services/api/geovisionApi'
import { adminApi, alertOpsApi, type AlertRecord } from '@/services/api/operationsApi'
import AlertsPage from './alerts/page'
import DistrictsPage from './districts/page'

const auth = { user: { role: 'operator', username: 'op1', id: 'u1', districts: [] as { region_id: string; district: string; province: string }[] }, isAuthenticated: true, loading: false }
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/districts/',
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/shell/AppShell', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('@/hooks/usePagePermissions', () => ({ useMyPages: () => ({ keys: null, loading: false }) }))

const wrap = (ui: ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )

const district = (n: number, over: Partial<ForecastSummary> = {}) =>
  ({
    region_id: String(n), district: `District ${n}`, province: 'Punjab', data_as_of: '2026-09-30', prediction_date: '2026-10-07',
    horizon_days: 7, current_class_name: 'Moderate', current_score: 40 + n, class_name: 'Watch', confidence: 0.8, ...over,
  }) as ForecastSummary

const alert = (n: number, over: Partial<AlertRecord> = {}) =>
  ({
    alert_id: `AL-${n}`, hazard: 'drought', region_id: String(n), region_name: `District ${n}`, province: 'Punjab', severity: 'WARNING',
    status: 'active', score: 70, confidence: 0.7, reason: 'Dry', created_at: '2026-12-06T10:00:00Z', expires_at: '2099-01-01T00:00:00Z', ...over,
  }) as AlertRecord

const bodyRows = () => within(screen.getAllByRole('table')[0]).getAllByRole('row').slice(1)

beforeEach(() => {
  auth.user = { role: 'admin', username: 'boss', id: 'u1', districts: [] }
  vi.spyOn(forecastApi, 'all').mockResolvedValue({
    predictions: [...Array.from({ length: 6 }, (_, i) => district(i + 1)), district(7, { current_score: null, current_class_name: null, confidence: null })],
  } as never)
  vi.spyOn(alertOpsApi, 'list').mockResolvedValue({
    active_by_severity: {}, alerts: [...Array.from({ length: 6 }, (_, i) => alert(i + 1)), alert(7, { status: 'expired', severity: 'WATCH' })],
  } as never)
  vi.spyOn(alertOpsApi, 'history').mockResolvedValue({
    history: [{ occurred_at: '2026-12-06T10:00:00Z', from_status: null, to_status: 'active', actor: 'system', note: null }],
  } as never)
  vi.spyOn(fieldApi, 'list').mockResolvedValue({ reports: [] } as never)
  vi.spyOn(adminApi, 'auditLogs').mockResolvedValue({ entries: [], total: 0 } as never)
})

describe('districts', () => {
  it('pages five at a time in the same table', async () => {
    wrap(<DistrictsPage />)
    expect(await screen.findByText('1–5 of 7')).toBeInTheDocument()
    expect(bodyRows()).toHaveLength(5)
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('6–7 of 7')).toBeInTheDocument()
    expect(screen.getAllByRole('table')).toHaveLength(1)
    // The district with nothing on record is last, and shows dashes.
    expect(within(bodyRows()[1]).getAllByText('—')).toHaveLength(3)
    expect(screen.queryByText(/not assessed|insufficient/i)).not.toBeInTheDocument()
  })

  it('shows the first district at once, then the one clicked, with its alerts', async () => {
    wrap(<DistrictsPage />)
    expect(await screen.findByRole('heading', { name: 'District 1' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('cell', { name: 'District 3' }))
    expect(screen.getByRole('heading', { name: 'District 3' })).toBeInTheDocument()
    await waitFor(() => expect(fieldApi.list).toHaveBeenCalledWith({ region_id: '3', limit: 5 }))
    expect(await screen.findByRole('link', { name: /Drought.*Warning/ })).toHaveAttribute('href', '/admin/alerts?alert=AL-3')
  })

  it('keeps an operator to their own district', async () => {
    auth.user = { role: 'operator', username: 'op1', id: 'u2', districts: [{ region_id: '2', district: 'District 2', province: 'Punjab' }] }
    wrap(<DistrictsPage />)
    await screen.findByRole('heading', { name: 'District 2' })
    expect(bodyRows()).toHaveLength(1)
    expect(adminApi.auditLogs).not.toHaveBeenCalled()
  })
})

describe('alerts', () => {
  it('acknowledges the ticked alerts together, and offers no box for a closed one', async () => {
    const move = vi.spyOn(alertOpsApi, 'transition').mockResolvedValue({} as never)
    wrap(<AlertsPage />)
    await screen.findByRole('checkbox', { name: 'Select alert AL-1' })
    expect(screen.queryByRole('checkbox', { name: 'Select alert AL-7' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select every row on this page' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select alert AL-2' }))
    await userEvent.click(within(screen.getByRole('region', { name: 'Bulk actions' })).getByRole('button', { name: 'Acknowledge 5' }))
    await waitFor(() => expect(move).toHaveBeenCalledTimes(5))
    expect(move.mock.calls.map((c) => c[0])).toEqual(['AL-1', 'AL-3', 'AL-4', 'AL-5', 'AL-6'])
    expect(await screen.findByText('5 alerts acknowledged')).toBeInTheDocument()
  })

  it('pages, filters, and acknowledges through the API', async () => {
    auth.user = { role: 'super_admin', username: 'root', id: 'u0', districts: [] }
    const move = vi.spyOn(alertOpsApi, 'transition').mockResolvedValue({} as never)
    wrap(<AlertsPage />)
    expect(await screen.findByText('1–7 of 7')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resolve' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Escalate' }))
    await waitFor(() => expect(move).toHaveBeenCalledWith('AL-1', 'INVESTIGATING', undefined))
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'expired')
    expect(bodyRows()).toHaveLength(1)
  })

  it('leaves resolving to a super admin', async () => {
    auth.user = { role: 'operator', username: 'op1', id: 'u2', districts: [] }
    wrap(<AlertsPage />)
    expect(await screen.findByRole('button', { name: 'Escalate' })).toBeEnabled()
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument()
  })

  it('offers no move on an expired alert', async () => {
    wrap(<AlertsPage />)
    await screen.findByText('1–7 of 7')
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'expired')
    for (const name of ['Acknowledge', 'Escalate']) expect(screen.getByRole('button', { name })).toBeDisabled()
  })
})
