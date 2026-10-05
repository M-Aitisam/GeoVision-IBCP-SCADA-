// packages/dashboard/src/app/admin/model-performance/training/page.tsx
'use client'

// ML Intelligence — Training.
//
// Training never runs in the browser or the API process. "Train model" reuses
// POST /ml/retrain, which dispatches the repository's ml-training workflow (the
// XGBoost specification pipeline) to GitHub Actions. Status and history are
// read back from that workflow's runs; with no GitHub connection configured,
// the page says training is not tracked rather than showing a made-up state.
// No progress percentage exists anywhere in that chain, so none is shown.
import { ExternalLink, Play } from 'lucide-react'
import { useEffect, useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useStartTraining, useTrainingRuns } from '@/hooks/useMlAdmin'
import { formatDateTime } from '@/lib/dateRange'
import { isAdmin } from '@/lib/roles'
import type { MlOverview, TrainingRun } from '@/services/api/mlAdminApi'
import type { RetrainResult } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import { count, MlPage, NA, StatusPill, Value } from '../components/ml'

function elapsed(fromIso: string | null, now: number): string | null {
  if (!fromIso) return null
  const ms = now - new Date(fromIso).getTime()
  if (Number.isNaN(ms) || ms < 0) return null
  const m = Math.floor(ms / 60000)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

function Kv({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-3 py-1.5 text-caption">
      <dt className="text-content-subtle">{label}</dt>
      <dd className="text-content">{children}</dd>
    </div>
  )
}

function TrainingConfig({ o }: { o: MlOverview }) {
  const s = o.specification
  return (
    <Panel flush>
      <PanelHeader title="Training configuration" subtitle="Specification model — what “Train model” runs" />
      <PanelBody>
        <dl className="divide-y divide-line-subtle">
          <Kv label="Model">Drought Prediction {s.model}</Kv>
          <Kv label="Estimators">{s.params.n_estimators}</Kv>
          <Kv label="Max depth">{s.params.max_depth}</Kv>
          <Kv label="Learning rate">{s.params.learning_rate}</Kv>
          <Kv label="Validation">{s.validation}</Kv>
          <Kv label="Target">{s.target}</Kv>
          <Kv label="Features">
            <ul className="flex flex-wrap gap-1">
              {s.features.map((f) => (
                <li key={f} className="rounded-sm border border-line px-1.5 py-0.5 text-micro">{f}</li>
              ))}
            </ul>
          </Kv>
          <Kv label="Expected target">
            TARGET R² &gt; {s.benchmarks.r2_min.toFixed(2)}, F1 ≥ {s.benchmarks.f1_min.toFixed(2)} (benchmarks, not results)
          </Kv>
        </dl>
        {o.deployed.report?.available && o.deployed.report.params && (
          <p className="mt-3 border-t border-line-subtle pt-3 text-micro text-content-subtle">
            The deployed {o.deployed.model} model was trained by the offline research pipeline with:{' '}
            {Object.entries(o.deployed.report.params)
              .filter(([k]) => ['depth', 'learning_rate', 'iterations', 'l2_leaf_reg', 'early_stopping_rounds'].includes(k))
              .map(([k, v]) => `${k.replace(/_/g, ' ')} ${String(v)}`)
              .join(' · ')}
            {o.deployed.best_iteration ? ` (stopped at iteration ${o.deployed.best_iteration})` : ''}.
          </p>
        )}
      </PanelBody>
    </Panel>
  )
}

function TrainingStatus({
  o,
  runs,
  loading,
  error,
  configured,
  detail,
  onRetry,
}: {
  o: MlOverview
  runs: TrainingRun[]
  loading: boolean
  error: unknown
  configured: boolean
  detail: string | null
  onRetry: () => void
}) {
  const [now, setNow] = useState(() => Date.now())
  const latest = runs[0]
  const running = latest && (latest.state === 'QUEUED' || latest.state === 'TRAINING')
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [running])

  return (
    <Panel flush>
      <PanelHeader
        title="Training status"
        subtitle="Latest run of the training workflow"
        actions={latest ? <StatusPill status={latest.state} /> : <StatusPill status={configured ? 'NOT_STARTED' : 'UNKNOWN'} />}
      />
      <PanelBody>
        {loading ? (
          <PanelLoading rows={3} />
        ) : error ? (
          <ErrorState title="Unable to read training runs." message={apiErrorMessage(error)} onRetry={onRetry} />
        ) : !configured ? (
          <p className="text-caption text-content-muted">
            Not tracked. {detail} The last recorded training is the deployed {o.deployed.model ?? 'model'}, exported{' '}
            {o.deployed.exported_at ? formatDateTime(o.deployed.exported_at) : NA}.
          </p>
        ) : !latest ? (
          <p className="text-caption text-content-muted">Not started. {detail}</p>
        ) : (
          <dl className="divide-y divide-line-subtle">
            <Kv label="State">
              {running ? (
                // The workflow reports no progress, so neither does this page.
                <span className="font-medium text-content">{latest.state === 'QUEUED' ? 'Queued' : 'Training in progress'}</span>
              ) : (
                <StatusPill status={latest.state} />
              )}
            </Kv>
            <Kv label="Current stage">
              {latest.state === 'TRAINING'
                ? 'Workflow running (extract → features → train → evaluate); per-step progress is not reported'
                : latest.github_status}
            </Kv>
            <Kv label="Started">{latest.started_at ? formatDateTime(latest.started_at) : NA}</Kv>
            <Kv label={running ? 'Elapsed' : 'Finished'}>
              {running ? elapsed(latest.started_at, now) ?? NA : latest.updated_at ? formatDateTime(latest.updated_at) : NA}
            </Kv>
            <Kv label="Dataset">Training rows are extracted from the live database at run time</Kv>
          </dl>
        )}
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
        const s = o.specification
        const ds = o.dataset
        const runList = runs.data?.runs ?? []
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="max-w-2xl text-caption text-content-muted">
                Training runs as a GitHub Actions workflow, never in the browser. The page reports only states that
                workflow confirms.
              </p>
              {admin ? (
                <Button onClick={() => setConfirmOpen(true)} disabled={start.isPending}>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Train model
                </Button>
              ) : (
                <p className="text-caption text-content-subtle">Training controls require the admin role.</p>
              )}
            </div>

            {outcome && (
              <div
                role="status"
                className={`rounded border p-3 text-caption ${outcome.accepted ? 'border-sev-ok/40 bg-sev-ok-soft' : 'border-sev-watch/40 bg-sev-watch-soft'}`}
              >
                <p className="font-semibold text-content">
                  {outcome.accepted ? 'Training workflow dispatched' : 'Training was not started'}
                </p>
                <p className="text-content-muted">
                  {outcome.accepted
                    ? 'GitHub accepted the request. The run appears below once the workflow registers it.'
                    : 'Remote training is not configured on this deployment, so nothing was dispatched. An administrator with repository access can run the specification pipeline manually.'}
                </p>
              </div>
            )}

            <div className="grid gap-4 xl:grid-cols-2">
              <TrainingConfig o={o} />
              <TrainingStatus
                o={o}
                runs={runList}
                loading={runs.isLoading}
                error={runs.isError ? runs.error : null}
                configured={runs.data?.configured ?? o.training.dispatch_configured}
                detail={runs.data?.detail ?? null}
                onRetry={() => runs.refetch()}
              />
            </div>

            <Panel flush>
              <PanelHeader title="Dataset" subtitle={`Deployed model's training data · ${ds.unit}`} />
              <PanelBody>
                <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  {(
                    [
                      ['Total records', count(ds.total_records)],
                      ['Training', count(ds.training_records)],
                      ['Validation', count(ds.validation_records)],
                      ['Test', count(ds.test_records)],
                      ['Feature count', count(ds.feature_count)],
                      ['Missing values', count(ds.missing_values)],
                      ['Date range', ds.period ? `${ds.period.train.split(' ')[0]} – ${ds.period.test.split(' .. ').pop()}` : null],
                      ['District count', count(ds.district_count)],
                    ] as const
                  ).map(([label, v]) => (
                    <div key={label}>
                      <dt className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{label}</dt>
                      <dd className="gv-numeric text-sm font-semibold text-content">
                        <Value v={v} />
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="mt-3 text-micro text-content-subtle">
                  Spatial unit is the district; there is no tehsil count because no tehsil boundaries exist. The pipeline
                  report does not record missing-value counts. District count is from stored forecasts.
                </p>
              </PanelBody>
            </Panel>

            <Panel flush>
              <PanelHeader
                title="Feature availability"
                subtitle={
                  o.feature_availability.source
                    ? `Inputs present in ${count(o.feature_availability.source.records)} stored forecast input rows${
                        o.feature_availability.source.is_loaded_version
                          ? ''
                          : ` (from previous version ${o.feature_availability.source.source_version})`
                      }`
                    : 'No stored forecast inputs to inspect'
                }
              />
              <div className="overflow-x-auto">
                <table className="w-full text-caption">
                  <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                    <tr>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Feature</th>
                      <th scope="col" className="px-4 py-2 text-left font-medium">In deployed model</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Values present</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Missing</th>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {o.feature_availability.rows.map((r) => (
                      <tr key={r.feature}>
                        <th scope="row" className="px-4 py-2 text-left font-medium text-content">
                          {r.feature}
                          {r.model_columns.length > 0 && (
                            <span className="block font-mono text-micro font-normal text-content-subtle">
                              {r.model_columns.join(', ')}
                            </span>
                          )}
                        </th>
                        <td className="px-4 py-2 text-content-muted">{r.in_model ? 'Yes' : 'No'}</td>
                        <td className="gv-numeric px-4 py-2 text-right text-content"><Value v={r.in_model ? count(r.present) : null} fallback="—" /></td>
                        <td className="gv-numeric px-4 py-2 text-right text-content"><Value v={r.in_model ? count(r.missing) : null} fallback="—" /></td>
                        <td className="px-4 py-2">
                          {!r.in_model ? (
                            <span className="text-content-subtle">
                              Not used by the deployed model{r.feature.startsWith('Tehsil') ? ' (no tehsil boundaries)' : ''}
                            </span>
                          ) : r.present == null ? (
                            <span className="text-content-subtle">{NA}</span>
                          ) : r.missing === 0 ? (
                            <span className="text-sev-ok">Complete</span>
                          ) : (
                            <span className="text-sev-watch">Gaps</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>

            <Panel flush>
              <PanelHeader title="Training history" subtitle="Runs of the training workflow, and the training behind the deployed artifact" />
              <div className="overflow-x-auto">
                <table className="w-full text-caption">
                  <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                    <tr>
                      {['Run ID', 'Model', 'Started', 'Completed', 'Dataset', 'Status', 'Version', 'Evaluation'].map((h) => (
                        <th key={h} scope="col" className="whitespace-nowrap px-4 py-2 text-left font-medium">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {runList.map((r) => (
                      <tr key={r.run_id}>
                        <td className="px-4 py-2 font-mono text-content">
                          {r.url ? (
                            <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
                              #{r.run_number} <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          ) : (
                            `#${r.run_number}`
                          )}
                        </td>
                        <td className="px-4 py-2">{s.model} (specification)</td>
                        <td className="whitespace-nowrap px-4 py-2">{r.started_at ? formatDateTime(r.started_at) : NA}</td>
                        <td className="whitespace-nowrap px-4 py-2">{r.state === 'COMPLETED' || r.state === 'FAILED' ? formatDateTime(r.updated_at) : '—'}</td>
                        <td className="px-4 py-2 text-content-subtle">extracted at run time</td>
                        <td className="px-4 py-2"><StatusPill status={r.state} /></td>
                        <td className="px-4 py-2 font-mono text-content-subtle">{r.commit ?? '—'}</td>
                        <td className="px-4 py-2 text-content-subtle">{r.state === 'COMPLETED' ? 'evaluate_model step ran' : '—'}</td>
                      </tr>
                    ))}
                    {o.deployed.status === 'TRAINED' && (
                      <tr>
                        <td className="px-4 py-2 font-mono text-content-subtle">offline</td>
                        <td className="px-4 py-2">{o.deployed.model} (deployed)</td>
                        <td className="px-4 py-2 text-content-subtle">{NA}</td>
                        <td className="whitespace-nowrap px-4 py-2">{o.deployed.exported_at ? formatDateTime(o.deployed.exported_at) : NA}</td>
                        <td className="px-4 py-2">{count(ds.total_records) ?? NA}</td>
                        <td className="px-4 py-2"><StatusPill status="COMPLETED" /></td>
                        <td className="px-4 py-2 font-mono">{o.deployed.model_version}</td>
                        <td className="px-4 py-2">{o.deployed.metrics ? 'Evaluated (train / validation / test)' : 'Not evaluated'}</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {runList.length === 0 && (
                <p className="px-4 pb-3 text-micro text-content-subtle">
                  {runs.data?.detail ?? 'No workflow runs recorded.'} Start and finish times of the offline training run were
                  not recorded; the export time is shown as its completion.
                </p>
              )}
            </Panel>

            <ConfirmDialog
              open={confirmOpen}
              onOpenChange={setConfirmOpen}
              title="Start model training?"
              description="This dispatches the training workflow. Nothing trains in your browser."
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
                <Kv label="Model">Drought Prediction {s.model}</Kv>
                <Kv label="Dataset">Observations and hazard scores extracted from the database at run time</Kv>
                <Kv label="Features">{s.features.join(', ')}</Kv>
                <Kv label="Parameters">
                  {s.params.n_estimators} estimators · depth {s.params.max_depth} · learning rate {s.params.learning_rate}
                </Kv>
                <Kv label="Validation">{s.validation}</Kv>
                <Kv label="Expected target">TARGET R² &gt; {s.benchmarks.r2_min}, F1 ≥ {s.benchmarks.f1_min}</Kv>
              </dl>
              <p className="mt-2 text-micro text-content-subtle">
                This trains the specification model. It does not replace the deployed {o.deployed.model ?? ''} forecast model.
              </p>
            </ConfirmDialog>
          </>
        )
      }}
    </MlPage>
  )
}
