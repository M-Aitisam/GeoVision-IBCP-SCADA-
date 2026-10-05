// packages/dashboard/src/app/admin/model-performance/predictions/page.tsx
'use client'

// ML Intelligence — Predictions.
//
// Stored forecasts from gv_predictions (written by the daily batch job), across
// every model version, with the observed class once the target date has passed.
// Nothing is predicted here. A forecast from a model version other than the one
// now loaded is labelled as such: its inputs were never checked against the
// current model's feature list.
import { AlertTriangle, PanelRightOpen } from 'lucide-react'
import { useMemo, useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useHierarchy } from '@/hooks/useGeovision'
import { useAdminPredictions } from '@/hooks/useMlAdmin'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import type { PredictionQuery } from '@/services/api/mlAdminApi'
import { openRegion } from '@/store/intelligenceDrawer'
import { apiErrorMessage } from '@/utils/axios'
import { MlPage } from '../components/ml'

const SELECT =
  'h-8 rounded border border-line-strong bg-surface px-2 text-caption text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-60'

/** Classes are ordinal; drought class names double as severity levels. */
const LEVEL: Record<string, string> = {
  Normal: 'NORMAL',
  Watch: 'WATCH',
  Moderate: 'MODERATE',
  Severe: 'SEVERE',
  Extreme: 'EXTREME',
}

export default function PredictionsPage() {
  const [q, setQ] = useState<PredictionQuery>({ limit: 200 })
  const predictions = useAdminPredictions(q)
  const hierarchy = useHierarchy()
  const set = (patch: Partial<PredictionQuery>) => setQ((prev) => ({ ...prev, ...patch }))

  const districts = useMemo(() => {
    const p = hierarchy.data?.provinces.find((x) => x.province === q.province)
    return p ? p.districts.map((d) => d.district).sort() : []
  }, [hierarchy.data, q.province])

  return (
    <MlPage title="ML Intelligence · Predictions">
      {(o) => {
        const data = predictions.data
        const rows = data?.predictions ?? []
        const facets = data?.facets
        const loaded = data?.loaded_model_version ?? o.deployed.model_version ?? null
        const anyOld = rows.some((r) => !r.is_loaded_version)
        return (
          <>
            <Panel flush>
              <PanelHeader title="Filters" subtitle="Applied on the server to stored forecasts" />
              <PanelBody className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  Province
                  <select className={SELECT} value={q.province ?? ''} onChange={(e) => set({ province: e.target.value || undefined, district: undefined })}>
                    <option value="">All</option>
                    {(facets?.provinces ?? []).map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  District
                  <select className={SELECT} value={q.district ?? ''} disabled={!q.province} onChange={(e) => set({ district: e.target.value || undefined })}>
                    <option value="">{q.province ? 'All' : 'Choose a province'}</option>
                    {districts.map((d) => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  Tehsil
                  <select className={SELECT} disabled title="No tehsil boundaries exist; forecasts are per district">
                    <option>Unavailable</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  Forecast from
                  <input type="date" className={SELECT} value={q.date_from ?? ''} onChange={(e) => set({ date_from: e.target.value || undefined })} />
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  to
                  <input type="date" className={SELECT} value={q.date_to ?? ''} onChange={(e) => set({ date_to: e.target.value || undefined })} />
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  Predicted severity
                  <select className={SELECT} value={q.predicted_class ?? ''} onChange={(e) => set({ predicted_class: e.target.value || undefined })}>
                    <option value="">All</option>
                    {(facets?.classes ?? Object.keys(LEVEL)).map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-micro text-content-subtle">
                  Model version
                  <select className={SELECT} value={q.model_version ?? ''} onChange={(e) => set({ model_version: e.target.value || undefined })}>
                    <option value="">All</option>
                    {(facets?.model_versions ?? []).map((v) => (
                      <option key={v} value={v}>{v}{v === loaded ? ' (loaded)' : ''}</option>
                    ))}
                  </select>
                </label>
                <Button variant="ghost" size="sm" onClick={() => setQ({ limit: 200 })}>
                  Reset
                </Button>
              </PanelBody>
            </Panel>

            {loaded && o.predictions_by_version[loaded] === undefined && (
              <div role="status" className="flex gap-2.5 rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sev-watch" aria-hidden="true" />
                <p>
                  The loaded model <span className="font-mono">{loaded}</span> has no stored forecasts yet, so the forecast
                  map and district forecasts are empty until the daily batch job runs with it. The rows below come from a
                  previous model version and are shown for inspection only.
                </p>
              </div>
            )}

            <Panel flush>
              <PanelHeader
                title="Stored forecasts"
                subtitle={
                  data
                    ? `${data.count} shown${data.count >= data.limit ? ` (first ${data.limit})` : ''} · ${data.evaluated} with an observed outcome${
                        data.evaluated ? ` · ${data.hits} correct` : ''
                      }`
                    : undefined
                }
              />
              {predictions.isLoading ? (
                <>
                  <p className="px-4 pt-3 text-caption text-content-muted">Loading predictions…</p>
                  <PanelLoading rows={6} />
                </>
              ) : predictions.isError ? (
                <ErrorState title="Unable to load predictions." message={apiErrorMessage(predictions.error)} onRetry={() => predictions.refetch()} />
              ) : rows.length === 0 ? (
                <EmptyState title="No predictions match." description={data?.detail ?? undefined} />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-caption">
                    <caption className="sr-only">Stored drought forecasts</caption>
                    <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                      <tr>
                        {['District', 'Prediction date', 'Forecast period', 'Current', 'Predicted', 'Confidence', 'Actual', 'Error', 'Model version', 'Generated', ''].map((h) => (
                          <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-subtle">
                      {rows.map((r) => (
                        <tr key={`${r.model_version}-${r.region_id}-${r.forecast_date}`} className={r.is_loaded_version ? undefined : 'text-content-muted'}>
                          <td className="whitespace-nowrap px-3 py-1.5">
                            <span className="text-content">{r.district ?? r.region_id}</span>
                            <span className="block text-micro text-content-subtle">{r.province ?? '—'} · tehsil unavailable</span>
                          </td>
                          <td className="gv-numeric whitespace-nowrap px-3 py-1.5">{formatDay(r.prediction_date)}</td>
                          <td className="gv-numeric whitespace-nowrap px-3 py-1.5">
                            {r.horizon_days} days → {formatDay(r.forecast_date)}
                          </td>
                          <td className="px-3 py-1.5">{r.current_class ?? '—'}</td>
                          <td className="px-3 py-1.5">
                            {r.predicted_class ? <SeverityBadge level={LEVEL[r.predicted_class] ?? r.predicted_class} label={r.predicted_class} /> : '—'}
                          </td>
                          <td className="gv-numeric px-3 py-1.5 text-right">{r.confidence == null ? '—' : `${Math.round(r.confidence * 100)}%`}</td>
                          <td className="px-3 py-1.5">
                            {r.actual_class ?? <span className="text-content-subtle">Not yet observed</span>}
                          </td>
                          <td className="gv-numeric px-3 py-1.5">
                            {r.class_error == null ? '—' : r.class_error === 0 ? 'Exact' : `${r.class_error > 0 ? '+' : ''}${r.class_error} class`}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 font-mono text-micro">
                            {r.model_version}
                            {!r.is_loaded_version && <span className="ml-1 font-sans text-content-subtle">(previous)</span>}
                          </td>
                          <td className="whitespace-nowrap px-3 py-1.5 text-micro">{r.generated_at ? formatDateTime(r.generated_at) : '—'}</td>
                          <td className="px-3 py-1.5">
                            <button
                              type="button"
                              onClick={() => openRegion(r.region_id)}
                              aria-label={`District intelligence for ${r.district ?? r.region_id}`}
                              className="rounded p-1 text-content-subtle hover:bg-surface-sunken hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                            >
                              <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {anyOld && (
                <p className="px-4 py-2 text-micro text-content-subtle">
                  Greyed rows were produced by a previous model version. Error is the class distance (predicted − actual);
                  no percentage is given because the classes are labels, not quantities.
                </p>
              )}
            </Panel>
          </>
        )
      }}
    </MlPage>
  )
}
