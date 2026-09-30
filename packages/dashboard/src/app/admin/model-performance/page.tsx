// packages/dashboard/src/app/admin/model-performance/page.tsx
'use client'

// F7 — model performance.
//
// Everything comes from GET /ml/model/info, which reads the trained artifact's
// own metadata. With no artifact the endpoint answers `not_implemented` and this
// page says so; it never shows the proposal's *target* numbers as if they had
// been achieved.
//
// The training script (packages/ml-pipeline/scripts/train_xgboost.py) computes
// F1 (macro), R² and RMSE only. Accuracy, precision, recall and MAE are not
// computed anywhere, so they are listed as not computed rather than left as
// blanks that could be read as zeros.
//
// R² and RMSE carry a caveat on purpose: the model is an ordinal classifier, and
// the training script itself labels them "ordinal-index diagnostic". Presenting
// them as regression quality would overstate what they mean.
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useModelInfo } from '@/hooks/useOperations'
import { formatDateTime } from '@/lib/dateRange'
import { apiErrorMessage } from '@/utils/axios'
import AdminNav from '../components/AdminNav'

function ModelPerformance() {
  const { user } = useAuth()
  const model = useModelInfo(true)
  const m = model.data?.model ?? null

  return (
    <AppShell title="Model performance">
      <PageBody>
        <AdminNav role={user?.role} />

        {model.isLoading ? (
          <Panel flush>
            <PanelHeader title="Drought prediction model" subtitle="GET /ml/model/info" />
            <PanelLoading rows={4} />
          </Panel>
        ) : model.isError ? (
          <Panel flush>
            <PanelHeader title="Drought prediction model" />
            <ErrorState
              title="Unable to load model information."
              message={apiErrorMessage(model.error)}
              onRetry={() => model.refetch()}
            />
          </Panel>
        ) : !m ? (
          <Panel flush>
            <PanelHeader title="Drought prediction model" subtitle="GET /ml/model/info" />
            <EmptyState
              title="No evaluation data available."
              description={
                model.data?.detail ??
                'No trained model artifact exists yet. Train one with the ml-pipeline scripts, or dispatch retraining from the Administration overview.'
              }
            />
          </Panel>
        ) : (
          <>
            <Panel flush>
              <PanelHeader
                title="Evaluation metrics"
                subtitle={`Measured on the held-out test set at training time${
                  m.n_test ? ` (${m.n_test.toLocaleString('en-US')} rows)` : ''
                }`}
              />
              <PanelBody className="space-y-3">
                <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
                  <Metric
                    label="F1 (macro)"
                    value={m.f1_score === null ? null : Number(m.f1_score.toFixed(3))}
                    hint="The headline metric: macro-averaged so a rare severe class counts as much as a common normal one."
                  />
                  <Metric
                    label="R² (ordinal)"
                    value={m.r2_score === null ? null : Number(m.r2_score.toFixed(3))}
                    hint="Diagnostic over the ordinal class index, not regression quality."
                  />
                  <Metric
                    label="RMSE (ordinal)"
                    value={m.rmse === null ? null : Number(m.rmse.toFixed(3))}
                    higherIsBetter={false}
                    hint="Average class-index error; 1.0 means typically one severity band out."
                  />
                  <Metric
                    label="Test rows"
                    value={m.n_test}
                    hint="How much evidence the metrics rest on."
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 text-caption">
                  <span className="inline-flex items-center gap-1.5">
                    Target (F1 ≥ 0.70 and R² ≥ 0.70):
                    <SeverityBadge
                      level={
                        m.meets_target === null
                          ? null
                          : m.meets_target
                            ? 'NORMAL'
                            : 'SEVERE'
                      }
                      label={
                        m.meets_target === null
                          ? 'Not assessed'
                          : m.meets_target
                            ? 'Met'
                            : 'Not met'
                      }
                    />
                  </span>
                  <span className="text-content-muted">
                    Version <span className="gv-numeric">{m.version ?? '—'}</span> · trained{' '}
                    {formatDateTime(m.trained_at)} · horizon {m.lead_time_weeks ?? '—'} week(s)
                  </span>
                </div>

                {m.metrics_not_computed.length > 0 && (
                  <p role="note" className="rounded border border-line bg-surface-sunken p-3 text-caption text-content-muted">
                    Not computed by the training script, so not shown:{' '}
                    {m.metrics_not_computed.join(', ')}. Adding them means changing
                    <code className="mx-1 rounded bg-surface px-1 py-0.5 text-micro">
                      packages/ml-pipeline/scripts/train_xgboost.py
                    </code>
                    and retraining — they are deliberately absent rather than estimated here.
                  </p>
                )}
                {!m.registered_in_db && (
                  <p className="text-caption text-content-subtle">
                    This model version is not registered in <code className="text-micro">gv_model_versions</code>,
                    so per-class precision and recall are unavailable. See docs/backend-api-gaps.md.
                  </p>
                )}
              </PanelBody>
            </Panel>

            {m.confusion_matrix && m.confusion_matrix.length > 0 && (
              <Panel flush>
                <PanelHeader
                  title="Confusion matrix"
                  subtitle="Rows = actual severity, columns = predicted. The diagonal is correct."
                />
                <PanelBody>
                  <div className="overflow-x-auto">
                    <table className="text-caption">
                      <caption className="sr-only">
                        Confusion matrix of actual against predicted severity class
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col" className="px-2 py-1 text-left text-micro uppercase tracking-wider text-content-subtle">
                            Actual ↓ / Predicted →
                          </th>
                          {m.classes.map((c) => (
                            <th
                              key={c}
                              scope="col"
                              className="px-2 py-1 text-right text-micro uppercase tracking-wider text-content-subtle"
                            >
                              {c}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {m.confusion_matrix.map((row, i) => (
                          <tr key={m.classes[i] ?? i} className="border-t border-line-subtle">
                            <th scope="row" className="px-2 py-1 text-left font-medium text-content">
                              {m.classes[i] ?? `class ${i}`}
                            </th>
                            {row.map((count, j) => (
                              <td
                                key={j}
                                className={`gv-numeric px-2 py-1 text-right ${
                                  i === j
                                    ? 'font-semibold text-sev-ok'
                                    : count > 0
                                      ? 'text-sev-critical'
                                      : 'text-content-subtle'
                                }`}
                              >
                                {count}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </PanelBody>
              </Panel>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <Panel flush>
                <PanelHeader title="Features" subtitle={`${m.features.length} inputs, in model order`} />
                <PanelBody>
                  <ul className="flex flex-wrap gap-1.5">
                    {m.features.map((f) => (
                      <li
                        key={f}
                        className="gv-numeric rounded-sm border border-line bg-surface-sunken px-1.5 py-0.5 text-micro text-content"
                      >
                        {f}
                      </li>
                    ))}
                  </ul>
                </PanelBody>
              </Panel>
              <Panel flush>
                <PanelHeader title="Severity classes" subtitle="Ordered, lowest severity first" />
                <PanelBody>
                  <ol className="flex flex-wrap gap-1.5">
                    {m.classes.map((c) => (
                      <li key={c} className="inline-flex">
                        <SeverityBadge level={c.toUpperCase()} label={c} />
                      </li>
                    ))}
                  </ol>
                </PanelBody>
              </Panel>
            </div>
          </>
        )}
      </PageBody>
    </AppShell>
  )
}

export default function ModelPerformancePage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <ModelPerformance />
    </ProtectedRoute>
  )
}
