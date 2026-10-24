// packages/dashboard/src/app/admin/model-performance/components/ml.tsx
'use client'

// Shared pieces of the ML Intelligence pages.
//
// Three models are shown side by side, never conflated:
//   * the DEPLOYED CatBoost (trained on 2016–2022 history), which serves the
//     API's forecasts;
//   * the two CANDIDATES from the latest training run — XGBoost with the
//     specification parameters (200 / 6 / 0.05) and CatBoost — trained on a
//     chronological 75 / 10 / 15 split of the stored 2024–2026 observations.
// Every comparison uses the same held-out test rows. Target benchmarks are
// labelled TARGET and compared only with measured values.
import { ChevronDown, Info } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { ML_ITEMS } from '@/components/shell/navigation'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useMlOverview } from '@/hooks/useMlAdmin'
import { cn } from '@/lib/cn'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { bestOnTest, splitPercents, type ModelKey, type ModelView } from '@/lib/mlModels'
import type { ClassMetrics, MlOverview, ModelStatus } from '@/services/api/mlAdminApi'
import { apiErrorMessage } from '@/utils/axios'
import AdminNav from '../../components/AdminNav'

export const NA = 'Not available'

/** A ratio as 0.000; null → null so callers choose the wording. */
export function fx(v: number | null | undefined, digits = 3): string | null {
  return v === null || v === undefined || Number.isNaN(v) ? null : v.toFixed(digits)
}

export function count(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : v.toLocaleString('en-US')
}

export function Value({ v, fallback = NA }: { v: ReactNode | null | undefined; fallback?: string }) {
  return v === null || v === undefined || v === '' ? (
    <span className="font-normal text-content-subtle">{fallback}</span>
  ) : (
    <>{v}</>
  )
}

const STATUS_STYLE: Record<string, { label: string; dot: string }> = {
  TRAINED: { label: 'Trained', dot: 'bg-sev-ok' },
  ACTIVE: { label: 'Active', dot: 'bg-sev-ok' },
  CANDIDATE: { label: 'Candidate', dot: 'bg-brand' },
  COMPLETED: { label: 'Completed', dot: 'bg-sev-ok' },
  TRAINING: { label: 'Training', dot: 'bg-brand' },
  QUEUED: { label: 'Queued', dot: 'bg-brand' },
  EVALUATING: { label: 'Evaluating', dot: 'bg-brand' },
  NOT_TRAINED: { label: 'Not trained', dot: 'bg-line-strong' },
  NOT_STARTED: { label: 'Not started', dot: 'bg-line-strong' },
  PREVIOUS: { label: 'Previous', dot: 'bg-line-strong' },
  EXPERIMENTAL: { label: 'Experimental', dot: 'bg-sev-watch' },
  FAILED: { label: 'Failed', dot: 'bg-sev-critical' },
  UNKNOWN: { label: 'Unknown', dot: 'bg-line-strong' },
}

export function StatusPill({ status }: { status: ModelStatus | string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.UNKNOWN
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-sm border border-line px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider text-content">
      <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', s.dot)} />
      {s.label}
    </span>
  )
}

function MlNav() {
  const pathname = usePathname() ?? ''
  const here = pathname.replace(/\/$/, '')
  return (
    <nav aria-label="ML Intelligence sections" className="-mx-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 px-1">
        {ML_ITEMS.map((item) => {
          const active = here === item.href
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-2.5 py-1.5 text-caption transition-colors duration-gv ease-gv focus:outline-none focus-visible:ring-2 focus-visible:ring-brand',
                  active
                    ? 'border-brand font-semibold text-content'
                    : 'border-transparent text-content-muted hover:text-content'
                )}
              >
                <item.icon className="h-3.5 w-3.5" aria-hidden="true" />
                {item.name}
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/**
 * Frame for every ML page: access check, admin + ML tab strips, and the shared
 * overview query with its loading and error states.
 */
export function MlPage({
  title,
  children,
}: {
  title: string
  children: (overview: MlOverview) => ReactNode
}) {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <MlPageInner title={title}>{children}</MlPageInner>
    </ProtectedRoute>
  )
}

function MlPageInner({ title, children }: { title: string; children: (o: MlOverview) => ReactNode }) {
  const { user } = useAuth()
  const overview = useMlOverview()
  return (
    <AppShell title={title}>
      <PageBody>
        <AdminNav role={user?.role} />
        <div className="border-b border-line">
          <MlNav />
        </div>
        {overview.isLoading ? (
          <Panel flush>
            <p className="px-4 pt-4 text-sm text-content-muted">Loading model intelligence…</p>
            <PanelLoading rows={6} />
          </Panel>
        ) : overview.isError || !overview.data ? (
          <Panel flush>
            <ErrorState
              title="Unable to load model intelligence."
              message={overview.isError ? apiErrorMessage(overview.error) : undefined}
              onRetry={() => overview.refetch()}
            />
          </Panel>
        ) : (
          children(overview.data)
        )}
      </PageBody>
    </AppShell>
  )
}

/** The brief's empty state, for a page whose model has no artifact. */
export function NotTrained({ what = 'evaluation results' }: { what?: string }) {
  return (
    <EmptyState
      title="Model not trained"
      description={`No trained model artifact or ${what} are currently available. Once the training pipeline produces a valid model artifact, evaluation metrics and predictions will appear here.`}
    />
  )
}

/** Small label/value cell for the status strip. */
function StatusCell({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{label}</div>
      <div className="gv-numeric mt-0.5 truncate text-sm font-semibold text-content">{children}</div>
      {hint && <div className="truncate text-micro text-content-subtle">{hint}</div>}
    </div>
  )
}

/** The summary strip: what serves forecasts, how well, and on what data. */
export function ModelStatusCard({ o, views }: { o: MlOverview; views: ModelView[] }) {
  const d = o.deployed
  const deployed = views.find((v) => v.role === 'deployed')
  const test = deployed?.current.test
  const asOf = d.model_version ? o.predictions_by_version[d.model_version] : undefined
  return (
    <Panel flush>
      <PanelHeader
        title="Model status"
        subtitle={
          d.status === 'TRAINED'
            ? `Serving drought forecasts${d.horizon_days ? ` ${d.horizon_days} days ahead` : ''} · ${d.model}`
            : 'Drought forecast model'
        }
        actions={<StatusPill status={d.status} />}
      />
      <PanelBody>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6">
          <StatusCell label="Serving version">
            <span title={d.model_version ?? undefined}><Value v={d.model_version} /></span>
          </StatusCell>
          <StatusCell label="Exported">
            <Value v={d.exported_at ? formatDateTime(d.exported_at) : null} />
          </StatusCell>
          <StatusCell label="Test accuracy" hint="current test split">
            <Value v={fx(test?.accuracy)} fallback="N/A" />
          </StatusCell>
          <StatusCell label="Test F1 macro" hint="current test split">
            <Value v={fx(test?.f1_macro)} fallback="N/A" />
          </StatusCell>
          <StatusCell label="Forecasts stored" hint="one per district">
            <Value v={asOf ? asOf.forecasts.toLocaleString('en-US') : null} fallback="0" />
          </StatusCell>
          <StatusCell label="Forecast for" hint="latest target date">
            <Value v={asOf?.last_target_date ? formatDay(asOf.last_target_date) : null} />
          </StatusCell>
        </div>
      </PanelBody>
    </Panel>
  )
}

/** TARGET vs ACTUAL per model, on the same test rows. Never one presented as the other. */
export function TargetVsActual({ o, views }: { o: MlOverview; views: ModelView[] }) {
  const f1Target = o.specification.benchmarks.f1_min
  const r2Target = o.specification.benchmarks.r2_min
  return (
    <Panel flush>
      <PanelHeader title="Target benchmarks vs actual results" subtitle="Targets from the project scope; actuals measured on the current test split" />
      <div className="overflow-x-auto">
        <table className="w-full text-caption">
          <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-medium">Model</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">F1 macro · target ≥ {f1Target.toFixed(2)}</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">R² · target &gt; {r2Target.toFixed(2)}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {views.map((v) => {
              const f1 = v.current.test?.f1_macro
              return (
                <tr key={v.key}>
                  <th scope="row" className="px-4 py-2 text-left font-medium text-content">{v.label}</th>
                  <td className="px-4 py-2">
                    <span className="gv-numeric text-content">{fx(f1) ?? NA}</span>{' '}
                    {f1 == null ? null : f1 >= f1Target ? (
                      <span className="font-semibold text-sev-ok">· Met</span>
                    ) : (
                      <span className="font-semibold text-sev-critical">· Not met</span>
                    )}
                  </td>
                  <td className="px-4 py-2 text-content-subtle">Not applicable — classifier (no continuous output)</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}

/** Phase 8 — metric definitions, folded away so they do not clutter the page. */
export function MetricDefinitions() {
  const defs: Array<[string, string]> = [
    ['Accuracy', 'Share of forecasts whose class matches the observed class.'],
    ['Precision', 'Of the forecasts naming a class, the share that were that class. Macro = unweighted mean over classes.'],
    ['Recall', 'Of the days that were a class, the share the model named. Macro = unweighted mean over classes.'],
    ['F1 score', 'Harmonic mean of precision and recall. Macro treats rare drought classes as equal to common ones; weighted follows class frequency.'],
    ['ROC-AUC', 'How well predicted probabilities rank the true class above others (0.5 = chance, 1 = perfect).'],
    ['Log-loss', 'Penalty for confident wrong probabilities; lower is better.'],
    ['R²', 'Coefficient of determination: share of variance in a continuous target explained by the model.'],
    ['MAE', 'Mean absolute prediction error of a continuous target.'],
    ['MSE', 'Mean squared prediction error of a continuous target.'],
    ['RMSE', 'Root mean squared prediction error, in the target’s units.'],
    ['RE', 'Relative error: absolute error divided by the true value.'],
    ['RSE', 'Relative squared error: squared error relative to a mean-only predictor.'],
  ]
  return (
    <details className="group rounded border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-caption font-medium text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand">
        <Info className="h-3.5 w-3.5 text-content-subtle" aria-hidden="true" />
        Metric definitions
        <ChevronDown className="ml-auto h-3.5 w-3.5 text-content-subtle transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <dl className="grid gap-x-6 gap-y-2 border-t border-line-subtle px-4 py-3 text-caption sm:grid-cols-2">
        {defs.map(([k, v]) => (
          <div key={k}>
            <dt className="font-semibold text-content">{k}</dt>
            <dd className="text-content-muted">{v}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

/** Phase 21 — the data flow, each stage with its actual state. */
export function DataFlow({ o, views }: { o: MlOverview; views: ModelView[] }) {
  const r = o.training_report
  const steps: Array<{ name: string; state: string; ok: boolean | null }> = [
    { name: 'Satellite observations', state: r ? `${count(r.data.observations)} stored rows · ${r.data.districts} districts` : 'MODIS, CHIRPS, Sentinel', ok: true },
    { name: 'Feature engineering', state: r ? `${r.data.features} features: lags, rolling means, anomalies, SPI-3, climatology` : NA, ok: Boolean(r) },
    { name: 'Label', state: r ? `drought class ${r.data.horizon_days} days ahead` : NA, ok: Boolean(r) },
    { name: 'Chronological split', state: r ? '75% train · 10% validation · 15% test' : NA, ok: Boolean(r) },
    { name: 'Training', state: views.filter((v) => v.role === 'candidate').map((v) => v.label.replace(' (new)', '')).join(' + ') || NA, ok: Boolean(r?.models.length) },
    { name: 'Evaluation', state: 'all models on the same test rows', ok: Boolean(r?.deployed_on_same_split) },
    { name: 'Deployed artifact', state: o.deployed.model_version ?? NA, ok: o.deployed.status === 'TRAINED' },
    { name: '2-week forecasts', state: `${views.reduce((a, v) => a + (v.forecasts ?? 0), 0)} stored (${views.length} models)`, ok: views.some((v) => (v.forecasts ?? 0) > 0) },
    { name: 'Dashboard', state: 'Forecast page, district drawer — beside the current hazard scores', ok: true },
  ]
  return (
    <Panel flush>
      <PanelHeader title="Model data flow" subtitle="Each stage with its state in this deployment" />
      <PanelBody>
        <ol className="flex flex-wrap items-stretch gap-2">
          {steps.map((s, i) => (
            <li key={s.name} className="flex min-w-[11rem] flex-1 items-start gap-2 rounded border border-line p-2.5">
              <span className="gv-numeric flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-micro text-content-muted">{i + 1}</span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-caption font-medium text-content">
                  <span aria-hidden="true" className={cn('h-1.5 w-1.5 rounded-full', s.ok === true ? 'bg-sev-ok' : s.ok === false ? 'bg-sev-critical' : 'bg-line-strong')} />
                  {s.name}
                </span>
                <span className="block text-micro text-content-subtle">{s.state}</span>
              </span>
            </li>
          ))}
        </ol>
      </PanelBody>
    </Panel>
  )
}

// ---------------------------------------------------------------------------
// Shared pieces for comparing models (deployed vs the latest training run)
// ---------------------------------------------------------------------------

/** Split colours: validated for colour-blind separation and contrast, both themes. */
export const SPLIT_COLOUR = { training: '#0284c7', validation: '#d97706', test: '#7c3aed' } as const
const SPLIT_LABEL = { training: 'Training', validation: 'Validation', test: 'Test' } as const

/** The chronological 75 / 10 / 15 split as one bar, each segment labelled. */
export function SplitBar({ report }: { report: NonNullable<MlOverview['training_report']> }) {
  const keys = ['training', 'validation', 'test'] as const
  const pct = splitPercents(keys.map((k) => report.split[k].share ?? 0))
  return (
    <div>
      <div className="flex h-7 w-full overflow-hidden rounded" role="img" aria-label={`Split: ${keys.map((k, i) => `${SPLIT_LABEL[k]} ${pct[i]}%`).join(', ')}`}>
        {keys.map((k, i) => (
          <div
            key={k}
            className="flex items-center justify-center border-r-2 border-surface text-micro font-semibold text-white last:border-r-0"
            style={{ width: `${(report.split[k].share ?? 0) * 100}%`, backgroundColor: SPLIT_COLOUR[k] }}
          >
            {pct[i]}%
          </div>
        ))}
      </div>
      <dl className="mt-2 grid gap-2 sm:grid-cols-3">
        {keys.map((k, i) => {
          const s = report.split[k]
          return (
            <div key={k} className="rounded border border-line p-2.5">
              <dt className="flex items-center gap-1.5 text-micro font-semibold uppercase tracking-wider text-content-subtle">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: SPLIT_COLOUR[k] }} />
                {SPLIT_LABEL[k]} · {pct[i]}%
              </dt>
              <dd className="mt-0.5">
                <span className="gv-numeric text-sm font-semibold text-content">{s.rows.toLocaleString('en-US')}</span>
                <span className="text-micro text-content-subtle"> district-days</span>
                <span className="block text-micro text-content-subtle">
                  {formatDay(s.start)} – {formatDay(s.end)}
                </span>
              </dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}

export function ModelPicker({
  views,
  value,
  onChange,
}: {
  views: ModelView[]
  value: ModelKey
  onChange: (k: ModelKey) => void
}) {
  return (
    <div role="tablist" aria-label="Model" className="inline-flex flex-wrap gap-1 rounded border border-line bg-surface p-1">
      {views.map((v) => (
        <button
          key={v.key}
          type="button"
          role="tab"
          aria-selected={value === v.key}
          onClick={() => onChange(v.key)}
          className={cn(
            'rounded-sm px-3 py-1.5 text-label font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand',
            value === v.key ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content'
          )}
        >
          {v.label}
        </button>
      ))}
    </div>
  )
}

const CMP_COLS: Array<[keyof ClassMetrics, string]> = [
  ['accuracy', 'Accuracy'],
  ['f1_macro', 'F1 macro'],
  ['f1_weighted', 'F1 weighted'],
  ['precision_macro', 'Precision'],
  ['recall_macro', 'Recall'],
  ['roc_auc_macro', 'ROC-AUC'],
]

/** Every model on the same held-out test rows, plus the persistence baseline. */
export function ComparisonTable({ o, views }: { o: MlOverview; views: ModelView[] }) {
  const best = bestOnTest(views)
  const persistence = o.training_report?.data.persistence_accuracy?.test ?? null
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-caption">
        <caption className="sr-only">Test metrics per model on the same rows</caption>
        <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
          <tr>
            <th scope="col" className="px-4 py-2 text-left font-medium">Model</th>
            <th scope="col" className="px-4 py-2 text-left font-medium">Role</th>
            {CMP_COLS.map(([, l]) => (
              <th key={l} scope="col" className="px-4 py-2 text-right font-medium">{l}</th>
            ))}
            <th scope="col" className="px-4 py-2 text-right font-medium">Forecasts</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {views.map((v) => (
            <tr key={v.key} className={v.key === best?.key ? 'bg-sev-ok-soft/40' : undefined}>
              <th scope="row" className="px-4 py-2 text-left font-medium text-content">
                {v.label}
                {v.key === best?.key && <span className="ml-2 text-micro font-semibold text-sev-ok">best F1</span>}
                <span className="block font-mono text-micro font-normal text-content-subtle">{v.version ?? '—'}</span>
              </th>
              <td className="px-4 py-2"><StatusPill status={v.role === 'deployed' ? 'ACTIVE' : 'CANDIDATE'} /></td>
              {CMP_COLS.map(([k]) => (
                <td key={k} className="gv-numeric px-4 py-2 text-right text-content">
                  {fx(v.current.test?.[k] as number | null | undefined) ?? '—'}
                </td>
              ))}
              <td className="gv-numeric px-4 py-2 text-right text-content-muted">{v.forecasts ?? '—'}</td>
            </tr>
          ))}
          {persistence != null && (
            <tr>
              <th scope="row" className="px-4 py-2 text-left font-medium text-content-muted">
                Persistence baseline
                <span className="block text-micro font-normal text-content-subtle">“the class stays as it is today”</span>
              </th>
              <td className="px-4 py-2 text-micro text-content-subtle">reference</td>
              <td className="gv-numeric px-4 py-2 text-right text-content-muted">{fx(persistence)}</td>
              <td colSpan={CMP_COLS.length} className="px-4 py-2 text-micro text-content-subtle">accuracy only</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
