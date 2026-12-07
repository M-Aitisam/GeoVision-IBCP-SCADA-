// packages/dashboard/src/app/geovision/alerts/components/AlertCard.tsx
'use client'

// One alert in the feed.
//
// Acknowledgement is pessimistic: the card reads "Acknowledged" only once the
// server's response carries acknowledged_at. While the request is in flight it
// says "Acknowledging…"; if it fails, the error is shown on the card with a
// Retry, and nothing is marked done.
import { CheckCircle2, Clock, MapPin } from 'lucide-react'

import Button from '@/components/ui/Button'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { useToast } from '@/components/ui/Toast'
import { useAcknowledgeAlert } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { hazardLabel, severityColour, severityLabel } from '@/lib/severity'
import type { AlertRecord } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

export function alertTitle(alert: AlertRecord): string {
  const where = alert.region_name ?? alert.district ?? alert.region_id
  return `${hazardLabel(alert.hazard)}: ${where}`
}

/** Past its validity window: the backend status, or an expiry no cycle has applied yet. */
export function isExpired(alert: AlertRecord, now: Date = new Date()): boolean {
  if (alert.status === 'expired') return true
  return alert.status === 'active' && alert.expires_at !== null && new Date(alert.expires_at) <= now
}

export default function AlertCard({
  alert,
  canOperate,
  onOpen,
}: {
  alert: AlertRecord
  /** Operators and admins may acknowledge (backend: require_operator). */
  canOperate: boolean
  onOpen: () => void
}) {
  const acknowledge = useAcknowledgeAlert()
  const toast = useToast()
  // The server's own acknowledge response counts as confirmation, so the card
  // does not flicker back to "Acknowledge" while the list refetches.
  const confirmed = acknowledge.data?.alert
  const acknowledged = Boolean(alert.acknowledged_at || confirmed?.acknowledged_at)
  const acknowledgedBy = alert.acknowledged_by ?? confirmed?.acknowledged_by ?? null

  async function handleAcknowledge() {
    try {
      await acknowledge.mutateAsync({ alertId: alert.alert_id })
      toast.success('Alert acknowledged', alertTitle(alert))
    } catch (error) {
      toast.error('Acknowledgement failed', apiErrorMessage(error))
    }
  }

  return (
    <article
      aria-labelledby={`alert-${alert.alert_id}`}
      className="relative overflow-hidden rounded border border-line bg-surface p-3 pl-4"
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-1"
        style={{ backgroundColor: severityColour(alert.severity) }}
      />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <SeverityBadge level={alert.severity} />
            <span className="rounded-sm border border-line px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider text-content-muted">
              {hazardLabel(alert.hazard)}
            </span>
            {isExpired(alert) ? (
              <span className="rounded-sm border border-line bg-surface-sunken px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider text-content-muted">
                Expired
              </span>
            ) : (
              <span className="text-micro uppercase tracking-wider text-content-subtle">{severityLabel(alert.status)}</span>
            )}
          </div>
          <h3 id={`alert-${alert.alert_id}`} className="text-sm font-semibold text-content">
            {alertTitle(alert)}
          </h3>
          {alert.reason && <p className="text-caption leading-relaxed text-content-muted">{alert.reason}</p>}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-content-subtle">
            <span className="inline-flex items-center gap-1">
              <MapPin aria-hidden="true" className="h-3 w-3" />
              {[alert.district, alert.province].filter(Boolean).join(', ') || alert.region_id}
            </span>
            <span className="inline-flex items-center gap-1">
              <Clock aria-hidden="true" className="h-3 w-3" />
              Reference {formatDay(alert.reference_date)} · first detected {formatDay(alert.first_detected)}
            </span>
            {alert.expires_at && (
              <span>
                {isExpired(alert) ? 'Expired' : 'Valid until'} {formatDay(alert.expires_at)}
              </span>
            )}
            {alert.score !== null && <span className="gv-numeric">Score {Math.round(alert.score)}/100</span>}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {acknowledged ? (
            <span className="inline-flex items-center gap-1 text-caption font-medium text-sev-ok">
              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5" />
              Acknowledged{acknowledgedBy ? ` by ${acknowledgedBy}` : ''}
            </span>
          ) : canOperate ? (
            <Button
              size="sm"
              variant={acknowledge.isError ? 'danger' : 'secondary'}
              loading={acknowledge.isPending}
              onClick={handleAcknowledge}
            >
              {acknowledge.isPending ? 'Acknowledging…' : acknowledge.isError ? 'Retry acknowledge' : 'Acknowledge'}
            </Button>
          ) : (
            <span className="text-caption text-content-subtle">Not acknowledged</span>
          )}
          <Button size="sm" variant="ghost" onClick={onOpen}>
            View details
          </Button>
        </div>
      </div>

      {acknowledge.isError && (
        <p role="alert" className={cn('mt-2 text-caption text-sev-critical')}>
          Not acknowledged: {apiErrorMessage(acknowledge.error)}
        </p>
      )}
    </article>
  )
}
