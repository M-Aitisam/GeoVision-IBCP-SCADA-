// packages/dashboard/src/components/geovision/HealthChecks.tsx
'use client'

// The live checks behind "Datasets healthy", for administrators: whether the
// database answers with its required tables, and each dataset's state with the
// reason it passed or failed. Everything comes from GET /ingestion/health,
// which runs the checks when asked; nothing here is computed or assumed.
import { RefreshCw } from 'lucide-react'

import { DatasetStateBadge } from '@/components/geovision/primitives'
import Button from '@/components/ui/Button'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useSystemHealth } from '@/hooks/useOperations'
import { formatDateTime } from '@/lib/dateRange'
import type { DatasetState } from '@/services/api/geovisionApi'
import type { SystemHealth } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

const CAUSE_LABEL: Record<string, string> = {
  not_ingested: 'Not ingested',
  source_lag: 'Waiting on source',
  ingestion_gap: 'Ingestion gap',
}

export function HealthCheckList({ health }: { health: SystemHealth }) {
  const { database, datasets } = health
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-line-subtle" aria-label="Health checks">
        <li className="flex items-start justify-between gap-3 py-2">
          <span className="min-w-0">
            <span className="block text-label font-medium">Database connection</span>
            <span className="block text-caption text-content-subtle">
              {database.detail}
              {database.latency_ms != null && ` (${database.latency_ms} ms)`}
            </span>
          </span>
          <DatasetStateBadge state={database.status} />
        </li>
        {(datasets.checks ?? []).map((c) => (
          <li key={c.dataset} className="flex items-start justify-between gap-3 py-2">
            <span className="min-w-0">
              <span className="block text-label font-medium">
                {c.dataset}
                {c.cause && (
                  <span className="ml-2 text-caption font-normal text-content-muted">
                    {CAUSE_LABEL[c.cause] ?? c.cause}
                  </span>
                )}
              </span>
              <span className="block text-caption text-content-subtle">{c.detail}</span>
              <span className="block text-caption text-content-subtle">
                Last run {c.last_run_at ? formatDateTime(c.last_run_at) : 'never'}
                {c.last_status ? ` · ${c.last_status}` : ''}
              </span>
            </span>
            <DatasetStateBadge state={c.state as DatasetState} />
          </li>
        ))}
      </ul>
      {datasets.error && <p className="text-caption text-sev-high">{datasets.error}</p>}
      <p className="text-caption text-content-subtle">
        Checked {formatDateTime(health.checked_at)}
        {datasets.total != null && ` · ${datasets.healthy} of ${datasets.total} datasets healthy`}
      </p>
    </div>
  )
}

export default function HealthChecks() {
  const health = useSystemHealth(true)
  return (
    <section aria-label="Health checks" className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-caption font-semibold uppercase tracking-wider text-content-muted">
          Checks
        </h4>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => health.refetch()}
          loading={health.isFetching}
          aria-label="Run the checks again"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Re-check
        </Button>
      </div>
      {health.isLoading ? (
        <PanelLoading rows={3} />
      ) : health.isError ? (
        <ErrorState message={apiErrorMessage(health.error)} onRetry={() => health.refetch()} />
      ) : health.data ? (
        <HealthCheckList health={health.data} />
      ) : null}
    </section>
  )
}
