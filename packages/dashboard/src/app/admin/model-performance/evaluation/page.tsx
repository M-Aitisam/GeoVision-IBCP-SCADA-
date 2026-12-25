// packages/dashboard/src/app/admin/model-performance/evaluation/page.tsx
'use client'

// ML Intelligence — Evaluation.
//
// Pick a model; every number is that model's measured result on the current
// chronological split (the deployed model is scored on the very same rows by
// the same metric code). The models are classifiers, so evaluation is
// classification: accuracy, precision, recall, F1, ROC-AUC, log-loss.
// Regression metrics are listed as not applicable, never filled in.
import dynamic from 'next/dynamic'
import { useState } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Skeleton } from '@/components/ui/States'
import { classErrorDistribution, matrixTotal, rowShares, seedRows } from '@/lib/mlMetrics'
import { modelViews, type ModelKey, type ModelView } from '@/lib/mlModels'
import type { ClassMetrics, MlOverview } from '@/services/api/mlAdminApi'
import { ComparisonTable, count, fx, MetricDefinitions, MlPage, ModelPicker, NotTrained } from '../components/ml'

const LearningCurve = dynamic(() => import('../components/LearningCurve'), {
  ssr: false,
  loading: () => <Skeleton className="h-64 w-full" />,
})

const CLASSES = ['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme']
const TH = 'whitespace-nowrap px-3 py-2 text-left text-micro font-medium uppercase tracking-wider text-content-subtle'
const TD = 'gv-numeric whitespace-nowrap px-3 py-2 text-right text-content'

function Tile({ label, value, hint }: { label: string; value: string | null; hint?: string }) {
  return (
    <div className="rounded border border-line p-3">
      <div className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{label}</div>
      <div className="gv-numeric mt-1 text-xl font-semibold text-content">{value ?? '—'}</div>
      {hint && <div className="text-micro text-content-subtle">{hint}</div>}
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

function ConfusionMatrixView({ cm }: { cm: number[][] }) {
  const shares = rowShares(cm)
  return (
    <div className="overflow-x-auto">
      <table className="text-caption">
        <caption className="sr-only">Confusion matrix: rows are actual classes, columns are predicted classes</caption>
        <thead>
          <tr>
            <th scope="col" className="px-2 py-1 text-left text-micro font-medium text-content-subtle">Actual ↓ / Predicted →</th>
            {CLASSES.map((c) => (
              <th key={c} scope="col" className="px-2 py-1 text-right text-micro font-medium text-content-subtle">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cm.map((row, i) => (
            <tr key={CLASSES[i]}>
              <th scope="row" className="px-2 py-1 text-left font-medium text-content">{CLASSES[i]}</th>
              {row.map((n, j) => {
                const s = shares[i][j]
                return (
                  <td
                    key={j}
                    className={`gv-numeric min-w-[4.5rem] border border-surface px-2 py-1.5 text-right ${i === j ? 'font-semibold text-content' : 'text-content-muted'}`}
                    style={{ backgroundColor: s ? `rgba(2, 132, 199, ${0.08 + s * 0.6})` : undefined }}
                    title={`Actual ${CLASSES[i]}, predicted ${CLASSES[j]}: ${n.toLocaleString()}`}
                  >
                    {n.toLocaleString()}
                    {s != null && <span className="block text-micro font-normal text-content-subtle">{(s * 100).toFixed(0)}%</span>}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function SplitRows({ v }: { v: ModelView }) {
  const rows: Array<[string, ClassMetrics | undefined]> = [
    ['Training split', v.current.training],
    ['Validation split', v.current.validation],
    [`Test split (${v.rule === 'served' ? 'served rule' : 'argmax'})`, v.current.test],
    [`Test split (${v.rule === 'served' ? 'argmax' : 'served rule'})`, v.current.testOther],
  ]
  const cols: Array<[keyof ClassMetrics, string]> = [
    ['accuracy', 'Accuracy'],
    ['precision_macro', 'Precision'],
    ['recall_macro', 'Recall'],
    ['f1_macro', 'F1 macro'],
    ['f1_weighted', 'F1 weighted'],
    ['roc_auc_macro', 'ROC-AUC'],
    ['log_loss', 'Log-loss'],
  ]
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-caption">
        <thead className="bg-canvas/50">
          <tr>
            <th scope="col" className={TH}>Rows scored</th>
            <th scope="col" className={`${TH} text-right`}>n</th>
            {cols.map(([, l]) => (
              <th key={l} scope="col" className={`${TH} text-right`}>{l}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {rows.map(([name, m], i) => (
            <tr key={name} className={i === 2 ? 'bg-brand/5' : undefined}>
              <th scope="row" className="whitespace-nowrap px-3 py-2 text-left font-medium text-content">{name}</th>
              <td className={TD}>{count(m?.n_samples) ?? '—'}</td>
              {cols.map(([k]) => (
                <td key={k} className={TD}>{fx(m?.[k] as number | null | undefined) ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function curveFor(o: MlOverview, v: ModelView) {
  if (v.role === 'deployed') return o.deployed.report?.available ? o.deployed.report.learning_curve ?? null : null
  return o.training_report?.models.find((m) => m.key === v.key)?.learning_curve ?? null
}

function seedsFor(o: MlOverview, v: ModelView) {
  if (v.role === 'deployed') return o.deployed.seed_summary
  return o.training_report?.models.find((m) => m.key === v.key)?.seed_summary ?? null
}

export default function EvaluationPage() {
  const [choice, setChoice] = useState<ModelKey | null>(null)
  return (
    <MlPage title="ML Intelligence · Evaluation">
      {(o) => {
        const views = modelViews(o)
        if (views.length === 0) {
          return (
            <Panel flush>
              <NotTrained />
            </Panel>
          )
        }
        const v = views.find((x) => x.key === choice) ?? views[0]
        const test = v.current.test
        const cm = test?.confusion_matrix ?? null
        const errors = classErrorDistribution(cm)
        const seeds = seedRows(seedsFor(o, v) as Record<string, unknown> | null)
        const curve = curveFor(o, v)
        const r = o.training_report
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ModelPicker views={views} value={v.key} onChange={setChoice} />
              <p className="max-w-xl text-micro text-content-subtle">{v.dataNote}</p>
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <Tile label="Test accuracy" value={fx(test?.accuracy)} hint={`${count(test?.n_samples) ?? '—'} test rows`} />
              <Tile label="Test F1 macro" value={fx(test?.f1_macro)} hint="every class weighted equally" />
              <Tile label="Test F1 weighted" value={fx(test?.f1_weighted)} hint="weighted by class frequency" />
              <Tile label="Test ROC-AUC" value={fx(test?.roc_auc_macro)} hint="ranking quality, 0.5 = chance" />
            </div>

            <Panel flush>
              <PanelHeader
                title="Classification metrics by split"
                subtitle={`${v.label} · multi-class (5 drought classes) · forecasts use the ${v.rule === 'served' ? 'served rule' : 'argmax'} row`}
              />
              <SplitRows v={v} />
            </Panel>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <Panel flush>
                <PanelHeader title="Actual vs predicted (test)" subtitle={cm ? `${matrixTotal(cm).toLocaleString()} district-days` : undefined} />
                <PanelBody>
                  {cm ? <ConfusionMatrixView cm={cm} /> : <p className="text-caption text-content-subtle">No confusion matrix recorded.</p>}
                </PanelBody>
              </Panel>
              <Panel flush>
                <PanelHeader title="How far off" subtitle="Distance between predicted and actual class (test)" />
                <PanelBody>
                  {errors ? (
                    <ul className="space-y-2.5">
                      {errors.map((e) => (
                        <li key={e.distance} className="space-y-1">
                          <div className="flex items-baseline justify-between text-caption">
                            <span className="text-content">{e.distance === 0 ? 'Exact class' : `Off by ${e.distance}`}</span>
                            <span className="gv-numeric text-content-muted">
                              {e.count.toLocaleString()} <span className="text-content-subtle">({(e.share * 100).toFixed(1)}%)</span>
                            </span>
                          </div>
                          <Bar share={e.share} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-caption text-content-subtle">Needs the test confusion matrix.</p>
                  )}
                  <p className="mt-3 text-micro text-content-subtle">Classes are ordered labels, so the error is a class distance; no percentage error is shown.</p>
                </PanelBody>
              </Panel>
            </div>

            {test?.per_class && (
              <Panel flush>
                <PanelHeader title="Per-class results (test)" />
                <div className="overflow-x-auto">
                  <table className="w-full text-caption">
                    <thead className="bg-canvas/50">
                      <tr>
                        {['Class', 'Precision', 'Recall', 'F1', 'Test rows'].map((h, i) => (
                          <th key={h} scope="col" className={`${TH} ${i ? 'text-right' : ''}`}>{h}</th>
                        ))}
                        <th scope="col" className={`${TH} w-1/4`}>F1</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line-subtle">
                      {Object.entries(test.per_class).map(([cls, m]) => (
                        <tr key={cls}>
                          <th scope="row" className="px-3 py-1.5 text-left font-medium text-content">{cls}</th>
                          {m.support === 0 ? (
                            <td colSpan={3} className="px-3 py-1.5 text-right text-content-subtle">No test rows — not measurable</td>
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
                <PanelHeader title="Learning curve" subtitle="Loss per boosting iteration, recorded during training" />
                <PanelBody>
                  {curve ? (
                    <LearningCurve training={curve.training} validation={curve.validation} step={curve.step} metric={curve.metric} />
                  ) : (
                    <p className="text-caption text-content-subtle">No learning curve recorded for this model.</p>
                  )}
                </PanelBody>
              </Panel>
              <Panel flush>
                <PanelHeader
                  title="Seed variability"
                  subtitle={seeds.length ? `Same configuration, ${seeds[0].values.length} random seeds${v.role === 'deployed' ? ' (its original 2016–2026 training run)' : ''} — robustness, not cross-validation` : undefined}
                />
                {seeds.length ? (
                  <div className="max-h-80 overflow-auto [contain:layout_style]">
                    <table className="w-full text-caption">
                      <thead className="sticky top-0 bg-surface">
                        <tr>
                          <th scope="col" className={TH}>Split</th>
                          <th scope="col" className={TH}>Metric</th>
                          <th scope="col" className={`${TH} text-right`}>Mean</th>
                          <th scope="col" className={`${TH} text-right`}>± Std</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-subtle">
                        {seeds.map((s) => (
                          <tr key={`${s.split}-${s.metric}`}>
                            <td className="px-3 py-1.5 text-content-muted">{s.split}</td>
                            <td className="px-3 py-1.5 text-content">{s.metric}</td>
                            <td className={TD}>{s.mean.toFixed(3)}</td>
                            <td className={TD}>{s.std.toFixed(3)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <PanelBody>
                    <p className="text-caption text-content-subtle">No seed summary recorded.</p>
                  </PanelBody>
                )}
              </Panel>
            </div>

            <Panel flush>
              <PanelHeader title="All models on the same test rows" subtitle={r ? `${count(r.split.test.rows)} district-days` : undefined} />
              <ComparisonTable o={o} views={views} />
            </Panel>

            <Panel flush>
              <PanelHeader title="Not applicable to these models" />
              <PanelBody className="grid gap-3 text-caption text-content-muted md:grid-cols-2">
                <p>
                  <strong className="text-content">R², MAE, MSE, RMSE, RE, RSE</strong> measure error on a continuous number.
                  These models predict a drought <em>class</em>, so those metrics do not apply and are not shown.
                </p>
                <p>
                  <strong className="text-content">k-fold cross-validation</strong> shuffles days across folds, which leaks
                  near-identical neighbouring days into testing. Validation here is chronological (train → validate → test);
                  seed variability shows run-to-run stability instead.
                </p>
              </PanelBody>
            </Panel>

            <MetricDefinitions />
          </>
        )
      }}
    </MlPage>
  )
}
