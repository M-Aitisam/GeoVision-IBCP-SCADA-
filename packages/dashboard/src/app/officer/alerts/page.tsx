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
import { Panel } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useMarkAlertRead, useOfficerAlerts } from '@/hooks/useOfficer'
import { cn } from '@/lib/cn'
import { formatDate, levelTone } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

const HAZARD: Record<string, string> = {
  drought: 'Drought', flood: 'Flood', heat_stress: 'Heat stress', crop_stress: 'Agricultural stress',
  multi_hazard: 'Combined risk', building_damage: 'Building damage',
}

function Alerts() {
  const [state, setState] = useState<'open' | 'all'>('open')
  const alerts = useOfficerAlerts(state)
  const mark = useMarkAlertRead()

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

      {alerts.isLoading ? (
        <PanelLoading rows={5} />
      ) : alerts.isError ? (
        <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
      ) : !alerts.data?.alerts.length ? (
        <EmptyState
          icon={<BellOff className="h-5 w-5" />}
          title={state === 'open' ? 'No open alerts for your districts' : 'No alerts have been raised for your districts'}
          description="Alerts are raised only when a satellite signal persists with enough confidence. No alert is not the same as no risk."
        />
      ) : (
        <ul key={state} className="gv-swap space-y-2">
          {alerts.data.alerts.map((a) => (
            <li key={a.alert_id}
              className={cn('rounded border px-4 py-3 transition-colors duration-gv', a.read ? 'border-line bg-surface' : 'border-brand/40 bg-brand/5')}>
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
