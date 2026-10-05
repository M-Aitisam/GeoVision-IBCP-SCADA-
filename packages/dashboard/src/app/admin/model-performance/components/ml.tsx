// packages/dashboard/src/app/admin/model-performance/components/ml.tsx
'use client'

// Shared pieces of the ML Intelligence pages.
//
// Two models exist and are never conflated:
//   * the DEPLOYED forecast model — CatBoost, serving /ml/predict* — whose
//     metrics come from its artifact's model card and the pipeline report;
//   * the SPECIFICATION model — XGBoost (200 / 6 / 0.05, 5-fold stratified),
//     scripts/train_xgboost.py — which has no trained artifact yet.
// Target benchmarks are labelled TARGET everywhere and compared only against a
// measured value of the same metric.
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
import { formatDateTime } from '@/lib/dateRange'
import type { MlOverview, ModelStatus } from '@/services/api/mlAdminApi'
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

/** Phase 17 — the summary strip at the top of every ML page. */
export function ModelStatusCard({ o }: { o: MlOverview }) {
  const d = o.deployed
  const test = d.metrics?.test_served
  return (
    <Panel flush>
      <PanelHeader
        title="Model status"
        subtitle={
          d.status === 'TRAINED'
            ? `Deployed drought forecast model · ${d.model} · ${d.horizon_days ?? '—'}-day horizon`
            : 'Deployed drought forecast model'
        }
        actions={<StatusPill status={d.status} />}
      />
      <PanelBody>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 xl:grid-cols-7">
          <StatusCell label="Model status">
            <StatusPill status={d.status} />
          </StatusCell>
          <StatusCell label="Version">
            <Value v={d.model_version} />
          </StatusCell>
          <StatusCell label="Last trained" hint="artifact export time">
            <Value v={d.exported_at ? formatDateTime(d.exported_at) : null} />
          </StatusCell>
          <StatusCell label="R²" hint="classifier: not produced">
            <Value v={null} fallback="N/A" />
          </StatusCell>
          <StatusCell label="RMSE" hint="classifier: not produced">
            <Value v={null} fallback="N/A" />
          </StatusCell>
          <StatusCell label="F1 (macro)" hint="held-out test, served rule">
            <Value v={fx(test?.f1_macro)} fallback="N/A" />
          </StatusCell>
          <StatusCell label="Dataset" hint={o.dataset.unit}>
            <Value v={count(o.dataset.total_records)} fallback="N/A" />
          </StatusCell>
        </div>
        <p className="mt-3 flex flex-wrap items-center gap-2 border-t border-line-subtle pt-3 text-caption text-content-muted">
          <span className="font-medium text-content">Specification model ({o.specification.model}):</span>
          <StatusPill status={o.specification.status} />
          <span>
            {o.specification.status === 'TRAINED'
              ? `version ${o.specification.version ?? '—'}`
              : 'no trained artifact — it is the model the Training page dispatches.'}
          </span>
        </p>
      </PanelBody>
    </Panel>
  )
}

/** Phase 16 — TARGET vs ACTUAL, never one presented as the other. */
export function TargetVsActual({ o }: { o: MlOverview }) {
  const b = o.specification.benchmarks
  const test = o.deployed.metrics?.test_served
  const spec = o.specification.metrics
  const rows: Array<{ metric: string; target: string; actual: ReactNode; verdict: 'met' | 'not_met' | 'na'; source: string }> = [
    {
      metric: 'F1 score (macro)',
      target: `≥ ${b.f1_min.toFixed(2)}`,
      actual: fx(test?.f1_macro) ?? NA,
      verdict: test?.f1_macro == null ? 'na' : test.f1_macro >= b.f1_min ? 'met' : 'not_met',
      source: `${o.deployed.model ?? 'Deployed model'}, held-out test 2024–2026`,
    },
    {
      metric: 'R²',
      target: `> ${b.r2_min.toFixed(2)}`,
      actual: spec?.r2_ordinal != null ? fx(spec.r2_ordinal) : 'Not produced',
      verdict: spec?.r2_ordinal == null ? 'na' : spec.r2_ordinal > b.r2_min ? 'met' : 'not_met',
      source:
        spec?.r2_ordinal != null
          ? `${o.specification.model} (ordinal-index diagnostic)`
          : 'The deployed model is a classifier; the XGBoost specification model is not trained',
    },
  ]
  return (
    <Panel flush>
      <PanelHeader title="Target benchmarks vs actual results" subtitle="Targets come from the project scope; actuals only from a measured evaluation" />
      <div className="overflow-x-auto">
        <table className="w-full text-caption">
          <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-medium">Metric</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">Target</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">Actual</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">Result</th>
              <th scope="col" className="px-4 py-2 text-left font-medium">Measured on</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-subtle">
            {rows.map((r) => (
              <tr key={r.metric}>
                <th scope="row" className="px-4 py-2 text-left font-medium text-content">{r.metric}</th>
                <td className="gv-numeric px-4 py-2 text-content-muted">TARGET {r.target}</td>
                <td className="gv-numeric px-4 py-2 text-content">{r.actual}</td>
                <td className="px-4 py-2">
                  {r.verdict === 'met' ? (
                    <span className="font-semibold text-sev-ok">Met</span>
                  ) : r.verdict === 'not_met' ? (
                    <span className="font-semibold text-sev-critical">Not met</span>
                  ) : (
                    <span className="text-content-subtle">Cannot be assessed</span>
                  )}
                </td>
                <td className="px-4 py-2 text-content-subtle">{r.source}</td>
              </tr>
            ))}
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

/** Phase 21 — the data flow, with each stage's real state in this deployment. */
export function DataFlow({ o }: { o: MlOverview }) {
  const d = o.deployed
  const trained = d.status === 'TRAINED'
  const steps: Array<{ name: string; state: string; ok: boolean | null }> = [
    { name: 'Satellite / historical data', state: 'MODIS, CHIRPS, Sentinel-1/2 observations', ok: true },
    { name: 'Feature engineering', state: trained ? `${d.n_features} model inputs (lags, rolling, anomalies, SPI-3)` : NA, ok: trained },
    { name: 'NDVI + SPI + LST + other features', state: 'see Feature Analysis', ok: trained },
    {
      name: 'Training dataset',
      state: o.dataset.total_records != null ? `${count(o.dataset.total_records)} ${o.dataset.unit}` : NA,
      ok: o.dataset.total_records != null,
    },
    { name: 'Train / validation / test', state: d.training_period ? `${d.training_period.train} · ${d.training_period.validation} · ${d.training_period.test}` : NA, ok: trained },
    { name: 'Model', state: trained ? `${d.model} (deployed) · ${o.specification.model} specification: ${o.specification.status === 'TRAINED' ? 'trained' : 'not trained'}` : NA, ok: trained },
    { name: 'Validation', state: o.cross_validation.available ? 'Cross-validation results stored' : 'Chronological hold-out; no per-fold CV stored', ok: o.cross_validation.available ? true : null },
    { name: 'Evaluation', state: d.metrics ? 'Train / validation / test metrics in the model card' : NA, ok: Boolean(d.metrics) },
    { name: 'Model artifact', state: d.model_version ?? NA, ok: trained },
    {
      name: '2-week prediction',
      state:
        d.model_version && o.predictions_by_version[d.model_version]
          ? `${o.predictions_by_version[d.model_version].forecasts} stored forecasts`
          : 'No forecasts stored for this version yet',
      ok: Boolean(d.model_version && o.predictions_by_version[d.model_version]),
    },
    { name: 'Drought risk → Multi-hazard risk → Alerts', state: 'Forecasts are shown beside, not fused into, the current hazard scores', ok: null },
    { name: 'Government dashboard', state: 'Forecast page, district drawer', ok: true },
  ]
  return (
    <Panel flush>
      <PanelHeader title="Model data flow" subtitle="Each stage with its actual state in this deployment" />
      <PanelBody>
        <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.name} className="flex items-start gap-2.5 rounded border border-line p-2.5">
              <span className="gv-numeric flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-sunken text-micro text-content-muted">
                {i + 1}
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-caption font-medium text-content">
                  <span
                    aria-hidden="true"
                    className={cn('h-1.5 w-1.5 rounded-full', s.ok === true ? 'bg-sev-ok' : s.ok === false ? 'bg-sev-critical' : 'bg-line-strong')}
                  />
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
