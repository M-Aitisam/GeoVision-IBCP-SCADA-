// packages/dashboard/src/app/admin/model-performance/evaluation/page.tsx
'use client'

// ML Intelligence — Evaluation.
//
// The deployed model is a multi-class classifier (drought class 14 days ahead),
// so its evaluation is classification: accuracy, precision, recall, F1, ROC-AUC
// and log-loss, from the model card and the matching pipeline report.
// Regression metrics (R², MAE, MSE, RMSE, RE, RSE) are not produced for it and
// are listed as such, never filled in. Cross-validation folds are shown only if
// the pipeline stored them; it has not, and the page says why.
import dynamic from 'next/dynamic'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Skeleton } from '@/components/ui/States'
import { classErrorDistribution, matrixTotal, rowShares, seedRows } from '@/lib/mlMetrics'
import type { ClassMetrics, MlOverview } from '@/services/api/mlAdminApi'
import { count, fx, MetricDefinitions, MlPage, NA, NotTrained, Value } from '../components/ml'

const LearningCurve = dynamic(() => import('../components/LearningCurve'), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full" />,
})

const TH = 'whitespace-nowrap px-3 py-2 text-left text-micro font-medium uppercase tracking-wider text-content-subtle'
const TD = 'gv-numeric whitespace-nowrap px-3 py-2 text-right text-content'

function SplitTable({ o }: { o: MlOverview }) {
  const report = o.deployed.report
  const fromReport = report?.available ? report.splits : undefined
  const card = o.deployed.metrics
  const splits: Array<[string, ClassMetrics | null | undefined]> = [
    ['Training', fromReport?.training ?? card?.training],
    ['Validation (2023)', fromReport?.validation ?? card?.validation],
    ['Test, raw argmax', fromReport?.test_argmax ?? card?.test_argmax],
    ['Test, served rule', fromReport?.test_served ?? card?.test_served],
  ]
  const cols: Array<[keyof ClassMetrics, string]> = [
    ['accuracy', 'Accuracy'],
    ['precision_macro', 'Precision (macro)'],
    ['recall_macro', 'Recall (macro)'],
    ['f1_macro', 'F1 (macro)'],
    ['f1_weighted', 'F1 (weighted)'],
    ['roc_auc_macro', 'ROC-AUC (macro)'],
    ['log_loss', 'Log-loss'],
  ]
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-caption">
        <caption className="sr-only">Classification metrics per data split</caption>
        <thead className="bg-canvas/50">
          <tr>
            <th scope="col" className={TH}>Split</th>
            <th scope="col" className={`${TH} text-right`}>Rows</th>
            {cols.map(([, label]) => (
              <th key={label} scope="col" className={`${TH} text-right`}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {splits.map(([name, m]) => (
            <tr key={name}>
              <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium text-content">{name}</th>
              <td className={TD}><Value v={count(m?.n_samples)} fallback="—" /></td>
              {cols.map(([key]) => (
                <td key={key} className={TD}>
                  <Value v={fx(m?.[key] as number | null | undefined)} fallback="—" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ConfusionMatrixView({ cm, classes }: { cm: number[][]; classes: string[] }) {
  const shares = rowShares(cm)
  return (
    <div className="overflow-x-auto">
      <table className="text-caption">
        <caption className="sr-only">Confusion matrix: rows are actual classes, columns are predicted classes</caption>
        <thead>
          <tr>
            <th scope="col" className="px-2 py-1 text-left text-micro font-medium text-content-subtle">Actual ↓ / Predicted →</th>
            {classes.map((c) => (
              <th key={c} scope="col" className="px-2 py-1 text-right text-micro font-medium text-content-subtle">{c}</th>
            ))}
            <th scope="col" className="px-2 py-1 text-right text-micro font-medium text-content-subtle">Rows</th>
          </tr>
        </thead>
        <tbody>
          {cm.map((row, i) => {
            const total = row.reduce((a, b) => a + b, 0)
            return (
              <tr key={classes[i]}>
                <th scope="row" className="px-2 py-1 text-left font-medium text-content">{classes[i]}</th>
                {row.map((n, j) => {
                  const s = shares[i][j]
                  return (
                    <td
                      key={j}
                      className={`gv-numeric min-w-[4.5rem] border border-surface px-2 py-1.5 text-right ${i === j ? 'font-semibold text-content' : 'text-content-muted'}`}
                      // One hue, darker = larger share of the actual class.
                      style={{ backgroundColor: s ? `rgba(2, 132, 199, ${0.08 + s * 0.6})` : undefined }}
                      title={`Actual ${classes[i]}, predicted ${classes[j]}: ${n.toLocaleString()}${s != null ? ` (${(s * 100).toFixed(1)}% of actual ${classes[i]})` : ''}`}
                    >
                      {n.toLocaleString()}
                      {s != null && <span className="block text-micro font-normal text-content-subtle">{(s * 100).toFixed(0)}%</span>}
                    </td>
                  )
                })}
                <td className="gv-numeric px-2 py-1 text-right text-content-subtle">{total.toLocaleString()}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Bar({ share }: { share: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
      <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} />
    </div>
  )
}

export default function EvaluationPage() {
  return (
    <MlPage title="ML Intelligence · Evaluation">
      {(o) => {
        const d = o.deployed
        if (d.status !== 'TRAINED') {
          return (
            <Panel flush>
              <NotTrained />
            </Panel>
          )
        }
        const report = d.report
        const classes = report?.class_names ?? d.class_names ?? []
        const testServed = report?.available ? report.splits?.test_served : null
        const cm = testServed?.confusion_matrix ?? null
        const errors = classErrorDistribution(cm)
        const seeds = seedRows(d.seed_summary as Record<string, unknown> | undefined)
        const spec = o.specification
        const regression: Array<[string, string | null]> = [
          ['R²', spec.metrics?.r2_ordinal != null ? fx(spec.metrics.r2_ordinal) : null],
          ['MAE', null],
          ['MSE', null],
          ['RMSE', spec.metrics?.rmse_ordinal != null ? fx(spec.metrics.rmse_ordinal) : null],
          ['RE', null],
          ['RSE', null],
        ]
        return (
          <>
            <Panel flush>
              <PanelHeader
                title="Classification metrics"
                subtitle={`Evaluation type: multi-class classification · ${d.model} ${d.model_version} · 5 drought classes`}
              />
              <SplitTable o={o} />
              <p className="px-4 py-2 text-micro text-content-subtle">
                “Served rule” is the decision rule the API uses (temperature scaling and per-class offsets chosen on
                validation). Macro averages weight each class equally, so rare classes pull them down.
                {report?.available ? '' : ` Row counts unavailable: ${report?.reason ?? 'no pipeline report'}.`}
              </p>
            </Panel>

            <div className="grid gap-4 xl:grid-cols-2">
              <Panel flush>
                <PanelHeader title="Regression metrics" subtitle="Not produced for the deployed classifier" />
                <PanelBody>
                  <dl className="grid grid-cols-3 gap-4">
                    {regression.map(([k, v]) => (
                      <div key={k}>
                        <dt className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{k}</dt>
                        <dd className="gv-numeric text-sm font-semibold text-content">
                          <Value v={v} fallback="Not produced" />
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 text-micro text-content-subtle">
                    The deployed model predicts a drought class, not a continuous score, and its evaluation computes no
                    regression error. The XGBoost specification model computes R² and RMSE on ordinal class indices;
                    they will appear here once it is trained.
                  </p>
                </PanelBody>
              </Panel>

              <Panel flush>
                <PanelHeader title="Cross-validation" subtitle="5-fold results, as specified" />
                <PanelBody>
                  <table className="w-full text-caption">
                    <tbody className="divide-y divide-line-subtle">
                      {[1, 2, 3, 4, 5].map((f) => (
                        <tr key={f}>
                          <th scope="row" className="py-1 text-left font-medium text-content">Fold {f}</th>
                          <td className="py-1 text-right text-content-subtle">{NA}</td>
                        </tr>
                      ))}
                      <tr>
                        <th scope="row" className="py-1 text-left font-medium text-content">Mean ± std</th>
                        <td className="py-1 text-right text-content-subtle">{NA}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p className="mt-2 text-micro text-content-subtle">{o.cross_validation.reason}</p>
                </PanelBody>
              </Panel>
            </div>

            {seeds.length > 0 && (
              <Panel flush>
                <PanelHeader
                  title="Seed variability"
                  subtitle={`The same configuration trained with ${seeds[0].values.length} random seeds — robustness, not cross-validation`}
                />
                <div className="overflow-x-auto">
                  <table className="w-full text-caption">
                    <thead className="bg-canvas/50">
                      <tr>
                        <th scope="col" className={TH}>Split</th>
                        <th scope="col" className={TH}>Metric</th>
                        {seeds[0].values.map((_, i) => (
                          <th key={i} scope="col" className={`${TH} text-right`}>Seed {i + 1}</th>
                        ))}
                        <th scope="col" className={`${TH} text-right`}>Mean</th>
                        <th scope="col" className={`${TH} text-right`}>Std</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-subtle">
                      {seeds.map((r) => (
                        <tr key={`${r.split}-${r.metric}`}>
                          <td className="px-3 py-1.5 text-content-muted">{r.split}</td>
                          <td className="px-3 py-1.5 text-content">{r.metric}</td>
                          {r.values.map((v, i) => (
                            <td key={i} className={TD}>{v.toFixed(3)}</td>
                          ))}
                          <td className={`${TD} font-semibold`}>{r.mean.toFixed(3)}</td>
                          <td className={TD}>±{r.std.toFixed(3)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            )}

            <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <Panel flush>
                <PanelHeader
                  title="Actual vs predicted (held-out test)"
                  subtitle={cm ? `${matrixTotal(cm).toLocaleString()} district-days, 2024–2026, served rule` : 'Confusion matrix'}
                />
                <PanelBody>
                  {cm ? (
                    <ConfusionMatrixView cm={cm} classes={classes} />
                  ) : (
                    <p className="text-caption text-content-subtle">
                      Confusion matrix unavailable: {report?.reason ?? 'the pipeline report does not include one.'}
                    </p>
                  )}
                </PanelBody>
              </Panel>

              <Panel flush>
                <PanelHeader title="Error distribution" subtitle="Distance between predicted and actual class, test set" />
                <PanelBody>
                  {errors ? (
                    <ul className="space-y-2.5">
                      {errors.map((e) => (
                        <li key={e.distance} className="space-y-1">
                          <div className="flex items-baseline justify-between text-caption">
                            <span className="text-content">
                              {e.distance === 0 ? 'Exact class' : `Off by ${e.distance} class${e.distance > 1 ? 'es' : ''}`}
                            </span>
                            <span className="gv-numeric text-content-muted">
                              {e.count.toLocaleString()} <span className="text-content-subtle">({(e.share * 100).toFixed(1)}%)</span>
                            </span>
                          </div>
                          <Bar share={e.share} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-caption text-content-subtle">Needs the test confusion matrix, which is unavailable.</p>
                  )}
                  <p className="mt-3 text-micro text-content-subtle">
                    Classes are ordered labels, so error is a class distance; a percentage error of a label is not
                    meaningful and is not shown.
                  </p>
                </PanelBody>
              </Panel>
            </div>

            {testServed?.per_class && (
              <Panel flush>
                <PanelHeader title="Per-class performance (test, served rule)" />
                <div className="overflow-x-auto">
                  <table className="w-full text-caption">
                    <thead className="bg-canvas/50">
                      <tr>
                        {['Class', 'Precision', 'Recall', 'F1', 'Support'].map((h, i) => (
                          <th key={h} scope="col" className={`${TH} ${i ? 'text-right' : ''}`}>{h}</th>
                        ))}
                        <th scope="col" className={`${TH} w-1/4`}>F1</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-subtle">
                      {Object.entries(testServed.per_class).map(([cls, m]) => (
                        <tr key={cls}>
                          <th scope="row" className="px-3 py-1.5 text-left font-medium text-content">{cls}</th>
                          {m.support === 0 ? (
                            <td colSpan={3} className="px-3 py-1.5 text-right text-content-subtle">No test rows in this class — not measurable</td>
                          ) : (
                            <>
                              <td className={TD}>{m.precision.toFixed(3)}</td>
                              <td className={TD}>{m.recall.toFixed(3)}</td>
                              <td className={TD}>{m.f1.toFixed(3)}</td>
                            </>
                          )}
                          <td className={TD}>{m.support.toLocaleString()}</td>
                          <td className="px-3 py-1.5">{m.support > 0 && <Bar share={m.f1} />}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
            )}

            <div className="grid gap-4 xl:grid-cols-2">
              <Panel flush>
                <PanelHeader title="Learning curve" subtitle="Loss per iteration, recorded during training" />
                <PanelBody>
                  {report?.available && report.learning_curve ? (
                    <LearningCurve
                      training={report.learning_curve.training}
                      validation={report.learning_curve.validation}
                      step={report.learning_curve.step}
                      bestIteration={report.best_iteration}
                      metric={report.learning_curve.metric}
                    />
                  ) : (
                    <p className="text-caption text-content-subtle">{report?.reason ?? 'No learning curve recorded.'}</p>
                  )}
                </PanelBody>
              </Panel>

              <Panel flush>
                <PanelHeader title="Model comparison" subtitle="All candidates scored by the same pipeline; macro F1" />
                {d.comparison?.rows?.length ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-caption">
                      <thead className="bg-canvas/50">
                        <tr>
                          {['Model', 'Train', 'Val', 'Test', 'Overfitting'].map((h, i) => (
                            <th key={h} scope="col" className={`${TH} ${i && i < 4 ? 'text-right' : ''}`}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-subtle">
                        {[...d.comparison.rows, ...(d.comparison.persistence ? [d.comparison.persistence] : [])].map((r) => {
                          const deployed = r.label === d.model
                          return (
                            <tr key={r.key} className={deployed ? 'bg-brand/10' : undefined}>
                              <th scope="row" className="px-3 py-1.5 text-left font-medium text-content">
                                {r.label}
                                {deployed && <span className="ml-1.5 text-micro text-brand">deployed</span>}
                                {r.key === 'persistence' && <span className="ml-1.5 text-micro text-content-subtle">baseline: today’s class</span>}
                              </th>
                              <td className={TD}>{fx(r.train_macro) ?? '—'}</td>
                              <td className={TD}>{fx(r.val_macro) ?? '—'}</td>
                              <td className={TD}>{fx(r.test_macro) ?? '—'}</td>
                              <td className="px-3 py-1.5 text-content-muted">{r.key === 'persistence' ? '—' : r.overfitting ? 'Yes' : 'No'}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <PanelBody>
                    <p className="text-caption text-content-subtle">No comparison recorded in the model card.</p>
                  </PanelBody>
                )}
              </Panel>
            </div>

            {report?.available && report.calibration?.test && (
              <p className="text-micro text-content-subtle">
                Calibration (test): expected calibration error {fx(report.calibration.test.ece_raw)} raw,{' '}
                {fx(report.calibration.test.ece_temperature)} after temperature scaling.
              </p>
            )}

            <MetricDefinitions />
          </>
        )
      }}
    </MlPage>
  )
}
