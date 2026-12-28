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
  update: vi.fn(),
  remove: vi.fn(),
  uploadDocument: vi.fn(),
  documents: vi.fn(),
  documentUrl: vi.fn(),
  notifications: vi.fn(),
  markReportRead: vi.fn(),
  markAllReportsRead: vi.fn(),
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
const land = vi.hoisted(() => ({ wheat: vi.fn() }))
vi.mock('@/hooks/useLandDrought', () => ({ useWheatDistricts: land.wheat }))
// The land map (Leaflet, 1 km squares) has its own tests; the overview only places it.
vi.mock('@/components/land/LandOverview', () => ({ default: ({ regionId }: { regionId?: string | null }) => <div data-testid="land-overview">{regionId}</div> }))

import OverviewPage from './page'
import AlertsPage from './alerts/page'
import IncidentsPage from './incidents/page'
import ForecastDays from '@/components/officer/ForecastDays'
import { documentProblem } from '@/components/officer/documents'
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
    document: { enabled: true, max_bytes: 10 * 1024 * 1024, max_per_report: 5 },
  })
  api.reports.mockResolvedValue({ count: 0, reports: [] })
  api.notifications.mockResolvedValue({ count: 0, unread: 0, items: [] })
  land.wheat.mockReturnValue({ data: undefined, isLoading: false })
  api.timeseries.mockResolvedValue({ series: [], count: 0, metric: 'rainfall_mm', data_source: 'no_data' })
})

describe('overview', () => {
  const CARD = {
    ...DISTRICT,
    hazards: {
      reference_date: '2026-09-30',
      breakdown: { crop_stress: 2.6, drought: 0.1 },
      by_hazard: { multi_hazard: { score: 4, level: 'LOW', confidence: 0.8, primary_driver: null, reason: null, status: 'ok' } },
    },
    forecast: { class_name: 'Watch', confidence: 0.88, data_as_of: '2026-09-30', prediction_date: '2026-10-07', horizon_days: 7, current_class_name: 'Watch', current_score: 61 },
    forecast_days: [{ day: 7, date: '2026-10-07', class_name: 'Watch', confidence: 0.88, score: null }],
    forecast_note: null, drought_score: null, drought_score_note: null, datasets: [], alerts: { open: 3, unread: 2 },
  }
  const REPORT = (id: string, status: string) => ({
    report_id: id, region_id: '23666', title: `Report ${id}`, observation: 'x', severity: 'high', category: 'crop_damage', verification_status: status, reported_at: '2026-12-20T08:00:00Z',
  })
  const stat = (label: string) => screen.getAllByRole('link').find((l) => l.textContent?.startsWith(label))!

  it('shows the four figures, three charts, the forecast and the newest reports', async () => {
    api.overview.mockResolvedValue({ checked_at: '', assigned: true, recent_reports: [], districts: [CARD] })
    api.reports.mockResolvedValue({ count: 3, reports: [REPORT('A', 'pending_operator'), REPORT('B', 'confirmed'), REPORT('C', 'confirmed')] })
    api.timeseries.mockResolvedValue({ metric: 'rainfall_mm', count: 2, data_source: 'x', series: [
      { observation_date: '2026-09-28', value: 41.84, unit: 'mm', dataset: 'chirps' }, { observation_date: '2026-09-30', value: 0, unit: 'mm', dataset: 'chirps' },
    ] })
    land.wheat.mockReturnValue({ data: { harvest_year: 2026, items: [
      { region_id: '23666', district: 'Lahore District', risk_level: 'watch', p_drought: 0.3, share_watch: 0.1, share_warning: 0.05, share_severe: 0.05, farmland_squares: 1000 },
    ] } })
    wrap(<OverviewPage />)
    await waitFor(() => expect(stat('My reports')).toHaveTextContent('31 awaiting an operator'))
    expect(stat('My districts')).toHaveTextContent('1Lahore District')
    // Land-level drought and flood risk is shown for the officer's own district.
    expect(screen.getByTestId('land-overview')).toHaveTextContent('23666')
    expect(stat('Active alerts')).toHaveTextContent('32 unread')
    expect(stat('Farmland at risk')).toHaveTextContent('200 km²of 1,000 km²')
    expect(screen.getByRole('img', { name: /Field reports by status.*Awaiting operator: 1.*Confirmed: 2/ })).toBeInTheDocument()
    // The day between them was not measured: left out, not drawn as 0 mm.
    expect(await screen.findByRole('img', { name: 'Rainfall per day. 28 Sep: 41.8, 30 Sep: 0' })).toBeInTheDocument()
    expect(screen.getByText(/42 mm in the 30 days to 30 Sep/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /combined risk\. Agricultural stress: 2\.6, Drought: 0\.1/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /Day 7/ })).toHaveTextContent('Watch88%')
    expect(screen.getByRole('link', { name: 'Report B' })).toHaveAttribute('href', '/officer/reports?report=B')
    const actions = screen.getByRole('group', { name: 'Quick actions' })
    expect(within(actions).getAllByRole('link').map((l) => l.textContent?.trim())).toEqual(['New report', 'Explore', 'Alerts'])
  })

  it('says what is missing instead of drawing zeros', async () => {
    api.overview.mockResolvedValue({ checked_at: '', assigned: true, recent_reports: [], districts: [
      { ...CARD, hazards: { reference_date: null, by_hazard: {} }, forecast: null, forecast_days: [] },
    ] })
    wrap(<OverviewPage />)
    expect(await screen.findByText('No rainfall is stored for this district yet.')).toBeInTheDocument()
    expect(screen.getByText('No combined risk score is stored for this district yet.')).toBeInTheDocument()
    expect(screen.getByText('No forecast is stored for this district.')).toBeInTheDocument()
    expect(stat('Farmland at risk')).toHaveTextContent('—')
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
    expect(within(sidebar).getAllByRole('link').map((l) => l.textContent)).toEqual([
      'Overview', 'Drought', 'Flood', 'Agriculture', 'Map', 'Explore', 'Inspections', 'Reports', 'Alerts', 'Profile',
    ])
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

describe('own reports', () => {
  const PENDING = {
    report_id: 'FR-9', region_id: '23666', title: 'Dry canal', observation: 'No water at the tail', severity: 'low', category: 'crop_damage',
    report_kind: 'incident', verification_status: 'pending_operator', reported_at: '2026-12-20T08:00:00Z', observed_at: null, notes: null,
    latitude: null, longitude: null, location_description: null, triaged_at: null, reviewed_at: null, photos: [], documents: [],
  }
  const openReport = async (over = {}) => {
    const report = { ...PENDING, ...over }
    api.reports.mockResolvedValue({ count: 1, reports: [report] })
    api.report.mockResolvedValue({ report })
    wrap(<IncidentsPage />)
    await userEvent.click(await screen.findByRole('button', { name: /Dry canal/ }))
    await screen.findByRole('button', { name: 'Export PDF' })
    return screen.getByRole('dialog')
  }

  it('corrects a pending report and adds a document to it', async () => {
    const dialog = await openReport()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Edit' }))
    const title = await screen.findByDisplayValue('Dry canal')
    await userEvent.type(title, ' at Chak 12')
    const form = screen.getByRole('dialog')
    const file = new File(['%PDF-'], 'survey.pdf', { type: 'application/pdf' })
    await userEvent.upload(within(form).getByLabelText('Attach documents'), file)
    api.update.mockResolvedValue({ report: { ...PENDING, title: 'Dry canal at Chak 12' } })
    api.uploadDocument.mockResolvedValue({ document: { id: 1 } })
    await userEvent.click(within(form).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(api.uploadDocument).toHaveBeenCalledWith('FR-9', file))
    // The district centre is not filled in for a report that had no position.
    expect(api.update).toHaveBeenCalledWith('FR-9', expect.objectContaining({ title: 'Dry canal at Chak 12', latitude: null }))
    expect(api.submit).not.toHaveBeenCalled()
  })

  it('deletes only after asking', async () => {
    api.remove.mockResolvedValue({ report_id: 'FR-9', deleted: true })
    const dialog = await openReport()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(api.remove).not.toHaveBeenCalled()
    await userEvent.click(await screen.findByRole('button', { name: 'Delete report' }))
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith('FR-9'))
  })

  it('offers neither once the review has started, and no delete after a return', async () => {
    const dialog = await openReport({ verification_status: 'in_review' })
    expect(within(dialog).queryByRole('button', { name: /Edit|Delete/ })).not.toBeInTheDocument()
  })

  it('keeps a returned report from being deleted', async () => {
    const dialog = await openReport({ triaged_at: '2026-12-21T08:00:00Z' })
    expect(within(dialog).getByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })
})

describe('officer bell', () => {
  it('counts report news and alerts, and opens the report', async () => {
    api.notifications.mockResolvedValue({ count: 1, unread: 1, items: [
      { report_id: 'FR-9', title: 'Dry canal', message: 'Dry canal was confirmed', note: 'Checked', status: 'confirmed', updated_at: '2026-12-20T08:00:00Z', read: false },
    ] })
    api.markReportRead.mockResolvedValue({})
    wrap(<AlertsPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }))
    await userEvent.click(await screen.findByText('Dry canal was confirmed'))
    expect(api.markReportRead).toHaveBeenCalledWith('FR-9')
    expect(nav.push).toHaveBeenCalledWith('/officer/reports?report=FR-9')
  })
})

describe('documents and forecast helpers', () => {
  it('refuses the wrong type, size and number', () => {
    const limits = { maxBytes: 4, maxCount: 1 }
    const file = (name: string, text = 'x') => new File([text], name)
    expect(documentProblem([file('a.exe')], limits)).toMatch(/not a PDF/)
    expect(documentProblem([file('a.pdf', 'xxxxx')], limits)).toMatch(/larger/)
    expect(documentProblem([file('a.pdf'), file('b.pdf')], limits)).toMatch(/at most 1/)
    expect(documentProblem([file('a.DOCX')], limits)).toBeNull()
  })

  it('leaves a day without a forecast as dashes', () => {
    render(<ForecastDays days={[
      { day: 1, date: '2026-10-01', class_name: null, confidence: null, score: null },
      { day: 7, date: '2026-10-07', class_name: 'Watch', confidence: 0.88, score: null },
    ]} />)
    expect(within(screen.getByRole('row', { name: /Day 1/ })).getAllByText('—')).toHaveLength(3)
    expect(screen.getByRole('row', { name: /Day 7/ })).toHaveTextContent(/Watch88%—/)
  })
})
