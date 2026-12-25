// packages/dashboard/src/components/shell/NotificationBell.tsx
'use client'

// The top-bar bell: field reports waiting for this reviewer, and live alerts.
//
// Operators hear about every new report in their district and the ones assigned
// to them; administrators about new reports and escalations; a role that
// reviews nothing sees the alerts alone. Both lists, and what this user has
// read, come from GET /field/notifications, polled (useReportNotifications).
// Opening an item marks it read. Nothing is derived or estimated here.
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bell, ClipboardList } from 'lucide-react'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { useAuth } from '@/context/AuthContext'
import { useMarkAlertNotificationRead, useMarkAllReportsRead, useMarkReportRead, useReportNotifications } from '@/hooks/useReportWorkflow'
import { cn } from '@/lib/cn'
import { formatDateTime } from '@/lib/dateRange'
import { hasReportQueue, incidentReviewHref, reportStateLabel } from '@/lib/reportWorkflow'
import { hazardLabel } from '@/lib/severity'

/** How many to list. The panel is a glance, not the Alert Center. */
const SHOWN = 5

export default function NotificationBell() {
  const [open, setOpen] = useState(false)
  const wrapper = useRef<HTMLDivElement | null>(null)
  const { user } = useAuth()
  const router = useRouter()
  const reviewer = hasReportQueue(user?.role)
  const reports = useReportNotifications(true)
  const markRead = useMarkReportRead()
  const markAlert = useMarkAlertNotificationRead()
  const markAll = useMarkAllReportsRead()

  // Close on outside click and on Escape, as any popover must.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapper.current && !wrapper.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const rows = reports.data?.alerts ?? []
  const unreadAlerts = reports.data?.unread_alerts ?? 0
  // Unread first; the server already sorts newest first within each.
  const shown = [...rows].sort((a, b) => Number(a.read) - Number(b.read)).slice(0, SHOWN)

  const reportItems = reports.data?.items ?? []
  const unreadReports = reports.data?.unread ?? 0
  const shownReports = [...reportItems].sort((a, b) => Number(a.read) - Number(b.read)).slice(0, SHOWN)
  const unread = unreadReports + unreadAlerts

  function openReport(reportId: string, read: boolean) {
    setOpen(false)
    if (!read) markRead.mutate(reportId)
    router.push(incidentReviewHref(reportId))
  }

  const label = [
    unreadReports > 0 ? `${unreadReports} unread field report(s)` : null,
    unreadAlerts > 0 ? `${unreadAlerts} unread alert(s)` : null,
  ].filter(Boolean)

  return (
    <div className="relative" ref={wrapper}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={label.length ? `Notifications, ${label.join(', ')}` : 'Notifications, none unread'}
        className={cn(
          'relative flex h-9 w-9 items-center justify-center rounded text-content-muted',
          'transition-colors duration-gv ease-gv hover:bg-surface-sunken hover:text-content',
          open && 'bg-surface-sunken text-content'
        )}
      >
        <Bell className="h-4 w-4" aria-hidden="true" />
        {unread > 0 && (
          // The number is in the accessible label above, so both are hidden from readers.
          <>
            <span aria-hidden="true" data-testid="bell-blink" className="absolute right-1 top-1 flex h-2.5 w-2.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sev-critical opacity-75 motion-reduce:animate-none" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-sev-critical ring-2 ring-surface" />
            </span>
            <span
              aria-hidden="true"
              className="gv-numeric absolute -bottom-0.5 -right-0.5 min-w-[1rem] rounded-full bg-sev-critical px-1 text-center text-[0.625rem] font-semibold leading-4 text-white"
            >
              {unread > 9 ? '9+' : unread}
            </span>
          </>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="gv-menu absolute right-0 top-full z-modal mt-1.5 w-80 max-h-[calc(100vh-5rem)] max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-lg border border-line bg-surface shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-3.5 py-2.5">
            <h2 className="text-sm font-semibold text-content">Notifications</h2>
            {unread > 0 && (
              <button type="button" onClick={() => markAll.mutate()} className="text-caption font-medium text-brand hover:underline">
                Mark all read
              </button>
            )}
          </div>
          {reviewer && (
            <section aria-label="Field reports needing action" className="border-b border-line">
              <div className="flex items-baseline justify-between gap-3 border-b border-line-subtle px-3.5 py-2.5">
                <h3 className="inline-flex items-center gap-1.5 text-label font-semibold uppercase tracking-wider text-content-muted">
                  <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />
                  Field reports
                </h3>
                {reports.data && <span className="gv-numeric text-caption text-content-subtle">{unreadReports} unread</span>}
              </div>
              {reports.isLoading ? (
                <p className="px-3.5 py-4 text-center text-caption text-content-subtle">Loading field reports</p>
              ) : reports.isError ? (
                <p className="px-3.5 py-4 text-center text-caption text-content-subtle">Unable to load field reports.</p>
              ) : shownReports.length === 0 ? (
                <p className="px-3.5 py-4 text-center text-caption text-content-subtle">Nothing waiting for you.</p>
              ) : (
                <ul className="divide-y divide-line-subtle">
                  {shownReports.map((r) => (
                    <li key={r.report_id}>
                      <button
                        type="button"
                        onClick={() => openReport(r.report_id, r.read)}
                        className={cn(
                          'flex w-full flex-col gap-1 px-3.5 py-2.5 text-left transition-colors duration-gv ease-gv hover:bg-surface-sunken',
                          !r.read && 'bg-sev-critical-soft/40'
                        )}
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5">
                            {!r.read && (
                              <span className="h-1.5 w-1.5 rounded-full bg-sev-critical" aria-label="unread" />
                            )}
                            {r.severity && <SeverityBadge level={r.severity} />}
                          </span>
                          <span className="gv-numeric shrink-0 text-micro text-content-subtle">
                            {r.updated_at ? formatDateTime(r.updated_at) : ''}
                          </span>
                        </span>
                        <span className={cn('text-caption text-content', !r.read && 'font-semibold')}>{r.message}</span>
                        <span className="truncate text-micro text-content-subtle">
                          {r.report_id} · {reportStateLabel(r.status)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="bg-surface-sunken/40 px-3.5 py-2">
                <Link
                  href="/admin/field-reports"
                  onClick={() => setOpen(false)}
                  className="text-caption font-medium text-brand hover:underline"
                >
                  Open report queue
                </Link>
              </div>
            </section>
          )}
          <div className="flex items-baseline justify-between gap-3 border-b border-line-subtle px-3.5 py-2.5">
            <h3 className="text-label font-semibold uppercase tracking-wider text-content-muted">
              Alerts
            </h3>
            {reports.data && <span className="gv-numeric text-caption text-content-subtle">{unreadAlerts} unread</span>}
          </div>

          {reports.isLoading ? (
            <p className="px-3.5 py-6 text-center text-caption text-content-subtle">
              Loading alerts
            </p>
          ) : reports.isError ? (
            <p className="px-3.5 py-6 text-center text-caption text-content-subtle">
              Unable to load alerts.
            </p>
          ) : shown.length === 0 ? (
            <p className="px-3.5 py-6 text-center text-caption text-content-subtle">
              No active alerts.
            </p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {shown.map((a) => (
                <li key={a.alert_id}>
                  <Link
                    href={`/admin/alerts?alert=${encodeURIComponent(a.alert_id)}`}
                    onClick={() => {
                      setOpen(false)
                      if (!a.read) markAlert.mutate(a.alert_id)
                    }}
                    className="flex flex-col gap-1 px-3.5 py-2.5 transition-colors duration-gv ease-gv hover:bg-surface-sunken"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5">
                        {!a.read && <span className="h-1.5 w-1.5 rounded-full bg-sev-critical" role="img" aria-label="unread" />}
                        <SeverityBadge level={a.severity} />
                      </span>
                      <span className="gv-numeric shrink-0 text-micro text-content-subtle">
                        {a.created_at ? formatDateTime(a.created_at) : ''}
                      </span>
                    </div>
                    <p className="text-caption font-medium text-content">
                      {hazardLabel(a.hazard)}
                    </p>
                    <p className="truncate text-caption text-content-muted">
                      {a.district}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <div className="border-t border-line-subtle bg-surface-sunken/40 px-3.5 py-2">
            <Link
              href="/admin/alerts"
              onClick={() => setOpen(false)}
              className="text-caption font-medium text-brand hover:underline"
            >
              View all alerts
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
