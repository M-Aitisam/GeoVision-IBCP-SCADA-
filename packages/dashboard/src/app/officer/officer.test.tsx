// packages/dashboard/src/app/officer/officer.test.tsx
//
// The field officer dashboard against a mocked API: real hooks and pages, so
// what is checked is what an officer would see. Security is the backend's
// (tests/test_officer.py); these check the dashboard never overstates data.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  me: vi.fn(),
  options: vi.fn(),
  overview: vi.fn(),
  alerts: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
  reports: vi.fn(),
  report: vi.fn(),
  submit: vi.fn(),
  analyzePhoto: vi.fn(),
  district: vi.fn(),
  timeseries: vi.fn(),
  hazardHistory: vi.fn(),
  map: vi.fn(),
  photoUrl: vi.fn(),
}))
vi.mock('@/services/api/officerApi', async (orig) => {
  const actual = await orig<typeof import('@/services/api/officerApi')>()
  return { ...actual, default: api, officerApi: api }
})
const nav = vi.hoisted(() => ({ search: new URLSearchParams(), replace: vi.fn(), push: vi.fn() }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/officer',
  useSearchParams: () => nav.search,
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
}))
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { username: 'fo1', full_name: 'Field One', role: 'field_officer' }, logout: vi.fn(), isAuthenticated: true, loading: false }),
}))
vi.mock('@/components/shared/ProtectedRoute', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('@/components/shared/ThemeToggle', () => ({ default: () => null }))
// The land-level section has its own tests (lib/landConditions) and its own
// API; here it is a stub so the overview's tiles are tested alone.
vi.mock('@/components/land/LandConditionsHero', () => ({
  default: ({ regionId }: { regionId?: string | null }) => <div data-testid="land-conditions">{regionId}</div>,
}))

import OverviewPage from './page'
import AlertsPage from './alerts/page'
import IncidentsPage from './incidents/page'
import { ToastProvider } from '@/components/ui/Toast'

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>
  )
}

const DISTRICT = { region_id: '23666', district: 'Lahore District', province: 'Punjab', area_km2: 1772 }
const PROFILE = {
  user: { id: 'u1', username: 'fo1', email: 'fo1@x.test', full_name: 'Field One', role: 'field_officer', team: null, is_active: true, created_at: null, last_login_at: null },
  districts: [DISTRICT], assigned: true, detail: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  // jsdom has no object URLs; the photo picker uses them for previews.
  URL.createObjectURL = vi.fn(() => 'blob:preview')
  URL.revokeObjectURL = vi.fn()
  nav.search = new URLSearchParams()
  api.me.mockResolvedValue(PROFILE)
  api.alerts.mockResolvedValue({ count: 0, unread: 0, alerts: [], disclaimer: 'Not an official warning.' })
  api.options.mockResolvedValue({
    kinds: ['field_report', 'incident'],
    categories: [{ value: 'flood_observation', label: 'Flood observation' }],
    severities: ['low', 'moderate', 'high', 'critical'],
    photo: { enabled: true, max_bytes: 5 * 1024 * 1024, max_per_report: 5, types: ['image/jpeg'] },
  })
  api.reports.mockResolvedValue({ count: 0, reports: [] })
})

describe('overview', () => {
  it('shows stored levels with their dates, missing hazards as not assessed, and plain dates', async () => {
    api.overview.mockResolvedValue({
      checked_at: '2026-12-03T00:00:00Z', assigned: true, recent_reports: [],
      districts: [{
        ...DISTRICT,
        hazards: { reference_date: '2026-10-06', by_hazard: {
          multi_hazard: { score: 42, level: 'MEDIUM', confidence: 0.8, primary_driver: null, reason: 'Heat above normal', status: 'ok' },
          drought: { score: 30, level: 'WATCH', confidence: 0.8, primary_driver: null, reason: null, status: 'ok' },
          crop_stress: { score: 20, level: 'NORMAL', confidence: 0.8, primary_driver: null, reason: null, status: 'ok' },
        } },
        forecast: null, forecast_note: 'no stored forecast for region', drought_score: null, drought_score_note: null,
        datasets: [{ dataset: 'chirps', latest_observation: '2026-09-30' }],
        alerts: { open: 0, unread: 0 },
      }],
    })
    wrap(<OverviewPage />)
    expect(await screen.findByRole('heading', { name: 'Lahore District' })).toBeInTheDocument()
    // Flood was not scored: shown as not assessed, never as normal or 0.
    const flood = screen.getByText('Flood').closest('div')!.parentElement!
    expect(within(flood).getByText('Not assessed')).toBeInTheDocument()
    expect(within(flood).getByText('—')).toBeInTheDocument()
    expect(screen.getByText('Medium')).toBeInTheDocument()
    // Dates are stated plainly; no age warning on every figure.
    expect(screen.queryByText(/outdated/)).toBeNull()
    expect(screen.getAllByText(/6 Oct 2026|Oct 6, 2026|06 Oct 2026/).length).toBeGreaterThan(0)
    expect(screen.getByText(/No forecast is stored for this district/)).toBeInTheDocument()
    expect(screen.getByText(/This is not an all-clear/)).toBeInTheDocument()
  })

  it('explains an account with no district instead of showing empty figures', async () => {
    api.me.mockResolvedValue({ ...PROFILE, districts: [], assigned: false })
    api.overview.mockResolvedValue({ checked_at: '', assigned: false, districts: [], recent_reports: [] })
    wrap(<OverviewPage />)
    expect(await screen.findByText('No district is assigned to your account')).toBeInTheDocument()
  })

  it('has the officer sidebar and no administrative entries', async () => {
    api.overview.mockResolvedValue({ checked_at: '', assigned: false, districts: [], recent_reports: [] })
    wrap(<OverviewPage />)
    const sidebar = screen.getAllByRole('navigation', { name: 'Field officer' })[0]
    for (const name of ['Overview', 'My District', 'Risk Map', 'Drought Monitoring', 'Flood Monitoring', 'Field Reports',
      'Incident Reporting', 'Alerts', 'My Profile', 'Logout']) {
      expect(within(sidebar).getByText(name)).toBeInTheDocument()
    }
    expect(within(sidebar).queryByText(/Users|Audit|Model/)).not.toBeInTheDocument()
  })
})

describe('alerts', () => {
  it('lists alerts with read state and marks one read', async () => {
    api.alerts.mockResolvedValue({
      count: 1, unread: 1, disclaimer: 'Not an official warning.',
      alerts: [{ alert_id: 'AL1', hazard: 'heat_stress', region_id: '23666', district: 'Lahore District', severity: 'HIGH',
        status: 'active', reason: 'LST 3 SD above normal', reference_date: '2026-10-06', first_detected: '2026-10-01', read: false }],
    })
    api.markRead.mockResolvedValue({ alert_id: 'AL1', read: true })
    wrap(<AlertsPage />)
    expect(await screen.findByText('LST 3 SD above normal')).toBeInTheDocument()
    expect(screen.getByLabelText('Unread')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Mark read' }))
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith('AL1'))
  })

  it('says no alert is not the same as no risk', async () => {
    wrap(<AlertsPage />)
    expect(await screen.findByText(/No alert is not the same as no risk/)).toBeInTheDocument()
  })
})

describe('incident reporting', () => {
  it('starts at the point picked on Explore My District, and forgets it once sent', async () => {
    sessionStorage.setItem('gv-explore-pin', JSON.stringify({ regionId: '23666', lat: 30.15, lng: 71.52 }))
    api.submit.mockResolvedValue({ report: { report_id: 'FR-3', verification_status: 'PENDING' } })
    wrap(<IncidentsPage />)
    expect(await screen.findByLabelText('Latitude')).toHaveValue('30.15000')
    expect(screen.getByLabelText('Longitude')).toHaveValue('71.52000')
    expect(screen.getByText('📍 Location auto-filled from map')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText(/Incident type/), 'flood_observation')
    await userEvent.type(screen.getByLabelText(/Title/), 'Breach')
    await userEvent.type(screen.getByLabelText(/What happened/), 'Water')
    await userEvent.click(screen.getByRole('button', { name: 'Submit incident' }))
    await waitFor(() => expect(sessionStorage.getItem('gv-explore-pin')).toBeNull())
    expect(api.submit.mock.calls[0][0]).toMatchObject({ latitude: 30.15, longitude: 71.52 })
  })

  it('does not submit an incomplete incident', async () => {
    wrap(<IncidentsPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Submit incident' }))
    expect(await screen.findByText('Choose a category.')).toBeInTheDocument()
    expect(api.submit).not.toHaveBeenCalled()
  })

  it('submits the incident for the assigned district, then uploads its photo', async () => {
    api.submit.mockResolvedValue({ report: { report_id: 'FR-1', verification_status: 'PENDING' } })
    api.analyzePhoto.mockResolvedValue({ photo: { id: 1 } })
    wrap(<IncidentsPage />)
    await userEvent.selectOptions(await screen.findByLabelText(/Incident type/), 'flood_observation')
    await userEvent.type(screen.getByLabelText(/Title/), 'Embankment breach')
    await userEvent.type(screen.getByLabelText(/What happened/), 'Water flowing into fields')
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'breach.jpg', { type: 'image/jpeg' })
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [file] } })
    await userEvent.click(screen.getByRole('button', { name: 'Submit incident' }))
    await waitFor(() => expect(api.submit).toHaveBeenCalled())
    expect(api.submit.mock.calls[0][0]).toMatchObject({
      report_kind: 'incident', category: 'flood_observation', region_id: '23666',
      title: 'Embankment breach', description: 'Water flowing into fields',
    })
    await waitFor(() => expect(api.analyzePhoto).toHaveBeenCalledWith('FR-1', file))
    expect(await screen.findByText('Incident submitted')).toBeInTheDocument()
  })

  it('keeps the report and says so when a photo cannot be stored', async () => {
    api.submit.mockResolvedValue({ report: { report_id: 'FR-2', verification_status: 'PENDING' } })
    api.analyzePhoto.mockRejectedValue({ response: { data: { detail: 'photo storage is not configured' } } })
    wrap(<IncidentsPage />)
    await userEvent.selectOptions(await screen.findByLabelText(/Incident type/), 'flood_observation')
    await userEvent.type(screen.getByLabelText(/Title/), 'Breach')
    await userEvent.type(screen.getByLabelText(/What happened/), 'Water')
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    fireEvent.change(input, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } })
    await userEvent.click(screen.getByRole('button', { name: 'Submit incident' }))
    expect(await screen.findByText(/saved, but some photos were not attached/)).toBeInTheDocument()
  })

  it('tells the officer when photo upload is not configured', async () => {
    api.options.mockResolvedValue({ kinds: [], categories: [], severities: [], photo: { enabled: false, max_bytes: 1, max_per_report: 5, types: [] } })
    wrap(<IncidentsPage />)
    expect(await screen.findByText(/Photo upload is not configured on the server yet/)).toBeInTheDocument()
  })
})
