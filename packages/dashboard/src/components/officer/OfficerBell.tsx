// packages/dashboard/src/components/officer/OfficerBell.tsx
'use client'

// The officer's bell: what reviewers did with their reports, and open alerts
// in their districts. Alerts come from the same query as the Alerts page and
// its sidebar count, so the three agree.
import * as RadixDialog from '@radix-ui/react-dialog'
import { Bell, X } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { useMarkAlertRead, useMarkReportNewsRead, useOfficerAlerts, useOfficerReportNews } from '@/hooks/useOfficer'
import { cn } from '@/lib/cn'
import { formatDate } from '@/lib/officer'
import { hazardLabel } from '@/lib/severity'

const SHOWN = 8

export default function OfficerBell() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const news = useOfficerReportNews()
  const alerts = useOfficerAlerts('open')
  const readReport = useMarkReportNewsRead()
  const readAlert = useMarkAlertRead()
  const reportsUnread = news.data?.unread ?? 0
  const alertsUnread = alerts.data?.unread ?? 0
  const unread = reportsUnread + alertsUnread
  const items = [
    ...(news.data?.items ?? []).map((n) => ({
      key: n.report_id, read: n.read, at: n.updated_at, text: n.message, detail: n.note, severity: null as string | null,
      go: () => {
        if (!n.read) readReport.mutate(n.report_id)
        router.push(`/officer/reports?report=${encodeURIComponent(n.report_id)}`)
      },
    })),
    ...(alerts.data?.alerts ?? []).map((a) => ({
      key: a.alert_id, read: a.read, at: a.created_at ?? a.reference_date,
      text: `${hazardLabel(a.hazard)} alert in ${a.district ?? a.region_id}`, detail: null, severity: a.severity,
      go: () => {
        if (!a.read) readAlert.mutate(a.alert_id)
        router.push('/officer/alerts')
      },
    })),
  ].sort((x, y) => Number(x.read) - Number(y.read) || (y.at ?? '').localeCompare(x.at ?? ''))

  return (
    <RadixDialog.Root open={open} onOpenChange={setOpen} modal={false}>
      <RadixDialog.Trigger
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications, none unread'}
        className="relative flex h-9 w-9 items-center justify-center rounded text-content-muted hover:bg-surface-sunken hover:text-content"
      >
        <Bell className="h-[18px] w-[18px]" aria-hidden="true" />
        {unread > 0 && (
          <span aria-hidden="true" className="gv-numeric absolute right-0 top-0 min-w-[1rem] rounded-full bg-sev-critical px-1 text-center text-[0.625rem] font-semibold leading-4 text-content-inverse">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </RadixDialog.Trigger>
      <RadixDialog.Portal>
        <RadixDialog.Content
          aria-describedby={undefined}
          className="gv-menu fixed right-3 top-14 z-modal w-80 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-3.5 py-2.5">
            <RadixDialog.Title className="text-sm font-semibold">Notifications</RadixDialog.Title>
            <span className="flex items-center gap-3">
              {unread > 0 && (
                <button
                  type="button"
                  className="text-caption font-medium text-brand hover:underline"
                  onClick={() => {
                    if (reportsUnread) readReport.mutate('all')
                    if (alertsUnread) readAlert.mutate('all')
                  }}
                >
                  Mark all read
                </button>
              )}
              <RadixDialog.Close aria-label="Close" className="rounded p-0.5 text-content-subtle hover:text-content"><X className="h-4 w-4" /></RadixDialog.Close>
            </span>
          </div>
          {news.isError && alerts.isError ? (
            <p className="px-3.5 py-6 text-center text-caption text-content-subtle">Unable to load notifications.</p>
          ) : items.length === 0 ? (
            <p className="px-3.5 py-6 text-center text-caption text-content-subtle">{news.isLoading ? 'Loading' : 'Nothing yet.'}</p>
          ) : (
            <ul className="max-h-96 divide-y divide-line-subtle overflow-y-auto">
              {items.slice(0, SHOWN).map((n) => (
                <li key={n.key}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false)
                      n.go()
                    }}
                    className={cn('flex w-full flex-col gap-1 px-3.5 py-2.5 text-left hover:bg-surface-sunken', !n.read && 'bg-brand/5')}
                  >
                    <span className="flex items-center gap-2 text-micro text-content-subtle">
                      {!n.read && <span className="h-1.5 w-1.5 rounded-full bg-sev-critical" role="img" aria-label="unread" />}
                      {n.severity && <SeverityBadge level={n.severity} />}
                      <span className="ml-auto">{formatDate(n.at, true)}</span>
                    </span>
                    <span className={cn('text-caption text-content', !n.read && 'font-semibold')}>{n.text}</span>
                    {n.detail && <span className="line-clamp-2 text-caption text-content-muted">{n.detail}</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}
