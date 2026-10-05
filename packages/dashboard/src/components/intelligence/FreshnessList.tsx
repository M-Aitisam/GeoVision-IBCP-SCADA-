// packages/dashboard/src/components/intelligence/FreshnessList.tsx
'use client'

// Phase 17 — per-dataset freshness: last observation, last ingestion, age and
// next expected update. Two existing endpoints, joined on dataset_id:
// /intelligence/freshness (state, lag, next expected) and /intelligence/datasets
// (last successful ingestion). Nothing is shown that neither returned; the next
// update appears only when the backend states one.
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDataFreshness } from '@/hooks/useGeovision'
import { useDatasetRegistry } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { ageLabel } from '@/lib/intelligence'
import { apiErrorMessage } from '@/utils/axios'

const STATE_TONE: Record<string, string> = {
  FRESH: 'bg-sev-ok',
  STALE: 'bg-sev-watch',
  LAGGING: 'bg-sev-watch',
  DELAYED: 'bg-sev-watch',
  MISSING: 'bg-sev-critical',
  FAILED: 'bg-sev-critical',
}

export default function FreshnessList({ compact = false }: { compact?: boolean }) {
  const freshness = useDataFreshness()
  const registry = useDatasetRegistry()

  if (freshness.isLoading) return <PanelLoading rows={compact ? 3 : 5} />
  if (freshness.isError) {
    return (
      <ErrorState
        title="Unable to load data freshness."
        message={apiErrorMessage(freshness.error)}
        onRetry={() => freshness.refetch()}
      />
    )
  }
  const datasets = freshness.data?.datasets ?? []
  if (datasets.length === 0) {
    return <p className="text-caption text-content-subtle">No datasets are registered with the freshness monitor.</p>
  }
  const reg = new Map((registry.data?.datasets ?? []).map((d) => [d.dataset_id, d]))

  return (
    <ul className={cn('divide-y divide-line-subtle', compact && 'text-caption')}>
      {datasets.map((d) => {
        const r = reg.get(d.dataset_id)
        const observedAge = ageLabel(d.latest_observation)
        const ingested = r?.last_successful_ingestion ?? null
        return (
          <li key={d.dataset_id} className="flex items-start justify-between gap-3 py-1.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={cn('h-1.5 w-1.5 shrink-0 rounded-full', STATE_TONE[d.state?.toUpperCase()] ?? 'bg-line-strong')}
                />
                <span className="truncate text-label font-medium text-content">{r?.name ?? d.dataset_id}</span>
                {/* Products of one satellite share a name (MODIS NDVI and LST), so the id disambiguates. */}
                {r?.name && <span className="truncate text-micro text-content-subtle">{d.dataset_id}</span>}
                <span className="text-micro uppercase tracking-wider text-content-subtle">{d.state}</span>
              </div>
              {!compact && d.detail && <p className="truncate text-micro text-content-subtle">{d.detail}</p>}
            </div>
            <div className="shrink-0 text-right text-micro text-content-subtle">
              <span className="gv-numeric block text-caption text-content">
                {d.latest_observation ? `Observed ${observedAge ?? formatDay(d.latest_observation)}` : 'No observation'}
              </span>
              {ingested && <span className="gv-numeric block">ingested {ageLabel(ingested) ?? formatDay(ingested)}</span>}
              {!compact && d.next_expected_update && (
                <span className="gv-numeric block">next expected {formatDay(d.next_expected_update)}</span>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
