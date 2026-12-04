// packages/dashboard/src/app/forecast/page.tsx
'use client'

// Drought forecast by district (CatBoost model, ml-pipeline).
//
// Map and table read the stored daily forecasts (/ml/predict-all). Picking a
// district asks the API to re-run the model for that district
// (/ml/predict/{id}) and shows its recent forecasts next to what actually
// happened. The model card reports the model's tested accuracy and how it
// compares with simply assuming today's class persists. That comparison is
// shown, not hidden, because operators should know how far to trust the
// forecast.
import type { FeatureCollection } from 'geojson'
import { Suspense, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'

import DistrictPredictionsMap from '@/components/forecast/DistrictPredictionsMap'
import DroughtPrediction from '@/components/forecast/DroughtPrediction'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useRegionGeometry } from '@/hooks/useGeovision'
import { useForecast, useForecastHistory, useForecastModels, useForecasts } from '@/hooks/useForecasts'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { districtName, horizonText, OUTLOOK_LABEL, outlook, pct, priorityOrder, splitRows } from '@/lib/forecast'
import { DROUGHT_CLASSES } from '@/services/api/forecastApi'
import { apiErrorMessage } from '@/utils/axios'

function Detail({ regionId }: { regionId: string | null }) {
  const detail = useForecast(regionId)
  if (!regionId) {
    return <EmptyState title="Select a district" description="Click the map, the table or pick one from the list." />
  }
  if (detail.isLoading) return <PanelLoading rows={6} />
  if (detail.isError) {
    return <ErrorState title="Unable to load this forecast." message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  }
  return detail.data ? <DroughtPrediction forecast={detail.data} /> : null
}

function History({ regionId }: { regionId: string | null }) {
  const history = useForecastHistory(regionId)
  if (!regionId) return <p className="text-caption text-content-subtle">Select a district to see its past forecasts.</p>
  if (history.isLoading) return <PanelLoading rows={4} />
  if (history.isError) return <ErrorState title="Unable to load history." message={apiErrorMessage(history.error)} />
  const rows = history.data?.history ?? []
  if (rows.length === 0) return <p className="text-caption text-content-subtle">No earlier forecasts stored.</p>
  return (
    <div className="space-y-2">
      <p className="text-caption text-content-muted">
        {history.data!.evaluated > 0
          ? `${history.data!.hits} of ${history.data!.evaluated} past forecasts matched what was observed.`
          : 'None of these forecast dates has been observed yet.'}
      </p>
      <ul className="divide-y divide-line-subtle text-caption">
        {rows.map((r) => (
          <li key={r.prediction_date} className="flex items-center justify-between gap-2 py-1.5">
            <span className="gv-numeric text-content-muted">{formatDay(r.prediction_date)}</span>
            <span className="flex items-center gap-1.5">
              <SeverityBadge level={r.class_name} />
              <span className="text-content-subtle">→</span>
              {r.actual_class_name ? <SeverityBadge level={r.actual_class_name} /> : <span className="text-content-subtle">pending</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function ModelCardPanel() {
  const models = useForecastModels()
  if (models.isLoading) return <PanelLoading rows={4} />
  if (models.isError) return <ErrorState title="Model information unavailable." message={apiErrorMessage(models.error)} />
  const { active, live_accuracy } = models.data!
  const card = active.card
  const persistence = card.metrics.test_persistence
    ? { macro: card.metrics.test_persistence.f1_macro, weighted: card.metrics.test_persistence.f1_weighted }
    : card.comparison?.persistence
      ? { macro: card.comparison.persistence.test_macro, weighted: card.comparison.persistence.test_weighted }
      : null
  // Read from the card, never written into the page: whether the model beats
  // persistence changed with the LST drift correction and can change again.
  const served = card.metrics.test_served?.f1_macro
  const gap = card.overfitting_gap_train_minus_val_f1_macro
  return (
    <div className="space-y-3 text-caption">
      <p className="text-content-muted">{card.task}.</p>
      <table className="w-full">
        <thead>
          <tr className="text-left text-micro uppercase tracking-wider text-content-subtle">
            <th className="py-1 font-semibold">Split</th>
            <th className="py-1 text-right font-semibold">Accuracy</th>
            <th className="py-1 text-right font-semibold">F1 macro</th>
            <th className="py-1 text-right font-semibold">F1 weighted</th>
          </tr>
        </thead>
        <tbody className="gv-numeric">
          {splitRows(card).map(({ label, block }) =>
            block ? (
              <tr key={label} className="border-t border-line-subtle">
                <td className="py-1 font-sans text-content-muted">{label}</td>
                <td className="py-1 text-right">{pct(block.accuracy, 1)}</td>
                <td className="py-1 text-right">{block.f1_macro?.toFixed(3) ?? '–'}</td>
                <td className="py-1 text-right">{block.f1_weighted?.toFixed(3) ?? '–'}</td>
              </tr>
            ) : null,
          )}
          {persistence && (
            <tr className="border-t border-line-subtle text-content-subtle">
              <td className="py-1 font-sans">Persistence, test</td>
              <td className="py-1 text-right">–</td>
              <td className="py-1 text-right">{persistence.macro?.toFixed(3) ?? '–'}</td>
              <td className="py-1 text-right">{persistence.weighted?.toFixed(3) ?? '–'}</td>
            </tr>
          )}
        </tbody>
      </table>
      {typeof gap === 'number' && (
        <p className="text-content-muted">
          Overfitting gap (training − validation macro F1): {gap.toFixed(3)}
          {gap <= 0.1 ? ', under the 0.10 limit.' : ', above the 0.10 limit.'}
        </p>
      )}
      {persistence?.macro != null && served != null && (
        <p className="text-content-muted">
          Test macro F1 {served.toFixed(3)} against {persistence.macro.toFixed(3)} for persistence (&ldquo;same class as
          today&rdquo;) on the same rows
          {served >= persistence.macro ? '.' : '; read forecasts alongside the current hazard state.'}
        </p>
      )}
      <p className="text-content-muted">
        Live accuracy:{' '}
        {live_accuracy.evaluated_forecasts > 0
          ? `${pct(live_accuracy.accuracy, 1)} over ${live_accuracy.evaluated_forecasts} forecasts whose date has passed.`
          : 'no forecast date has been observed yet.'}
      </p>
      <p className="text-micro text-content-subtle">
        {active.model_version} · {active.n_trees} trees · {active.features.length} inputs · exported {formatDay(active.exported_at)}
      </p>
    </div>
  )
}

function Predictions() {
  const forecasts = useForecasts()
  const models = useForecastModels()
  const geometry = useRegionGeometry()
  const params = useSearchParams()
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('region') || null)

  const rows = useMemo(() => priorityOrder(forecasts.data?.predictions ?? []), [forecasts.data])
  const byId = useMemo(() => new Map(rows.map((r) => [r.region_id, r])), [rows])
  const byName = useMemo(() => [...rows].sort((a, b) => districtName(a).localeCompare(districtName(b))), [rows])
  const data = forecasts.data
  // The deployed model's horizon; the stored rows carry it too, for when the
  // model card has not loaded.
  const horizon = horizonText(models.data?.active.horizon_days ?? rows[0]?.horizon_days)

  const select = (id: string | null) => setSelectedId(id)

  let body: React.ReactNode
  if (forecasts.isLoading) {
    body = (
      <Panel flush>
        <PanelLoading rows={8} />
      </Panel>
    )
  } else if (forecasts.isError) {
    body = (
      <Panel flush>
        <ErrorState title="Unable to load forecasts." message={apiErrorMessage(forecasts.error)} onRetry={() => forecasts.refetch()} />
      </Panel>
    )
  } else if (!data || data.count === 0) {
    body = (
      <Panel flush>
        <EmptyState
          title="No forecasts have been stored yet."
          description="The daily forecast job (ML daily forecast workflow) has not run against this database. Nothing is estimated in its place."
        />
      </Panel>
    )
  } else {
    body = (
      <>
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
          <Panel flush>
            <PanelHeader title="Forecast map" subtitle={`Drought class expected ${horizon ? `in ${horizon}` : 'at the forecast date'} · click a district`} />
            <PanelBody>
              {geometry.isError ? (
                <ErrorState title="Unable to load district boundaries." message={apiErrorMessage(geometry.error)} onRetry={() => geometry.refetch()} />
              ) : geometry.isLoading ? (
                <PanelLoading rows={6} />
              ) : (
                <DistrictPredictionsMap
                  geojson={geometry.data as unknown as FeatureCollection}
                  forecasts={byId}
                  selectedId={selectedId}
                  onSelect={select}
                />
              )}
            </PanelBody>
          </Panel>
          <Panel flush>
            <PanelHeader
              title="District forecast"
              actions={
                <label className="flex items-center gap-1.5 text-caption text-content-muted">
                  <span className="sr-only">District</span>
                  <select
                    className="max-w-[11rem] rounded border border-line bg-surface px-2 py-1 text-caption text-content"
                    value={selectedId ?? ''}
                    onChange={(e) => select(e.target.value || null)}
                  >
                    <option value="">Choose a district…</option>
                    {byName.map((r) => (
                      <option key={r.region_id} value={r.region_id}>
                        {districtName(r)}
                      </option>
                    ))}
                  </select>
                </label>
              }
            />
            <PanelBody>
              <Detail regionId={selectedId} />
            </PanelBody>
          </Panel>
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
          <Panel flush>
            <PanelHeader title="All districts" subtitle="Driest forecast first; least confident first within a class" />
            <div className="max-h-[32rem] overflow-auto">
              <table className="w-full text-caption">
                <thead className="sticky top-0 bg-surface">
                  <tr className="text-left text-micro uppercase tracking-wider text-content-subtle">
                    <th className="px-4 py-2 font-semibold">District</th>
                    <th className="px-2 py-2 font-semibold">Now</th>
                    <th className="px-2 py-2 font-semibold">{horizon ? `In ${horizon}` : 'Forecast'}</th>
                    <th className="px-2 py-2 font-semibold">Outlook</th>
                    <th className="px-2 py-2 text-right font-semibold">Confidence</th>
                    <th className="px-4 py-2 text-right font-semibold">Data as of</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.region_id}
                      onClick={() => select(r.region_id)}
                      className={cn(
                        'cursor-pointer border-t border-line-subtle hover:bg-surface-sunken',
                        selectedId === r.region_id && 'bg-surface-sunken'
                      )}
                    >
                      <td className="px-4 py-1.5">
                        <span className="text-content">{districtName(r)}</span>
                        <span className="ml-1 text-content-subtle">{r.province}</span>
                      </td>
                      <td className="px-2 py-1.5"><SeverityBadge level={r.current_class_name} /></td>
                      <td className="px-2 py-1.5"><SeverityBadge level={r.class_name} /></td>
                      <td className="px-2 py-1.5 text-content-muted">{OUTLOOK_LABEL[outlook(r)]}</td>
                      <td className="gv-numeric px-2 py-1.5 text-right">{pct(r.confidence)}</td>
                      <td className="gv-numeric px-4 py-1.5 text-right text-content-muted">{formatDay(r.data_as_of)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <div className="space-y-4">
            <Panel flush>
              <PanelHeader title="Recent forecasts" subtitle="Forecast → observed, for the selected district" />
              <PanelBody>
                <History regionId={selectedId} />
              </PanelBody>
            </Panel>
            <Panel flush>
              <PanelHeader title="Model" subtitle="CatBoost · chosen on validation, no overfitting" />
              <PanelBody>
                <ModelCardPanel />
              </PanelBody>
            </Panel>
          </div>
        </div>
      </>
    )
  }

  return (
    <AppShell title="Drought forecast">
      <div className="mx-auto max-w-shell space-y-4 px-4 py-4">
        {data && data.count > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ul className="flex flex-wrap gap-2" aria-label="Districts by forecast class">
              {DROUGHT_CLASSES.map((c) => (
                <li key={c}>
                  <SeverityBadge level={c} label={`${c} · ${data.by_class[c] ?? 0}`} />
                </li>
              ))}
            </ul>
            <p className="text-caption text-content-subtle">
              {data.count} districts · data as of {formatDay(data.data_as_of?.min)}
              {data.data_as_of && data.data_as_of.min !== data.data_as_of.max ? ` – ${formatDay(data.data_as_of.max)}` : ''} ·{' '}
              {data.model_version}
            </p>
          </div>
        )}
        {body}
        {data?.disclaimer && <p className="text-micro text-content-subtle">{data.disclaimer}</p>}
      </div>
    </AppShell>
  )
}

export default function PredictionsPage() {
  return (
    <ProtectedRoute>
      {/* useSearchParams needs a Suspense boundary in a static export. */}
      <Suspense fallback={null}>
        <Predictions />
      </Suspense>
    </ProtectedRoute>
  )
}
