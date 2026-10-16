// packages/dashboard/src/app/geovision/alerts/components/AlertDetails.tsx
'use client'

// Full record for one alert: every field the API returns, its lifecycle
// history, the district's other hazard scores, and, for operators, the legal
// lifecycle transitions.
//
// `evidence` is an open dict whose keys depend on the rule that fired, so it
// is rendered as a generic key/value list. No "threshold" or "previous value"
// field is invented when the rule did not record one.
import Link from 'next/link'
import { ArrowRight, PanelRightOpen, Siren } from 'lucide-react'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input } from '@/components/ui/Field'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useRegionHazards } from '@/hooks/useGeovision'
import { useAlertHistory, useTransitionAlert } from '@/hooks/useOperations'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { layerForHazard, links, reportTypeForHazard } from '@/lib/intelligence'
import { openEvent, openRegion } from '@/store/intelligenceDrawer'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { ALERT_TRANSITIONS, type AlertRecord } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import { alertTitle } from './AlertCard'

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-2 py-1.5 text-caption">
      <dt className="text-content-subtle">{label}</dt>
      <dd className="break-words text-content">{children}</dd>
    </div>
  )
}

function evidenceValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export default function AlertDetails({
  alert,
  canOperate,
  onClose,
}: {
  alert: AlertRecord | null
  canOperate: boolean
  onClose: () => void
}) {
  const history = useAlertHistory(alert?.alert_id ?? null)
  const hazards = useRegionHazards(alert?.region_id ?? null)
  const transition = useTransitionAlert()
  const toast = useToast()
  const [note, setNote] = useState('')

  if (!alert) return null
  const nextStates = ALERT_TRANSITIONS[alert.status] ?? []
  const evidence = Object.entries(alert.evidence ?? {})

  async function move(toStatus: string) {
    if (!alert) return
    try {
      await transition.mutateAsync({ alertId: alert.alert_id, toStatus, note: note.trim() || undefined })
      toast.success(`Alert moved to ${severityLabel(toStatus)}`, alertTitle(alert))
      setNote('')
      onClose()
    } catch (error) {
      toast.error('Status change failed', apiErrorMessage(error))
    }
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={alertTitle(alert)}
      description="Satellite-derived analytical indicator. Not an official warning."
      size="lg"
    >
      <div className="grid gap-6 md:grid-cols-2">
        <section>
          <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">Alert</h3>
          <dl className="divide-y divide-line-subtle">
            <Item label="Alert ID"><span className="font-mono">{alert.alert_id}</span></Item>
            <Item label="Type">{hazardLabel(alert.hazard)}</Item>
            <Item label="Severity"><SeverityBadge level={alert.severity} /></Item>
            <Item label="Previous severity">{alert.previous_severity ? <SeverityBadge level={alert.previous_severity} /> : '—'}</Item>
            <Item label="Status">{severityLabel(alert.status)}</Item>
            <Item label="District">{alert.region_name ?? alert.district ?? '—'} ({alert.region_id})</Item>
            <Item label="Province">{alert.province ?? '—'}</Item>
            <Item label="Trigger rule">{alert.rule_id ?? '—'}</Item>
            <Item label="Current score">{alert.score !== null ? `${Math.round(alert.score)}/100` : '—'}</Item>
            <Item label="Confidence">{alert.confidence !== null ? `${Math.round(alert.confidence * 100)}%` : '—'}</Item>
            <Item label="Reason">{alert.reason ?? '—'}</Item>
            <Item label="Occurrences">{alert.occurrence_count} (escalated {alert.escalation_count}×)</Item>
            <Item label="First detected">{formatDay(alert.first_detected)}</Item>
            <Item label="Reference date">{formatDay(alert.reference_date)}</Item>
            <Item label="Created">{formatDateTime(alert.created_at)}</Item>
            <Item label="Last updated">{formatDateTime(alert.updated_at)}</Item>
            <Item label="Expires">{formatDateTime(alert.expires_at)}</Item>
            <Item label="Acknowledged">
              {alert.acknowledged_at ? `${formatDateTime(alert.acknowledged_at)} by ${alert.acknowledged_by ?? 'unknown'}` : 'No'}
            </Item>
          </dl>
          {/* The operator's next question is almost always "what has this
              district been doing", so the answer is one click away. */}
          {/* Actionable alert (Phase 15): every step of the investigation is
              one click away, and only steps backed by data are offered — "View
              event" appears only when the engine linked one. */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {alert.event_id && (
              <Button
                size="sm"
                onClick={() => {
                  onClose()
                  openEvent(alert.event_id!)
                }}
              >
                <Siren className="h-3.5 w-3.5" aria-hidden="true" /> View event
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onClose()
                openRegion(alert.region_id)
              }}
            >
              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" /> District intelligence
            </Button>
          </div>
          <nav aria-label="This district in other modules" className="mt-3 flex flex-wrap gap-3 text-caption">
            <Link
              href={links.map(alert.region_id, layerForHazard(alert.hazard))}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              View map <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            <Link
              href={links.map(alert.region_id, 'damage')}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              View damage <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            <Link
              href={links.risk(alert.region_id, alert.hazard)}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              View risk <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            <Link
              href={links.trends(alert.region_id)}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              Trends <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
            <Link
              href={links.report(alert.region_id, reportTypeForHazard(alert.hazard))}
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              Generate report <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </nav>
        </section>

        <section className="space-y-5">
          <div>
            <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">
              Evidence recorded by the rule
            </h3>
            {evidence.length === 0 ? (
              <p className="text-caption text-content-subtle">The rule recorded no evidence values.</p>
            ) : (
              <dl className="divide-y divide-line-subtle">
                {evidence.map(([key, value]) => (
                  <Item key={key} label={key.replace(/_/g, ' ')}>
                    <span className="gv-numeric">{evidenceValue(value)}</span>
                  </Item>
                ))}
              </dl>
            )}
          </div>

          <div>
            <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">
              District hazards (latest cycle)
            </h3>
            {hazards.isLoading ? (
              <PanelLoading rows={2} />
            ) : hazards.isError ? (
              <ErrorState message={apiErrorMessage(hazards.error)} onRetry={() => hazards.refetch()} />
            ) : (hazards.data?.hazards ?? []).length === 0 ? (
              <p className="text-caption text-content-subtle">No hazard scores recorded for this district.</p>
            ) : (
              <ul className="space-y-1">
                {hazards.data!.hazards.map((h) => (
                  <li key={h.hazard} className="flex items-center justify-between gap-2 text-caption">
                    <span className="text-content-muted">{hazardLabel(h.hazard)}</span>
                    <span className="flex items-center gap-2">
                      {h.score !== null && <span className="gv-numeric text-content">{Math.round(h.score)}</span>}
                      <SeverityBadge level={h.level} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">History</h3>
            {history.isLoading ? (
              <PanelLoading rows={2} />
            ) : history.isError ? (
              <ErrorState message={apiErrorMessage(history.error)} onRetry={() => history.refetch()} />
            ) : (history.data?.history ?? []).length === 0 ? (
              <p className="text-caption text-content-subtle">No status changes recorded yet.</p>
            ) : (
              <ol className="space-y-1.5 border-l border-line pl-3">
                {history.data!.history.map((h, i) => (
                  <li key={i} className="text-caption">
                    <span className="text-content">
                      {severityLabel(h.from_status)} → {severityLabel(h.to_status)}
                    </span>
                    <span className="text-content-subtle">
                      {' '}· {formatDateTime(h.occurred_at)}{h.actor ? ` · ${h.actor}` : ''}
                    </span>
                    {h.note && <p className="text-content-muted">{h.note}</p>}
                  </li>
                ))}
              </ol>
            )}
          </div>

          {canOperate && nextStates.length > 0 && (
            <div className="space-y-2 rounded border border-line p-3">
              <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Change status</h3>
              <Field label="Note (optional)" hint="Recorded in the alert history and audit log.">
                {({ id, describedBy }) => (
                  <Input id={id} aria-describedby={describedBy} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                )}
              </Field>
              <div className="flex flex-wrap gap-1.5">
                {nextStates.map((state) => (
                  <Button
                    key={state}
                    size="sm"
                    variant={state === 'DISMISSED' ? 'outline' : 'secondary'}
                    loading={transition.isPending && transition.variables?.toStatus === state}
                    disabled={transition.isPending}
                    onClick={() => move(state)}
                  >
                    {severityLabel(state)}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </Modal>
  )
}
