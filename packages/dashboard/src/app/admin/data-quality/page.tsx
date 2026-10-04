// packages/dashboard/src/app/admin/data-quality/page.tsx
'use client'

// F7 — data quality.
//
// Reads the dataset registry the analytics cascade maintains
// (GET /intelligence/datasets) plus per-dataset lag (/intelligence/freshness)
// and the last few cascade runs (/intelligence/pipeline).
//
// Every column here is a stored measurement. `quality_score` and `coverage_pct`
// are computed by app/intelligence/quality.py during the cascade, not derived in
// the browser: a second calculation would eventually disagree with the one that
// decides whether a hazard is scorable.
//
// A dataset the registry has not measured shows "—", never 0 — "not measured"
// and "measured as zero" are different facts about ingestion health.
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import SeverityBadge from '@/components/ui/SeverityBadge'
import SortableTable from '@/components/ui/SortableTable'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useDatasetRegistry, useFreshness, usePipelineRuns } from '@/hooks/useOperations'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import type { DatasetRegistryEntry } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'
import AdminNav from '../components/AdminNav'
import DamageProcessingPanel from '../components/DamageProcessingPanel'

/** FRESH/DELAYED/STALE/UNAVAILABLE onto the one severity ramp. */
function freshnessLevel(state: string | null): string | null {
  switch ((state ?? '').toUpperCase()) {
    case 'FRESH':
      return 'NORMAL'
    case 'DELAYED':
      return 'MODERATE'
    case 'STALE':
      return 'SEVERE'
    default:
      return null
  }
}

function pct(value: number | null): string {
  return value === null || value === undefined ? '—' : `${value.toFixed(0)}%`
}

function DataQuality() {
  const { user } = useAuth()
  const registry = useDatasetRegistry()
  const freshness = useFreshness()
  const pipeline = usePipelineRuns(5)

  const datasets = registry.data?.datasets ?? []
  const lagByDataset = new Map(
    (freshness.data?.datasets ?? []).map((d) => [d.dataset_id, d])
  )

  const measured = datasets.filter((d) => d.quality_score !== null)
  const meanQuality = measured.length
    ? measured.reduce((sum, d) => sum + (d.quality_score ?? 0), 0) / measured.length
    : null
  const totalRecords = datasets.reduce((sum, d) => sum + (d.record_count ?? 0), 0)
  const failures = datasets.reduce((sum, d) => sum + (d.failure_count ?? 0), 0)
  const stale = datasets.filter(
    (d) => (d.freshness_state ?? '').toUpperCase() === 'STALE'
  ).length

  return (
    <AppShell title="Data quality">
      <PageBody>
        <AdminNav role={user?.role} />

        <Panel flush>
          <PanelHeader
            title="Ingestion health"
            subtitle={`Measured by the analytics cascade${
              freshness.data ? ` · as of ${formatDay(freshness.data.as_of)}` : ''
            }`}
          />
          <PanelBody>
            <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-5">
              <Metric label="Datasets" value={datasets.length || null} />
              <Metric
                label="Observations stored"
                value={registry.data ? totalRecords : null}
              />
              <Metric
                label="Mean quality"
                value={meanQuality === null ? null : Number(meanQuality.toFixed(2))}
                hint={
                  measured.length < datasets.length
                    ? `${measured.length} of ${datasets.length} datasets scored`
                    : undefined
                }
              />
              <Metric
                label="Stale datasets"
                value={registry.data ? stale : null}
                higherIsBetter={false}
              />
              <Metric
                label="Ingestion failures"
                value={registry.data ? failures : null}
                higherIsBetter={false}
              />
            </div>
            {freshness.data && (
              <p className="mt-3 flex items-center gap-2 text-caption text-content-muted">
                Overall freshness{' '}
                <SeverityBadge
                  level={freshnessLevel(freshness.data.overall)}
                  label={freshness.data.overall}
                />
              </p>
            )}
          </PanelBody>
        </Panel>

        <Panel flush>
          <PanelHeader
            title="Per dataset"
            subtitle="Coverage, quality and freshness from gv_dataset_registry"
          />
          {registry.isLoading ? (
            <PanelLoading rows={5} />
          ) : registry.isError ? (
            <ErrorState
              title="Unable to load the dataset registry."
              message={apiErrorMessage(registry.error)}
              onRetry={() => registry.refetch()}
            />
          ) : datasets.length === 0 ? (
            <EmptyState
              title="The dataset registry is empty."
              description="It is populated by the registry_sync stage of the analytics cycle. Run a cycle from the Administration overview."
            />
          ) : (
            <SortableTable
              rows={datasets}
              rowKey={(d) => d.dataset_id}
              caption="Dataset coverage and quality"
              initialSort={{ key: 'dataset', direction: 'asc' }}
              pageSize={25}
              columns={[
                {
                  key: 'dataset',
                  header: 'Dataset',
                  render: (d: DatasetRegistryEntry) => (
                    <span className="font-medium">
                      {d.name ?? d.dataset_id}
                      <span className="block text-micro text-content-subtle">
                        {d.satellite ?? d.provider ?? d.gee_collection ?? ''}
                      </span>
                    </span>
                  ),
                  sortValue: (d) => d.dataset_id,
                },
                {
                  key: 'freshness',
                  header: 'Freshness',
                  render: (d) => (
                    <>
                      <SeverityBadge
                        level={freshnessLevel(d.freshness_state)}
                        label={d.freshness_state ?? 'Not measured'}
                      />
                      {d.lag_days !== null && (
                        <span className="block text-micro text-content-subtle">
                          {d.lag_days} day(s) behind source
                        </span>
                      )}
                    </>
                  ),
                  sortValue: (d) => d.lag_days,
                },
                {
                  key: 'records',
                  header: 'Observations',
                  align: 'right',
                  render: (d) =>
                    d.record_count === null ? '—' : d.record_count.toLocaleString('en-US'),
                  sortValue: (d) => d.record_count,
                },
                {
                  key: 'regions',
                  header: 'Regions',
                  align: 'right',
                  render: (d) => d.region_count ?? '—',
                  sortValue: (d) => d.region_count,
                },
                {
                  key: 'coverage',
                  header: 'Coverage',
                  align: 'right',
                  render: (d) => pct(d.coverage_pct),
                  sortValue: (d) => d.coverage_pct,
                },
                {
                  key: 'quality',
                  header: 'Quality',
                  align: 'right',
                  render: (d) =>
                    d.quality_score === null ? '—' : d.quality_score.toFixed(2),
                  sortValue: (d) => d.quality_score,
                },
                {
                  key: 'window',
                  header: 'Observation window',
                  render: (d) =>
                    d.earliest_observation || d.latest_observation
                      ? `${formatDay(d.earliest_observation)} – ${formatDay(d.latest_observation)}`
                      : '—',
                  sortValue: (d) => d.latest_observation,
                },
                {
                  key: 'ingested',
                  header: 'Last success',
                  render: (d) => formatDateTime(d.last_successful_ingestion),
                  sortValue: (d) => d.last_successful_ingestion,
                },
                {
                  key: 'failures',
                  header: 'Failures',
                  align: 'right',
                  render: (d) => (
                    <>
                      {d.failure_count ?? 0}
                      {d.last_error && (
                        <span className="block max-w-[18rem] truncate text-micro text-sev-critical" title={d.last_error}>
                          {d.last_error}
                        </span>
                      )}
                    </>
                  ),
                  sortValue: (d) => d.failure_count,
                },
              ]}
            />
          )}
        </Panel>

        <Panel flush>
          <PanelHeader
            title="Recent analytics cycles"
            subtitle="Stages the orchestrator actually recorded, newest first"
          />
          {pipeline.isLoading ? (
            <PanelLoading rows={4} />
          ) : pipeline.isError ? (
            <ErrorState
              message={apiErrorMessage(pipeline.error)}
              onRetry={() => pipeline.refetch()}
            />
          ) : (pipeline.data?.runs.length ?? 0) === 0 ? (
            <EmptyState
              title="No cycle has run yet."
              description="Stage rows appear here once the analytics cascade has executed."
            />
          ) : (
            <PanelBody className="space-y-3">
              {pipeline.data!.runs.map((run) => (
                <div key={run.run_id} className="rounded border border-line-subtle p-3">
                  <p className="flex flex-wrap items-baseline gap-2 text-caption">
                    <span className="gv-numeric font-medium text-content">{run.run_id}</span>
                    <SeverityBadge
                      level={
                        run.status === 'success'
                          ? 'NORMAL'
                          : run.status === 'partial'
                            ? 'MODERATE'
                            : 'SEVERE'
                      }
                      label={run.status}
                    />
                  </p>
                  <ul className="mt-2 flex flex-wrap gap-1.5">
                    {run.stages.map((stage) => (
                      <li
                        key={stage.stage}
                        title={
                          stage.error ??
                          `${stage.records_in} in, ${stage.records_out} out, ${stage.duration_ms ?? 0}ms`
                        }
                        className={`rounded-sm border px-1.5 py-0.5 text-micro ${
                          stage.status === 'success'
                            ? 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok'
                            : stage.status === 'partial'
                              ? 'border-sev-watch/30 bg-sev-watch-soft text-sev-watch'
                              : stage.status === 'skipped'
                                ? 'border-line bg-surface-sunken text-content-subtle'
                                : 'border-sev-critical/30 bg-sev-critical-soft text-sev-critical'
                        }`}
                      >
                        {stage.stage}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </PanelBody>
          )}
        </Panel>

        <DamageProcessingPanel />
      </PageBody>
    </AppShell>
  )
}

export default function DataQualityPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <DataQuality />
    </ProtectedRoute>
  )
}
