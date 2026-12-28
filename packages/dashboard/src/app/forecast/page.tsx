// packages/dashboard/src/app/forecast/page.tsx
'use client'

// Drought forecast by district (CatBoost model, ml-pipeline).
//
// The table reads the stored daily forecasts (/ml/predict-all). Picking a
// district asks the API to re-run the model for that district
// (/ml/predict/{id}) and shows its recent forecasts next to what actually
// happened. The model card reports the model's tested accuracy and how it
// compares with simply assuming today's class persists. That comparison is
// shown, not hidden, because operators should know how far to trust the
// forecast.
import { AlertTriangle } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'

import DroughtPrediction from '@/components/forecast/DroughtPrediction'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import PageHeader from '@/components/shell/PageHeader'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import SeverityBadge from '@/components/ui/SeverityBadge'
import SortableTable, { TableSkeleton, type Column } from '@/components/ui/SortableTable'
import { EmptyState, ErrorState, PanelLoading, Skeleton } from '@/components/ui/States'
import { useForecast, useForecastHistory, useForecastModels, useForecasts } from '@/hooks/useForecasts'
import { useDebounce } from '@/hooks/useDebounce'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { classIndex, districtName, filterForecasts, horizonText, outlook, OUTLOOK_LABEL, pct, type Outlook, priorityOrder, splitRows } from '@/lib/forecast'
import { DROUGHT_CLASSES, type ForecastSummary } from '@/services/api/forecastApi'
import { apiErrorMessage } from '@/utils/axios'

function Detail({ regionId }: { regionId: string | null }) {
  const detail = useForecast(regionId)
  if (!regionId) {
    return <EmptyState title="Select a district" description="Click a row in the table." />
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

const score = (v: number | null | undefined) => (v === null || v === undefined ? '–' : Math.round(v))

function columnsFor(horizon: string | null, open: (regionId: string) => void): Column<ForecastSummary>[] {
  return [
    {
      key: 'district',
      header: 'District',
      render: (r) => (
        <>
          <button type="button" onClick={() => open(r.region_id)} className="block text-left font-medium hover:text-brand hover:underline">{districtName(r)}</button>
          <span className="text-caption text-content-subtle">{r.province}</span>
        </>
      ),
      sortValue: districtName,
    },
    { key: 'now', header: 'Current class', render: (r) => <SeverityBadge level={r.current_class_name} />, sortValue: (r) => classIndex(r.current_class_name), csv: (r) => r.current_class_name },
    { key: 'forecast', header: horizon ? `Forecast class (${horizon})` : 'Forecast class', render: (r) => <SeverityBadge level={r.class_name} />, sortValue: (r) => classIndex(r.class_name), csv: (r) => r.class_name },
    {
      key: 'change', header: 'Change', render: (r) => <span className={cn('font-medium', OUTLOOK_STYLE[outlook(r)])}>{OUTLOOK_LABEL[outlook(r)]}</span>,
      sortValue: (r) => { const a = classIndex(r.current_class_name), b = classIndex(r.class_name); return a === null || b === null ? null : b - a },
      csv: (r) => OUTLOOK_LABEL[outlook(r)],
    },
    { key: 'confidence', header: 'Confidence', align: 'right', render: (r) => pct(r.confidence), sortValue: (r) => r.confidence },
    { key: 'score', header: 'Drought score', align: 'right', render: (r) => score(r.current_score), sortValue: (r) => r.current_score },
  ]
}

const OUTLOOK_STYLE: Record<Outlook, string> = {
  worsening: 'text-sev-critical', improving: 'text-sev-ok', stable: 'text-content-muted', unknown: 'text-content-muted',
}

/** What the districts in the table add up to; it follows the filters. */
function Summary({ rows }: { rows: ForecastSummary[] }) {
  const confidences = rows.flatMap((r) => r.confidence ?? [])
  const scores = rows.flatMap((r) => r.current_score ?? [])
  const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null)
  const moving = (o: Outlook) => rows.filter((r) => outlook(r) === o).length
  const facts: [string, string | number, string?][] = [
    ['Districts shown', rows.length],
    ['Getting worse', moving('worsening'), 'text-sev-critical'],
    ['Improving', moving('improving'), 'text-sev-ok'],
    ['Average confidence', pct(mean(confidences))],
    ['Average drought score', score(mean(scores))],
  ]
  return (
    <dl aria-label="Summary" className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line-subtle shadow-sm sm:grid-cols-3 lg:grid-cols-5">
      {facts.map(([label, value, tone]) => (
        <div key={label} className="bg-surface px-5 py-4">
          <dt className="text-caption text-content-muted">{label}</dt>
          <dd className={cn('gv-numeric mt-1 text-xl font-semibold text-content', value !== 0 && tone)}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Predictions() {
  const forecasts = useForecasts()
  const models = useForecastModels()
  const params = useSearchParams()
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('region') || null)
  const [query, setQuery] = useState('')
  const [level, setLevel] = useState('')
  const [province, setProvince] = useState('')
  const [showModel, setShowModel] = useState(false)
  const search = useDebounce(query)

  const rows = useMemo(() => priorityOrder(forecasts.data?.predictions ?? []), [forecasts.data])
  const provinces = useMemo(() => Array.from(new Set(rows.flatMap((r) => r.province ?? []))).sort(), [rows])
  const shown = useMemo(() => filterForecasts(rows, { search, level, province }), [rows, search, level, province])
  const data = forecasts.data
  // The deployed model's horizon; the stored rows carry it too, for when the
  // model card has not loaded.
  const horizon = horizonText(models.data?.active.horizon_days ?? rows[0]?.horizon_days)
  const columns = useMemo(() => columnsFor(horizon, setSelectedId), [horizon])
  const latest = rows.reduce((max, r) => (r.prediction_date > max ? r.prediction_date : max), '')
  const outdated = latest !== '' && latest < new Date().toISOString().slice(0, 10)

  const testF1 = models.data?.active.card.metrics.test_served?.f1_macro

  let body: React.ReactNode
  if (forecasts.isLoading) {
    body = (
      <>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          {DROUGHT_CLASSES.map((c) => <Skeleton key={c} className="h-28 rounded-lg" />)}
        </div>
        <Panel flush><TableSkeleton /></Panel>
      </>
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
        {outdated && (
          <div role="note" className="flex gap-2 rounded border border-sev-watch/30 bg-sev-watch-soft px-3 py-2 text-sm text-content">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-sev-watch" aria-hidden="true" />
            <span>
              Out of date: the newest forecast is for {formatDay(latest)}.
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5" role="group" aria-label="Districts by forecast class">
          {DROUGHT_CLASSES.map((c) => (
            <button
              key={c}
              type="button"
              aria-pressed={level === c}
              onClick={() => setLevel(level === c ? '' : c)}
              className={cn(
                'rounded-lg border bg-surface p-4 text-left shadow-sm transition-colors duration-gv hover:border-line-strong',
                level === c ? 'border-brand ring-1 ring-brand' : 'border-line'
              )}
            >
              <span className="gv-numeric block text-[36px] font-bold leading-none text-content">{data.by_class[c] ?? 0}</span>
              <span className="mt-3 flex items-center justify-between gap-2">
                <SeverityBadge level={c} />
                <span className="gv-numeric text-caption text-content-muted">{pct((data.by_class[c] ?? 0) / rows.length)}</span>
              </span>
            </button>
          ))}
        </div>

        <Summary rows={shown} />

          <Panel flush>
            <PanelHeader
              title="All districts"
              subtitle={`${shown.length} of ${rows.length} shown · score 0 driest, 100 healthiest`}
            />
            <div className="grid gap-3 border-b border-line-subtle px-5 py-4 sm:grid-cols-3">
              <Field label="District">
                {({ id }) => <Input id={id} type="search" value={query} placeholder="Search by name" onChange={(e) => setQuery(e.target.value)} />}
              </Field>
              <Field label="Forecast class">
                {({ id }) => (
                  <Select id={id} value={level} onChange={(e) => setLevel(e.target.value)}>
                    <option value="">Any class</option>
                    {DROUGHT_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Province">
                {({ id }) => (
                  <Select id={id} value={province} onChange={(e) => setProvince(e.target.value)}>
                    <option value="">Any province</option>
                    {provinces.map((p) => <option key={p} value={p}>{p}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            <SortableTable
              rows={shown}
              columns={columns}
              rowKey={(r) => r.region_id}
              onRowClick={(r) => setSelectedId(r.region_id)}
              csvName="drought-forecast"
              caption="Drought forecast by district"
              empty={<EmptyState title="No district matches" description="Change or clear the filters above." />}
            />
          </Panel>

        <Modal
          open={selectedId !== null}
          onOpenChange={(open) => !open && setSelectedId(null)}
          title="District forecast"
        >
          <div className="space-y-5">
            <Detail regionId={selectedId} />
            <section>
              <h3 className="mb-2 text-sm font-semibold text-content">Past forecasts</h3>
              <History regionId={selectedId} />
            </section>
          </div>
        </Modal>
        <Modal open={showModel} onOpenChange={setShowModel} title="Forecast model">
          <ModelCardPanel />
        </Modal>
      </>
    )
  }

  return (
    <AppShell>
      <PageBody>
        <PageHeader
          title="Drought forecast"
          description={
            <>
              {horizon ? `${horizon} ahead` : 'By district'}
              {data?.data_as_of && ` · data up to ${formatDay(data.data_as_of.max)}`}
              {testF1 != null && ` · model test F1 ${testF1.toFixed(3)} out of 1`}
            </>
          }
          actions={<Button variant="secondary" onClick={() => setShowModel(true)}>Model details</Button>}
        />
        {body}
        {data?.disclaimer && <p className="text-caption text-content-subtle">{data.disclaimer}</p>}
      </PageBody>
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
