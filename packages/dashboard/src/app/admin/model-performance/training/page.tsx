// packages/dashboard/src/app/admin/model-performance/training/page.tsx
'use client'

// ML Intelligence — Training.
//
// What the latest training run actually used and produced: the chronological
// 75 / 10 / 15 split with its class balance, each model's full configuration,
// and the run history. All of it is the published training report; nothing is
// estimated. "Train model" reuses POST /ml/retrain (a GitHub Actions dispatch)
// and reports only what that dispatch confirms.
import { ExternalLink, Play } from 'lucide-react'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useStartTraining, useTrainingRuns } from '@/hooks/useMlAdmin'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { modelViews } from '@/lib/mlModels'
import { isAdmin } from '@/lib/roles'
import type { CandidateModel, MlOverview } from '@/services/api/mlAdminApi'
import type { RetrainResult } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import { count, MlPage, NA, SPLIT_COLOUR, SplitBar, StatusPill } from '../components/ml'

const CLASSES = ['Normal', 'Watch', 'Moderate', 'Severe', 'Extreme']

function Kv({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-caption">
      <dt className="text-content-subtle">{label}</dt>
      <dd className="gv-numeric text-right text-content">{children}</dd>
    </div>
  )
}

function paramText(p: Record<string, unknown> | null | undefined, keys: string[]): string {
  if (!p) return NA
  const parts = keys.filter((k) => p[k] !== undefined && p[k] !== null).map((k) => `${k.replace(/_/g, ' ')} ${String(p[k])}`)
  return parts.length ? parts.join(' · ') : NA
}

function CandidateCard({ m, version }: { m: CandidateModel; version: string | null }) {
  const isXgb = m.key === 'xgboost'
  const p = m.params ?? {}
  const seeds = (m.seed_summary?.seeds as number[] | undefined) ?? []
  return (
    <Panel flush>
      <PanelHeader title={`${m.label} (new)`} subtitle={version ?? 'not registered'} actions={<StatusPill status="CANDIDATE" />} />
      <PanelBody>
        <dl className="divide-y divide-line-subtle">
          <Kv label="Algorithm">{m.label}{isXgb && m.param_set === 'spec' ? ' · project specification' : ''}</Kv>
          <Kv label={isXgb ? 'Estimators' : 'Max iterations'}>{String(isXgb ? p.n_estimators : p.iterations ?? NA)}</Kv>
          <Kv label="Max depth">{String(isXgb ? p.max_depth : p.depth ?? NA)}</Kv>
          <Kv label="Learning rate">{String(p.learning_rate ?? NA)}</Kv>
          <Kv label="Other parameters">
            {isXgb
              ? paramText(p, ['min_child_weight', 'subsample', 'colsample_bytree', 'reg_lambda'])
              : paramText(p, ['l2_leaf_reg', 'early_stopping_rounds', 'eval_metric'])}
          </Kv>
          <Kv label="Trees kept">{m.best_iteration != null ? (m.best_iteration + 1).toLocaleString() : NA}{!isXgb && ' (early stopping on validation)'}</Kv>
          <Kv label="Seeds trained">{seeds.length ? `${seeds.join(', ')} · kept ${m.seed}` : String(m.seed ?? NA)}</Kv>
          <Kv label="Training time">{m.training_seconds != null ? `${m.training_seconds.toFixed(1)} s` : NA}</Kv>
          <Kv label="Model size">{m.model_size_mb != null ? `${m.model_size_mb} MB` : NA}</Kv>
          <Kv label="Features">{m.n_features ?? NA}</Kv>
          <Kv label="Class weighting">balanced (inverse class frequency)</Kv>
          <Kv label="Forecast rule">argmax of predicted probabilities</Kv>
        </dl>
      </PanelBody>
    </Panel>
  )
}

// The card's period keys depend on which job exported the model (see DeployedModel).
function trainedOn(period: Record<string, string> | undefined): string {
  const train = period?.training ?? period?.train
  if (!train) return NA
  if (period?.early_stopping) return `${train} (early stopping ${period.early_stopping})`
  return period?.validation ? `${train} (validated ${period.validation})` : train
}

function DeployedCard({ o }: { o: MlOverview }) {
  const d = o.deployed
  const p = d.report?.available ? d.report.params ?? null : null
  return (
    <Panel flush>
      <PanelHeader title={`${d.model ?? 'CatBoost'} (deployed)`} subtitle={d.model_version ?? undefined} actions={<StatusPill status="ACTIVE" />} />
      <PanelBody>
        <dl className="divide-y divide-line-subtle">
          <Kv label="Algorithm">{d.model}</Kv>
          <Kv label="Max iterations">{String(p?.iterations ?? NA)}</Kv>
          <Kv label="Max depth">{String(p?.depth ?? NA)}</Kv>
          <Kv label="Learning rate">{String(p?.learning_rate ?? NA)}</Kv>
          <Kv label="Trees kept">{d.n_trees ?? NA}</Kv>
          <Kv label="Trained on">{trainedOn(d.training_period)}</Kv>
          <Kv label="Training time">{d.report?.training_seconds != null ? `${d.report.training_seconds.toFixed(1)} s` : NA}</Kv>
          <Kv label="Features">{d.n_features ?? NA}</Kv>
          <Kv label="Forecast rule">{d.forecast_rule ?? NA}</Kv>
          <Kv label="Exported">{d.exported_at ? formatDateTime(d.exported_at) : NA}</Kv>
        </dl>
      </PanelBody>
    </Panel>
  )
}

export default function TrainingPage() {
  const { user } = useAuth()
  const admin = isAdmin(user?.role)
  const runs = useTrainingRuns()
  const start = useStartTraining()
  const toast = useToast()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [outcome, setOutcome] = useState<RetrainResult | null>(null)

  return (
    <MlPage title="ML Intelligence · Training">
      {(o) => {
        const r = o.training_report
        const views = modelViews(o)
        const runList = runs.data?.runs ?? []
        return (
          <>
            {r ? (
              <Panel flush>
                <PanelHeader
                  title="Data split"
                  subtitle={`${count(r.split_total)} labelled district-days from ${count(r.data.observations)} stored observations · ${r.data.districts} districts`}
                />
                <PanelBody className="space-y-4">
                  <SplitBar report={r} />
                  <div className="overflow-x-auto">
                    <table className="w-full text-caption">
                      <caption className="mb-1 text-left text-micro font-semibold uppercase tracking-wider text-content-subtle">
                        Class balance per split ({r.data.label})
                      </caption>
                      <thead className="text-micro uppercase tracking-wider text-content-subtle">
                        <tr>
                          <th scope="col" className="py-1.5 text-left font-medium">Class</th>
                          {(['training', 'validation', 'test'] as const).map((k) => (
                            <th key={k} scope="col" className="py-1.5 text-right font-medium">
                              <span className="inline-flex items-center gap-1.5">
                                <span aria-hidden="true" className="h-2 w-2 rounded-sm" style={{ backgroundColor: SPLIT_COLOUR[k] }} />
                                {k}
                              </span>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line-subtle">
                        {CLASSES.map((c) => (
                          <tr key={c}>
                            <th scope="row" className="py-1.5 text-left font-normal text-content">{c}</th>
                            {(['training', 'validation', 'test'] as const).map((k) => {
                              const n = r.split[k].class_counts[c] ?? 0
                              const share = r.split[k].rows ? (n / r.split[k].rows) * 100 : 0
                              return (
                                <td key={k} className="gv-numeric py-1.5 text-right text-content">
                                  {n.toLocaleString()} <span className="ml-1 text-micro text-content-subtle">({share.toFixed(1)}%)</span>
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-micro text-content-subtle">
                    No district-day reached the Extreme class in this period, so no model can learn or be tested on it.
                    Rare classes (Normal, Severe) are up-weighted during training.
                  </p>
                </PanelBody>
              </Panel>
            ) : (
              <Panel flush>
                <PanelBody>
                  <p className="text-caption text-content-subtle">No training report has been published yet.</p>
                </PanelBody>
              </Panel>
            )}

            <div className="grid gap-4 xl:grid-cols-3">
              {(r?.models ?? []).map((m) => (
                <CandidateCard key={m.key} m={m} version={views.find((v) => v.key === m.key)?.version ?? null} />
              ))}
              {o.deployed.status === 'TRAINED' && <DeployedCard o={o} />}
            </div>

            <Panel flush>
              <PanelHeader
                title="Training history"
                subtitle="Every recorded training, newest first"
                actions={
                  admin ? (
                    <Button size="sm" onClick={() => setConfirmOpen(true)} disabled={start.isPending}>
                      <Play className="h-3.5 w-3.5" aria-hidden="true" /> Train model
                    </Button>
                  ) : undefined
                }
              />
              <div className="overflow-x-auto">
                <table className="w-full text-caption">
                  <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                    <tr>
                      {['Run', 'Models', 'Completed', 'Data', 'Split', 'Status', 'Versions'].map((h) => (
                        <th key={h} scope="col" className="whitespace-nowrap px-4 py-2 text-left font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {runList.map((run) => (
                      <tr key={run.run_id}>
                        <td className="px-4 py-2 font-mono">
                          {run.url ? (
                            <a href={run.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
                              #{run.run_number} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : `#${run.run_number}`}
                        </td>
                        <td className="px-4 py-2">XGBoost (workflow)</td>
                        <td className="whitespace-nowrap px-4 py-2">{run.state === 'COMPLETED' || run.state === 'FAILED' ? formatDateTime(run.updated_at) : '—'}</td>
                        <td className="px-4 py-2 text-content-subtle">extracted at run time</td>
                        <td className="px-4 py-2 text-content-subtle">—</td>
                        <td className="px-4 py-2"><StatusPill status={run.state} /></td>
                        <td className="px-4 py-2 font-mono text-content-subtle">{run.commit ?? '—'}</td>
                      </tr>
                    ))}
                    {r && (
                      <tr>
                        <td className="px-4 py-2 font-mono text-content-muted">{r.run ?? 'latest'}</td>
                        <td className="px-4 py-2">{r.models.map((m) => m.label).join(' + ')}</td>
                        <td className="whitespace-nowrap px-4 py-2">{formatDateTime(r.published_at)}</td>
                        <td className="px-4 py-2">{count(r.split_total)} rows · {formatDay(r.split.training.start)} – {formatDay(r.split.test.end)}</td>
                        <td className="px-4 py-2">75 / 10 / 15</td>
                        <td className="px-4 py-2"><StatusPill status="COMPLETED" /></td>
                        <td className="px-4 py-2 font-mono text-micro">
                          {views.filter((v) => v.role === 'candidate').map((v) => v.version ?? v.label).join(', ')}
                        </td>
                      </tr>
                    )}
                    {o.deployed.status === 'TRAINED' && (
                      <tr>
                        <td className="px-4 py-2 font-mono text-content-muted">original</td>
                        <td className="px-4 py-2">{o.deployed.model} (deployed)</td>
                        <td className="whitespace-nowrap px-4 py-2">{o.deployed.exported_at ? formatDateTime(o.deployed.exported_at) : NA}</td>
                        <td className="px-4 py-2">{count(o.dataset.total_records)} rows · 2016 – 2026</td>
                        <td className="px-4 py-2">by year (2016–22 / 2023 / 2024–26)</td>
                        <td className="px-4 py-2"><StatusPill status="COMPLETED" /></td>
                        <td className="px-4 py-2 font-mono text-micro">{o.deployed.model_version}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <p className="px-4 py-2 text-micro text-content-subtle">
                {runs.data?.configured
                  ? 'Workflow runs are read from GitHub Actions.'
                  : 'Remote workflow runs are not tracked on this deployment (GitHub connection not configured); the runs above were recorded by the training pipeline itself.'}
              </p>
            </Panel>

            {outcome && (
              <div role="status" className={`rounded border p-3 text-caption ${outcome.accepted ? 'border-sev-ok/40 bg-sev-ok-soft' : 'border-sev-watch/40 bg-sev-watch-soft'}`}>
                <p className="font-semibold text-content">{outcome.accepted ? 'Training workflow dispatched' : 'Training was not started'}</p>
                <p className="text-content-muted">
                  {outcome.accepted
                    ? 'GitHub accepted the request; the run appears in the history once it registers.'
                    : 'Remote training is not configured on this deployment, so nothing was dispatched.'}
                </p>
              </div>
            )}

            <ConfirmDialog
              open={confirmOpen}
              onOpenChange={setConfirmOpen}
              title="Start model training?"
              description="Dispatches the repository's training workflow. Nothing trains in your browser."
              confirmLabel="Start training"
              onConfirm={async () => {
                try {
                  const result = await start.mutateAsync()
                  setOutcome(result)
                  if (result.accepted) toast.success('Training workflow dispatched')
                  else toast.info('Training not started', 'Remote training is not configured on this deployment.')
                } catch (error) {
                  toast.error('Training could not be started', apiErrorMessage(error))
                  throw error
                }
              }}
            >
              <dl className="divide-y divide-line-subtle text-caption">
                <Kv label="Model">XGBoost · {o.specification.params.n_estimators} estimators · depth {o.specification.params.max_depth} · learning rate {o.specification.params.learning_rate}</Kv>
                <Kv label="Data">observations and hazard scores extracted from the database at run time</Kv>
                <Kv label="Expected target">TARGET F1 ≥ {o.specification.benchmarks.f1_min}</Kv>
              </dl>
            </ConfirmDialog>
          </>
        )
      }}
    </MlPage>
  )
}
