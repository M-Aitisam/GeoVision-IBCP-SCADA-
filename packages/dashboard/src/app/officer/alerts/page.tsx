// packages/dashboard/src/app/officer/alerts/page.tsx
'use client'

// Alerts for the officer's districts, from the existing alert engine
// (gv_alerts). Read/unread is per officer; reading an alert does not
// acknowledge it (that remains an operator action on the alert itself).
import { useState } from 'react'
import { BellOff, CheckCheck } from 'lucide-react'
import OfficerShell from '@/components/officer/OfficerShell'
import { SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Select } from '@/components/ui/Field'
import { Panel } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useMarkAlertRead, useOfficerAlerts } from '@/hooks/useOfficer'
import { cn } from '@/lib/cn'
import { formatDate, levelTone } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

const HAZARD: Record<string, string> = {
  drought: 'Drought', flood: 'Flood', heat_stress: 'Heat stress', crop_stress: 'Agricultural stress',
  multi_hazard: 'Combined risk', building_damage: 'Building damage',
  field_incident: 'Field incident',
}

/** The card's left edge in the severity colour: red for critical, amber for watch. */
const EDGE: Record<string, string> = {
  critical: 'border-l-sev-critical',
  high: 'border-l-sev-high',
  watch: 'border-l-sev-watch',
  ok: 'border-l-sev-ok',
  unknown: 'border-l-sev-unknown',
}

function Alerts() {
  const [state, setState] = useState<'open' | 'all'>('open')
  const [hazard, setHazard] = useState('')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const alerts = useOfficerAlerts(state)
  const mark = useMarkAlertRead()
  const all = alerts.data?.alerts ?? []
  const hazards = Array.from(new Set(all.map((a) => a.hazard))).sort()
  const shown = all.filter((a) => (!hazard || a.hazard === hazard) && (!unreadOnly || !a.read))

  return (
    <Panel>
      <SectionTitle
        action={
          <div className="flex items-center gap-2">
            <div role="radiogroup" aria-label="Which alerts" className="flex rounded border border-line p-0.5">
              {(['open', 'all'] as const).map((s) => (
                <button key={s} role="radio" aria-checked={state === s} onClick={() => setState(s)}
                  className={cn('rounded-sm px-2.5 py-1 text-caption font-medium transition-colors duration-gv',
                    state === s ? 'bg-brand text-brand-fg' : 'text-content-muted hover:text-content')}>
                  {s === 'open' ? 'Open' : 'All, including resolved'}
                </button>
              ))}
            </div>
            <Button size="sm" variant="secondary" disabled={!alerts.data?.unread} loading={mark.isPending && mark.variables === 'all'} onClick={() => mark.mutate('all')}>
              <CheckCheck className="h-3.5 w-3.5" /> Mark all read
            </Button>
          </div>
        }
      >
        Alerts for my districts {alerts.data ? `(${alerts.data.unread} unread)` : ''}
      </SectionTitle>

      {all.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 text-caption">
          <label className="flex items-center gap-2">
            <span className="text-content-muted">Hazard</span>
            <Select value={hazard} onChange={(e) => setHazard(e.target.value)} className="h-8 w-auto" aria-label="Filter by hazard">
              <option value="">All hazards</option>
              {hazards.map((h) => <option key={h} value={h}>{HAZARD[h] ?? h}</option>)}
            </Select>
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />
            Unread only
          </label>
          <span className="text-content-subtle">{shown.length} of {all.length} shown · refreshes every 5 minutes</span>
        </div>
      )}

      {alerts.isLoading ? (
        <PanelLoading rows={5} />
      ) : alerts.isError ? (
        <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
      ) : all.length > 0 && shown.length === 0 ? (
        <p className="py-6 text-center text-caption text-content-subtle">No alert matches these filters.</p>
      ) : !all.length ? (
        <EmptyState
          icon={<BellOff className="h-5 w-5" />}
          title={state === 'open' ? 'No open alerts for your districts' : 'No alerts have been raised for your districts'}
          description="Alerts are raised only when a satellite signal persists with enough confidence. No alert is not the same as no risk."
        />
      ) : (
        <ul key={state} className="gv-swap space-y-2">
          {shown.map((a) => (
            <li key={a.alert_id}
              className={cn(
                'rounded border border-l-4 px-4 py-3 transition-colors duration-gv',
                a.read ? 'border-line bg-surface' : 'border-brand/40 bg-brand/5',
                EDGE[levelTone(a.severity)]
              )}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-label font-semibold">
                    {!a.read && <span className="h-2 w-2 rounded-full bg-brand" aria-label="Unread" />}
                    {HAZARD[a.hazard] ?? a.hazard}
                    <span className="font-normal text-content-muted">· {a.district ?? a.region_name ?? a.region_id}</span>
                  </p>
                  <p className="mt-0.5 text-caption text-content-subtle">
                    Reference {formatDate(a.reference_date)} · first detected {formatDate(a.first_detected)} · status {a.status.toLowerCase()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={levelTone(a.severity)}>{a.severity}</Badge>
                  {!a.read && (
                    <Button size="sm" variant="ghost" loading={mark.isPending && mark.variables === a.alert_id} onClick={() => mark.mutate(a.alert_id)}>
                      Mark read
                    </Button>
                  )}
                </div>
              </div>
              {a.reason && <p className="mt-2 text-sm text-content-muted">{a.reason}</p>}
              <button
                type="button"
                className="mt-2 text-caption font-medium text-brand hover:underline"
                aria-expanded={open === a.alert_id}
                onClick={() => setOpen(open === a.alert_id ? null : a.alert_id)}
              >
                {open === a.alert_id ? 'Hide details' : 'Details'}
              </button>
              {open === a.alert_id && (
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded bg-surface-sunken p-3 text-caption">
                  <dt className="text-content-subtle">Alert</dt><dd className="break-all">{a.alert_id}</dd>
                  <dt className="text-content-subtle">Score</dt><dd>{a.score != null ? Math.round(a.score) : 'not recorded'}</dd>
                  <dt className="text-content-subtle">Confidence</dt><dd>{a.confidence != null ? `${Math.round(a.confidence * 100)}%` : 'not recorded'}</dd>
                  {a.previous_severity && (<><dt className="text-content-subtle">Previously</dt><dd>{a.previous_severity}</dd></>)}
                  <dt className="text-content-subtle">Seen in</dt><dd>{a.occurrence_count} cycle{a.occurrence_count === 1 ? '' : 's'}{a.escalation_count ? `, escalated ${a.escalation_count}×` : ''}</dd>
                  {a.acknowledged_at && (<><dt className="text-content-subtle">Acknowledged</dt><dd>{formatDate(a.acknowledged_at, true)}{a.acknowledged_by ? ` by ${a.acknowledged_by}` : ''}</dd></>)}
                  {a.read_at && (<><dt className="text-content-subtle">You read it</dt><dd>{formatDate(a.read_at, true)}</dd></>)}
                  <dt className="text-content-subtle">Official warning</dt><dd>{a.is_official_warning ? 'Yes' : 'No: satellite-derived signal'}</dd>
                </dl>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-4 text-micro text-content-subtle">{alerts.data?.disclaimer}</p>
    </Panel>
  )
}

export default function OfficerAlertsPage() {
  return (
    <OfficerShell title="Alerts and Notifications">
      <Alerts />
    </OfficerShell>
  )
}
