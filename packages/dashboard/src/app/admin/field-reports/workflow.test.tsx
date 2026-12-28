// packages/dashboard/src/app/admin/field-reports/workflow.test.tsx
//
// The triage and escalation workflow in the browser: the bell that blinks for
// unread field reports, the queue each role works from, and the Incident
// Review page whose buttons are the moves the server lists.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import NotificationBell from '@/components/shell/NotificationBell'
import { ThemeProvider } from '@/context/ThemeContext'
import { ToastProvider } from '@/components/ui/Toast'
import { analyzeOnMapHref, incidentPoint, parseIncidentFocus } from '@/lib/incidentFocus'
import { reportsCsv } from '@/lib/reportExport'
import { actionVariant, filterReports, normaliseState, queuesFor, reportStateLabel, UNASSIGNED } from '@/lib/reportWorkflow'
import officerApi, { type OfficerReport } from '@/services/api/officerApi'
import {
  fieldApi,
  intelligenceApi,
  type IncidentDetail,
  type ReportNotifications,
} from '@/services/api/geovisionApi'
import FieldReportsPage from './page'
import IncidentReviewPage from './review/page'

const authState = { user: { role: 'operator', username: 'op1', id: 'u-op' }, isAuthenticated: true, loading: false }
vi.mock('@/context/AuthContext', () => ({ useAuth: () => authState }))

const nav = { push: vi.fn(), replace: vi.fn(), params: new URLSearchParams() }
vi.mock('next/navigation', () => ({
  usePathname: () => '/admin/field-reports',
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
  useSearchParams: () => nav.params,
}))

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>{ui}</ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

const asRole = (role: string) => {
  authState.user = { role, username: role === 'operator' ? 'op1' : 'boss1', id: `u-${role}` }
}

const REPORT = {
  report_id: 'FR-20261206-abcd1234',
  alert_id: null,
  event_id: null,
  region_id: '23666',
  reported_by: 'officer1',
  reported_at: '2026-12-06T08:00:00Z',
  latitude: 31.5204,
  longitude: 74.3587,
  hazard_type: 'flood',
  observation: 'Water over the road near the canal bridge',
  severity: 'high',
  notes: null,
  photo_reference: null,
  verification_status: 'in_review',
  reviewed_by: null,
  reviewed_at: null,
  review_notes: null,
  triaged_by: null,
  triaged_at: null,
  triage_notes: null,
  escalated_at: null,
  last_action: 'start_review',
  report_kind: 'incident' as const,
  category: 'flood_observation',
  title: 'Canal overflow',
  observed_at: null,
  location_description: 'Canal bridge',
  updated_at: '2026-12-06T08:05:00Z',
}

function detail(overrides: Partial<IncidentDetail> = {}): IncidentDetail {
  return {
    status: 'success',
    report: REPORT,
    district: { region_id: '23666', district: 'Lahore District', province: 'Punjab', centroid_lat: 31.4, centroid_lon: 74.2 },
    actions: [
      { action: 'escalate', label: 'Escalate to Admin', note_required: true, to_status: 'escalated_to_admin' },
      { action: 'resolve', label: 'Resolve Internally', note_required: true, to_status: 'resolved' },
    ],
    history: [],
    states: ['pending_operator', 'in_review', 'escalated_to_admin', 'confirmed', 'rejected', 'resolved'],
    ...overrides,
  }
}

const NOTIFS: ReportNotifications = {
  role: 'operator',
  unread: 1,
  count: 2,
  pending: 2,
  unread_alerts: 1,
  alerts: [{ alert_id: 'AL-1', hazard: 'drought', severity: 'WARNING', district: 'Thar', created_at: '2026-12-06T08:00:00Z', read: false }],
  items: [
    {
      report_id: 'FR-20261206-abcd1234',
      message: 'New High Severity Flood Incident in Lahore District',
      title: 'Canal overflow',
      severity: 'high',
      category: 'flood_observation',
      hazard_type: 'flood',
      region_id: '23666',
      district: 'Lahore District',
      status: 'pending_operator',
      reported_by: 'officer1',
      reported_at: '2026-12-06T08:00:00Z',
      updated_at: '2026-12-06T08:00:00Z',
      read: false,
    },
    {
      report_id: 'FR-20261205-ffff0000',
      message: 'New Critical Severity Drought Report in Thar',
      title: null,
      severity: 'critical',
      category: 'drought_conditions',
      hazard_type: 'drought',
      region_id: '1',
      district: 'Thar',
      status: 'pending_operator',
      reported_by: 'officer2',
      reported_at: '2026-12-05T08:00:00Z',
      updated_at: '2026-12-05T08:00:00Z',
      read: true,
    },
  ],
}

beforeEach(() => {
  asRole('operator')
  nav.push.mockReset()
  nav.params = new URLSearchParams()
  vi.spyOn(intelligenceApi, 'alerts').mockResolvedValue({
    status: 'success', count: 0, active_by_severity: {}, alerts: [], disclaimer: '',
  })
  vi.spyOn(fieldApi, 'notifications').mockResolvedValue({ role: 'operator', unread: 0, count: 0, items: [], pending: 0, alerts: [], unread_alerts: 0 })
  vi.spyOn(fieldApi, 'operators').mockResolvedValue([{ username: 'op1', full_name: 'Op One' }, { username: 'op2', full_name: 'Op Two' }])
  vi.spyOn(fieldApi, 'markNotificationRead').mockResolvedValue({ report_id: 'x', read: true })
  vi.spyOn(officerApi, 'report').mockResolvedValue({ report: { ...REPORT, photos: [] } })
})

// --- pure helpers -------------------------------------------------------------------

describe('workflow helpers', () => {
  it('names every state and maps the pre-workflow ones', () => {
    expect(reportStateLabel('escalated_to_admin')).toBe('Escalated to admin')
    expect(reportStateLabel('PENDING')).toBe('Awaiting operator')
    expect(normaliseState('NEEDS_INVESTIGATION')).toBe('in_review')
  })

  it('gives administrators escalations to act on', () => {
    expect(queuesFor('admin').map((q) => q.states)).toEqual([['escalated_to_admin']])
    expect(queuesFor('super_admin').map((q) => q.key)).toEqual(['escalated'])
    expect(queuesFor('operator')[0].states).toEqual(['pending_operator', 'in_review'])
  })

  it('makes the decisive moves stand out', () => {
    expect(actionVariant('escalate')).toBe('primary')
    expect(actionVariant('reject')).toBe('danger')
    expect(actionVariant('return')).toBe('outline')
  })

  it('round-trips an incident through the map link', () => {
    const href = analyzeOnMapHref({ lat: 31.5204, lng: 74.3587, regionId: '23666', reportId: 'FR-1', label: 'Incident FR-1' })
    const params = new URL(href, 'http://x').searchParams
    expect(params.get('view')).toBe('map')
    expect(params.get('dim')).toBe('2d')
    expect(parseIncidentFocus(params)).toEqual({
      lat: 31.5204, lng: 74.3587, label: 'Incident FR-1', reportId: 'FR-1', streetView: true,
    })
  })

  it('refuses coordinates that are not on Earth', () => {
    expect(parseIncidentFocus(new URLSearchParams('lat=91&lng=10'))).toBeNull()
    expect(parseIncidentFocus(new URLSearchParams('lat=abc&lng=10'))).toBeNull()
    expect(parseIncidentFocus(new URLSearchParams('view=map'))).toBeNull()
  })

  it('falls back to the district centre, and says so, when there is no GPS fix', () => {
    const p = incidentPoint(
      { report_id: 'FR-1', latitude: null, longitude: null },
      { centroid_lat: 31.4, centroid_lon: 74.2, district: 'Lahore District' }
    )
    expect(p).toMatchObject({ lat: 31.4, lng: 74.2, exact: false })
    expect(p?.label).toMatch(/Lahore District centre/)
  })
})

// --- the bell ------------------------------------------------------------------------

describe('notification bell', () => {
  it('blinks and counts unread field reports and alerts for an operator', async () => {
    vi.spyOn(fieldApi, 'notifications').mockResolvedValue(NOTIFS)
    wrap(<NotificationBell />)

    const bell = await screen.findByRole('button', { name: /1 unread field report/ })
    expect(screen.getByTestId('bell-blink')).toBeInTheDocument()
    expect(bell).toHaveAccessibleName(/1 unread alert/)
    expect(within(bell).getByText('2')).toBeInTheDocument()
  })

  it('shows the latest report and opens its Incident Review page, marking it read', async () => {
    vi.spyOn(fieldApi, 'notifications').mockResolvedValue(NOTIFS)
    const read = vi.spyOn(fieldApi, 'markNotificationRead')
    wrap(<NotificationBell />)

    await userEvent.click(await screen.findByRole('button', { name: /unread field report/ }))
    const item = await screen.findByText('New High Severity Flood Incident in Lahore District')
    await userEvent.click(item)

    expect(nav.push).toHaveBeenCalledWith('/admin/field-reports/review?id=FR-20261206-abcd1234')
    await waitFor(() => expect(read).toHaveBeenCalledWith('FR-20261206-abcd1234'))
  })

  it('does not blink once everything is read', async () => {
    vi.spyOn(fieldApi, 'notifications').mockResolvedValue({ ...NOTIFS, unread: 0, unread_alerts: 0, items: NOTIFS.items.map((i) => ({ ...i, read: true })) })
    wrap(<NotificationBell />)
    await screen.findByRole('button', { name: /Notifications/ })
    await waitFor(() => expect(fieldApi.notifications).toHaveBeenCalled())
    expect(screen.queryByTestId('bell-blink')).not.toBeInTheDocument()
  })

  it('shows a role with no queue the alerts alone, and marks one read when opened', async () => {
    asRole('viewer')
    vi.spyOn(fieldApi, 'notifications').mockResolvedValue({ ...NOTIFS, role: 'viewer', unread: 0, items: [] })
    const read = vi.spyOn(fieldApi, 'markAlertRead').mockResolvedValue({})
    wrap(<NotificationBell />)
    await userEvent.click(await screen.findByRole('button', { name: /1 unread alert/ }))
    expect(screen.queryByRole('region', { name: 'Field reports needing action' })).not.toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Thar/ })
    expect(link).toHaveAttribute('href', '/admin/alerts?alert=AL-1')
    link.addEventListener('click', (e) => e.preventDefault())
    await userEvent.click(link)
    await waitFor(() => expect(read).toHaveBeenCalledWith('AL-1'))
  })

  it('marks everything read at once', async () => {
    vi.spyOn(fieldApi, 'notifications').mockResolvedValue(NOTIFS)
    const all = vi.spyOn(fieldApi, 'markAllNotificationsRead').mockResolvedValue({ marked: 2 })
    wrap(<NotificationBell />)
    await userEvent.click(await screen.findByRole('button', { name: /unread field report/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Mark all read' }))
    await waitFor(() => expect(all).toHaveBeenCalled())
  })
})

// --- the queue --------------------------------------------------------------------------

describe('report queue', () => {
  const CONFIRMED = { ...REPORT, report_id: 'FR-2', title: 'Dry wells', verification_status: 'confirmed', severity: 'moderate', category: 'drought_conditions' }
  const twoReports = () =>
    vi.spyOn(fieldApi, 'list').mockResolvedValue({
      status: 'success', data_source: 'timestampdb', count: 2, reports: [REPORT, CONFIRMED], verification_states: [], detail: null,
    })
  beforeEach(() => window.history.replaceState(null, '', '/admin/field-reports'))

  it('opens an operator on the reports that need triage', async () => {
    twoReports()
    wrap(<FieldReportsPage />)
    const detailCall = vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    await userEvent.click(await screen.findByRole('button', { name: 'Canal overflow' }))
    const dialog = await screen.findByRole('dialog')
    expect(await within(dialog).findByRole('button', { name: 'Escalate to Admin' })).toBeInTheDocument()
    expect(detailCall).toHaveBeenCalledWith('FR-20261206-abcd1234')
    await userEvent.keyboard('{Escape}')
    expect(screen.getByLabelText('Status')).toHaveValue('triage')
    expect(screen.queryByRole('button', { name: 'Dry wells' })).not.toBeInTheDocument()
  })

  it.each(['admin', 'super_admin'])('opens %s on every report, and filters them', async (role) => {
    asRole(role)
    twoReports()
    wrap(<FieldReportsPage />)
    expect(await screen.findByRole('button', { name: 'Canal overflow' })).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'confirmed')
    expect(screen.getByRole('button', { name: 'Dry wells' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Canal overflow' })).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Severity'), 'critical')
    expect(await screen.findByText('No report matches')).toBeInTheDocument()
  })

  it('escalates the ticked reports together, but only with a note', async () => {
    twoReports()
    const bulk = vi.spyOn(fieldApi, 'bulkDecision').mockResolvedValue({
      updated: [{ report_id: REPORT.report_id, status: 'escalated_to_admin' }], failed: [],
    })
    wrap(<FieldReportsPage />)
    await screen.findByRole('button', { name: 'Canal overflow' })
    await userEvent.selectOptions(screen.getByLabelText('Status'), 'all')
    // The confirmed report is on screen but there is nothing left to decide on it.
    expect(screen.getAllByRole('checkbox', { name: /^Select FR-/ })).toHaveLength(1)
    await userEvent.click(screen.getByLabelText(`Select ${REPORT.report_id}`))
    await userEvent.click(screen.getByRole('button', { name: 'Approve and escalate' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and escalate' }))
    expect(await within(dialog).findByText(/Write a note/)).toBeInTheDocument()
    expect(bulk).not.toHaveBeenCalled()
    await userEvent.type(within(dialog).getByRole('textbox'), 'Seen on site')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and escalate' }))
    await waitFor(() => expect(bulk).toHaveBeenCalledWith([REPORT.report_id], 'approve', 'Seen on site'))
    expect(await screen.findByText('1 report done')).toBeInTheDocument()
  })

  it('filters by category, district and who a report is assigned to', () => {
    const none = { search: '', status: 'all', severity: '', category: '', district: '', assigned: '' }
    const rows = [{ ...REPORT, assigned_to: 'op1' }, CONFIRMED] as OfficerReport[]
    const ids = (f: Partial<typeof none>) => filterReports(rows, { ...none, ...f }).map((r) => r.report_id)
    expect(ids({ category: 'drought_conditions' })).toEqual(['FR-2'])
    expect(ids({ district: 'elsewhere' })).toEqual([])
    expect(ids({ assigned: 'op1' })).toEqual([REPORT.report_id])
    expect(ids({ assigned: UNASSIGNED })).toEqual(['FR-2'])
  })

  it('exports the reports with their district and state in words', () => {
    const csv = reportsCsv([{ ...REPORT, district: 'Lahore District', title: 'Wall, north' } as OfficerReport])
    expect(csv.split('\r\n')[1]).toMatch(/^FR-20261206-abcd1234,"Wall, north",Flood observation,Lahore District,high,Operator reviewing/)
  })
})

// --- incident review ---------------------------------------------------------------------

describe('incident review page', () => {
  beforeEach(() => {
    nav.params = new URLSearchParams('id=FR-20261206-abcd1234')
  })

  it('shows the operator Escalate and Resolve, and refuses to escalate without a note', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    const transition = vi.spyOn(fieldApi, 'transition')
    wrap(<IncidentReviewPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Escalate to Admin' }))

    expect(await screen.findByText(/needs a note explaining the decision/)).toBeInTheDocument()
    expect(transition).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Resolve Internally' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })

  it('lists the documents and gives the report to a colleague', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    vi.spyOn(officerApi, 'report').mockResolvedValue({
      report: { ...REPORT, photos: [], documents: [
        { id: 4, report_id: REPORT.report_id, filename: 'survey.pdf', content_type: 'application/pdf', size_bytes: 2048, uploaded_by: 'officer1', uploaded_at: null, url: '/x' },
        { id: 5, report_id: REPORT.report_id, filename: 'notes.docx', content_type: 'application/x', size_bytes: 2048, uploaded_by: 'officer1', uploaded_at: null, url: '/y' },
      ] },
    })
    const assign = vi.spyOn(fieldApi, 'assign').mockResolvedValue({ report: { ...REPORT, assigned_to: 'op2' } })
    wrap(<IncidentReviewPage />)
    expect(await screen.findByRole('button', { name: 'View survey.pdf' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Download notes.docx' })).toBeInTheDocument()
    // A browser cannot show a Word file.
    expect(screen.queryByRole('button', { name: 'View notes.docx' })).not.toBeInTheDocument()
    await screen.findByRole('option', { name: 'Op Two' })
    await userEvent.selectOptions(screen.getByLabelText('Assigned to'), 'op2')
    await waitFor(() => expect(assign).toHaveBeenCalledWith(REPORT.report_id, 'op2'))
  })

  it('escalates with the note', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    const transition = vi.spyOn(fieldApi, 'transition').mockResolvedValue({
      status: 'success', report: { ...REPORT, verification_status: 'escalated_to_admin' }, alert_id: null, actions: [],
    })
    wrap(<IncidentReviewPage />)

    await userEvent.type(await screen.findByLabelText(/Decision note/), 'Street View shows water at the bridge')
    await userEvent.click(screen.getByRole('button', { name: 'Escalate to Admin' }))

    await waitFor(() =>
      expect(transition).toHaveBeenCalledWith('FR-20261206-abcd1234', 'escalate', 'Street View shows water at the bridge')
    )
  })

  it('gives an administrator Confirm, Reject and Return to Operator', async () => {
    asRole('admin')
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(
      detail({
        report: { ...REPORT, verification_status: 'escalated_to_admin', triaged_by: 'op1', triage_notes: 'Water confirmed on Street View' },
        actions: [
          { action: 'confirm', label: 'Confirm', note_required: false, to_status: 'confirmed' },
          { action: 'reject', label: 'Reject', note_required: true, to_status: 'rejected' },
          { action: 'return', label: 'Return to Operator', note_required: true, to_status: 'pending_operator' },
        ],
      })
    )
    const transition = vi.spyOn(fieldApi, 'transition').mockResolvedValue({
      status: 'success', report: { ...REPORT, verification_status: 'confirmed' }, alert_id: 'GV-FIELD-1', actions: [],
    })
    wrap(<IncidentReviewPage />)

    expect(await screen.findByText('Water confirmed on Street View')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reject' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Return to Operator' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Escalate to Admin' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    // Confirm needs no note.
    await waitFor(() => expect(transition).toHaveBeenCalledWith('FR-20261206-abcd1234', 'confirm', undefined))
  })

  it('sends Analyze on Map to GIS Command at the incident, with Street View open', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    wrap(<IncidentReviewPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Analyze on Map' }))

    const href = nav.push.mock.calls[0][0] as string
    const params = new URL(href, 'http://x').searchParams
    expect(href.startsWith('/geovision?')).toBe(true)
    expect([params.get('lat'), params.get('lng'), params.get('sv'), params.get('incident')]).toEqual([
      '31.520400', '74.358700', '1', 'FR-20261206-abcd1234',
    ])
  })

  it('starts the review when an operator analyses a report still awaiting one', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(
      detail({
        report: { ...REPORT, verification_status: 'pending_operator' },
        actions: [{ action: 'start_review', label: 'Start review', note_required: false, to_status: 'in_review' }],
      })
    )
    const transition = vi.spyOn(fieldApi, 'transition').mockResolvedValue({
      status: 'success', report: { ...REPORT, verification_status: 'in_review' }, alert_id: null, actions: [],
    })
    wrap(<IncidentReviewPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Analyze on Map' }))

    await waitFor(() => expect(transition).toHaveBeenCalledWith('FR-20261206-abcd1234', 'start_review', undefined))
  })

  it('opens Street View on the page, and falls back gracefully without a key', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    wrap(<IncidentReviewPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Street View here' }))

    const panel = screen.getByRole('region', { name: 'Street-level view' })
    expect(within(panel).getByText(/Incident FR-20261206-abcd1234/)).toBeInTheDocument()
    // No key in the test environment: the explanation and the keyless link.
    expect(within(panel).getByRole('status')).toHaveTextContent(/not configured/)
    expect(within(panel).getByRole('link', { name: /Open in Google Maps Street View/ })).toHaveAttribute(
      'href', expect.stringContaining('viewpoint=31.520400,74.358700')
    )
  })

  it('marks the notification read on arrival', async () => {
    vi.spyOn(fieldApi, 'detail').mockResolvedValue(detail())
    const read = vi.spyOn(fieldApi, 'markNotificationRead')
    wrap(<IncidentReviewPage />)
    await waitFor(() => expect(read).toHaveBeenCalledWith('FR-20261206-abcd1234'))
  })
})
