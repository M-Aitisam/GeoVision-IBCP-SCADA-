// packages/dashboard/src/components/intelligence/HazardCoverage.tsx
'use client'

// Why does a hazard have no scores (and so no alerts) right now?
//
// One row per hazard: scored in the latest cycle or not, the last cycle that
// did score it, the backend's most common reason for the gap, and how old each
// satellite input is. Read from GET /intelligence/hazard-coverage — the panel
// explains the gap, it never fills it.
import { AlertTriangle, CheckCircle2, CircleSlash } from 'lucide-react'

import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useHazardCoverage } from '@/hooks/useGeovision'
import { cn } from '@/lib/cn'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { hazardLabel } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'

const DATASET_LABEL: Record<string, string> = {
  chirps: 'CHIRPS',
  mod13q1: 'MODIS',
  mod11a2: 'MODIS',
  sentinel1: 'Sentinel-1',
}

export default function HazardCoverage({ compact = false }: { compact?: boolean }) {
  const q = useHazardCoverage()
  if (q.isLoading) return <PanelLoading rows={3} />
  if (q.isError || !q.data) {
    return <ErrorState title="Unable to load hazard coverage." message={q.isError ? apiErrorMessage(q.error) : undefined} onRetry={() => q.refetch()} />
  }
  const d = q.data
  const window = d.freshness_window_days
  const notCurrent = d.hazards.filter((h) => h.scored_in_latest_cycle === 0)
  const lastSuccess = d.ingestion.last_daily_success
  const staleDays = lastSuccess ? Math.floor((Date.now() - new Date(lastSuccess).getTime()) / 86_400_000) : null

  return (
    <div className="space-y-3">
      {notCurrent.length > 0 && (
        <div role="status" className="flex gap-2.5 rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sev-watch" aria-hidden="true" />
          <p>
            {notCurrent.map((h) => hazardLabel(h.hazard)).join(', ')} could not be scored in the latest cycle
            {d.latest_cycle ? ` (${formatDay(d.latest_cycle)})` : ''}, so no alert can be raised for them. A value counts
            as current only if observed within {window} days.{' '}
            {lastSuccess
              ? `The daily satellite ingestion last succeeded ${formatDateTime(lastSuccess)}${staleDays !== null ? ` (${staleDays} days ago)` : ''}.`
              : 'The daily satellite ingestion has not recorded a success.'}
          </p>
        </div>
      )}
      <ul className={cn('grid gap-2', compact ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-5')}>
        {d.hazards.map((h) => {
          const current = h.scored_in_latest_cycle > 0
          const Icon = current ? CheckCircle2 : CircleSlash
          return (
            <li key={h.hazard} className="rounded border border-line p-2.5 text-caption">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-content">{hazardLabel(h.hazard)}</span>
                <Icon className={cn('h-3.5 w-3.5', current ? 'text-sev-ok' : 'text-content-subtle')} aria-hidden="true" />
              </div>
              <p className={cn('mt-0.5', current ? 'text-sev-ok' : 'text-content-muted')}>
                {current
                  ? `${h.scored_in_latest_cycle} of ${h.assessed_in_latest_cycle} districts scored now`
                  : h.latest_scored_cycle
                    ? `Not current · last scored ${formatDay(h.latest_scored_cycle)} (${h.scored_in_that_cycle} districts)`
                    : 'Never scored'}
              </p>
              {!current && h.unscored_reasons[0]?.reason && (
                <p className="mt-1 text-micro text-content-subtle" title={h.unscored_reasons[0].reason ?? undefined}>
                  Why: {h.unscored_reasons[0].reason}
                </p>
              )}
              {!compact && h.inputs.length > 0 && (
                <ul className="mt-1.5 space-y-0.5 text-micro text-content-subtle">
                  {h.inputs.map((i) => (
                    <li key={`${i.dataset}-${i.metric}`} className="flex justify-between gap-2">
                      <span>
                        {DATASET_LABEL[i.dataset] ?? i.dataset} {i.metric.replace(/_/g, ' ')}
                      </span>
                      <span className={cn('gv-numeric', i.age_days != null && i.age_days > window && 'text-sev-critical')}>
                        {i.latest_observation ? `${formatDay(i.latest_observation)} · ${i.age_days}d` : 'none'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
