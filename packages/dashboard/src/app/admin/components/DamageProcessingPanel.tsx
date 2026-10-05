// packages/dashboard/src/app/admin/components/DamageProcessingPanel.tsx
'use client'

// Module 9.5 — processing health for building damage, on the data-quality page.
// Numbers only; no credentials or infrastructure details are exposed.
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useDamageProcessingStatus } from '@/hooks/useGeovision'
import { formatDateTime } from '@/lib/dateRange'
import { assessmentStatusText } from '@/services/api/buildingDamageApi'
import { apiErrorMessage } from '@/utils/axios'

export default function DamageProcessingPanel() {
  const status = useDamageProcessingStatus()
  const s = status.data
  const runs = s ? Object.values(s.runs_by_status).reduce((a, b) => a + b, 0) : 0

  return (
    <Panel flush>
      <PanelHeader
        title="Building damage processing"
        subtitle="Module 9.5 runs: status, freshness, failures and missing inputs"
      />
      {status.isLoading ? (
        <PanelLoading rows={4} />
      ) : status.isError ? (
        <ErrorState title="Unable to load damage processing status." message={apiErrorMessage(status.error)} onRetry={() => status.refetch()} />
      ) : !s || runs === 0 ? (
        <EmptyState
          title="No building damage assessment has run yet."
          description={`Assessments need a Module 9.3 flood extent (${s?.assessable_flood_extents ?? 0} assessable now) and post-flood Sentinel-1 passes.`}
        />
      ) : (
        <PanelBody>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Metric
              label="Last successful run"
              value={s.last_successful?.finished_at ? formatDateTime(s.last_successful.finished_at) : null}
              hint={s.days_since_last_success != null ? `${s.days_since_last_success} day(s) ago` : 'none yet'}
            />
            <Metric label="Buildings processed" value={s.buildings_processed} />
            <Metric label="Invalid geometries" value={s.invalid_geometries} hint="dropped, not classified" />
            <Metric label="Insufficient-data buildings" value={s.insufficient_data_buildings} hint="never counted as safe" />
            <Metric label="Runs missing SAR" value={s.runs_missing_sar} />
            <Metric label="Footprints unavailable" value={s.runs_footprints_unavailable} />
            <Metric label="Assessable flood extents" value={s.assessable_flood_extents} />
            <Metric
              label="Runs by status"
              value={runs}
              hint={Object.entries(s.runs_by_status).map(([k, v]) => `${k} ${v}`).join(' · ')}
            />
          </div>
          <ul className="mt-4 divide-y divide-line-subtle text-caption">
            {s.recent.map((r) => (
              <li key={r.assessment_id} className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
                <span className="font-medium text-content">{r.district ?? r.region_id}</span>
                <span className="text-content-muted">{formatDateTime(r.started_at)}</span>
                <span className={r.status === 'ok' || r.status === 'partial' ? 'text-content' : 'text-sev-watch'}>
                  {r.status} — {assessmentStatusText(r.status, r.status_detail)}
                </span>
              </li>
            ))}
          </ul>
        </PanelBody>
      )}
    </Panel>
  )
}
