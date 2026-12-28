// packages/dashboard/src/app/admin/operatorDashboard.test.tsx
//
// /admin as an operator sees it: their review work, and no account figures.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { adminOverviewApi } from '@/services/api/adminOverviewApi'
import { fieldApi } from '@/services/api/geovisionApi'
import { alertOpsApi } from '@/services/api/operationsApi'
import { ToastProvider } from '@/components/ui/Toast'
import AdminDashboardPage from './page'

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { role: 'operator', username: 'op1', id: 'u1', districts: [] }, isAuthenticated: true, loading: false }),
}))
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/', useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }))
vi.mock('@/components/shell/AppShell', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('@/hooks/usePagePermissions', () => ({ useMyPages: () => ({ keys: null, loading: false }) }))

const report = (id: string, severity: string | null, reported_at: string) =>
  ({ report_id: id, title: id, observation: 'x', severity, reported_at, reported_by: 'fo1', category: 'crop_damage', verification_status: 'pending_operator', region_id: '1' })

describe('operator dashboard', () => {
  it('shows the queue most severe first, then longest waiting, ten at most', async () => {
    vi.spyOn(adminOverviewApi, 'overview').mockResolvedValue({
      checked_at: '', districts: 1, users: null,
      reports: { total: 14, by_status: { pending_operator: 12, confirmed: 2 }, by_category: { crop_damage: 13, flood_observation: 1 }, confirmed_today: 1 },
      alerts: { active: 3, by_severity: {}, past: 5, raised_by_day: [{ date: '2026-12-25', count: 3 }], top: [] },
      freshness: { latest_observation: null, last_ingestion: null, latest_forecast_for: null },
      activity: [],
    })
    vi.useFakeTimers({ now: new Date('2026-12-27T08:00:00Z'), toFake: ['Date'] })
    vi.spyOn(fieldApi, 'performance').mockResolvedValue([])
    vi.spyOn(alertOpsApi, 'list').mockResolvedValue({ alerts: [{ alert_id: 'a', first_detected: '2026-12-25' }] } as never)
    vi.spyOn(fieldApi, 'list').mockResolvedValue({ reports: [
      report('low-old', 'low', '2026-12-01T00:00:00Z'), report('high-new', 'high', '2026-12-20T00:00:00Z'), report('high-old', 'high', '2026-12-10T00:00:00Z'),
      ...Array.from({ length: 9 }, (_, i) => report(`none-${i}`, null, '2026-12-02T00:00:00Z')),
    ] } as never)
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><AdminDashboardPage /></ToastProvider></QueryClientProvider>
    )
    const rows = within(await screen.findByRole('table', { name: 'Reports waiting for review' })).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(10)
    expect(rows.slice(0, 4).map((r) => within(r).getByRole('link').textContent)).toEqual(['high-old', 'high-new', 'low-old', 'none-0'])
    expect(screen.getByText('The 10 most urgent of 12')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Confirmed today 1 2 in total None in 14 days/ })).toBeInTheDocument()
    // One report came the week before last, on the 20th, and none since.
    expect(screen.getByRole('link', { name: /^Pending 12 0 more under review Down 100% vs last week/ })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /by category\. Crop damage: 12/ })).toBeInTheDocument()
    expect(await screen.findByRole('img', { name: 'Alerts raised per day. 90 values, highest 1 on 25 Dec' })).toBeInTheDocument()
    vi.useRealTimers()
    expect(screen.queryByText('Users by role')).not.toBeInTheDocument()
    expect(screen.queryByText('Data freshness')).not.toBeInTheDocument()
  })
})
