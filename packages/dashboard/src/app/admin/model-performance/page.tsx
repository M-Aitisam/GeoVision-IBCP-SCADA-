// packages/dashboard/src/app/admin/model-performance/page.tsx
'use client'

// ML Intelligence — Model Overview.
//
// Everything comes from GET /ml/admin/overview: the deployed CatBoost
// forecast's artifact and model card, the XGBoost specification model's state,
// the model registry and stored forecasts. Target benchmarks are labelled as
// targets and compared only with measured values; nothing is estimated.
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { formatDateTime } from '@/lib/dateRange'
import {
  count,
  DataFlow,
  fx,
  MetricDefinitions,
  MlPage,
  ModelStatusCard,
  NA,
  NotTrained,
  StatusPill,
  TargetVsActual,
  Value,
} from './components/ml'

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[10rem_1fr] gap-3 py-1.5 text-caption">
      <dt className="text-content-subtle">{label}</dt>
      <dd className="min-w-0 break-words text-content">{children}</dd>
    </div>
  )
}

export default function ModelOverviewPage() {
  return (
    <MlPage title="ML Intelligence · Model overview">
      {(o) => {
        const d = o.deployed
        const s = o.specification
        const report = d.report
        return (
          <>
            <ModelStatusCard o={o} />

            <div className="grid gap-4 xl:grid-cols-2">
              <Panel flush>
                <PanelHeader
                  title="Deployed forecast model"
                  subtitle="Serves the 14-day drought forecasts"
                  actions={<StatusPill status={d.status} />}
                />
                <PanelBody>
                  {d.status !== 'TRAINED' ? (
                    <NotTrained />
                  ) : (
                    <dl className="divide-y divide-line-subtle">
                      <Row label="Model">Drought Prediction Model</Row>
                      <Row label="Algorithm">{d.model}</Row>
                      <Row label="Purpose"><Value v={d.task} /></Row>
                      <Row label="Target label"><Value v={d.label} /></Row>
                      <Row label="Version"><span className="font-mono">{d.model_version}</span></Row>
                      <Row label="Training date"><Value v={d.exported_at ? formatDateTime(d.exported_at) : null} /></Row>
                      <Row label="Dataset size">
                        <Value v={o.dataset.total_records != null ? `${count(o.dataset.total_records)} ${o.dataset.unit}` : null} />
                      </Row>
                      <Row label="Number of features">{d.n_features}</Row>
                      <Row label="Training duration">
                        <Value v={report?.training_seconds != null ? `${Math.round(report.training_seconds)} s (kept seed ${d.kept_seed})` : null} />
                      </Row>
                      <Row label="Validation method">
                        Chronological split — train {d.training_period?.train}, validate {d.training_period?.validation}, test{' '}
                        {d.training_period?.test}
                      </Row>
                      <Row label="Last evaluation date">
                        <Value v={d.exported_at ? `${formatDateTime(d.exported_at)} (model card at export)` : null} />
                      </Row>
                      <Row label="Test F1 (macro / weighted)">
                        {fx(d.metrics?.test_served?.f1_macro) ?? NA} / {fx(d.metrics?.test_served?.f1_weighted) ?? NA}
                      </Row>
                    </dl>
                  )}
                </PanelBody>
              </Panel>

              <Panel flush>
                <PanelHeader
                  title="Specification model"
                  subtitle="The documented project scope (scripts/train_xgboost.py)"
                  actions={<StatusPill status={s.status} />}
                />
                <PanelBody>
                  <dl className="divide-y divide-line-subtle">
                    <Row label="Algorithm">{s.model}</Row>
                    <Row label="Purpose">{s.purpose}</Row>
                    <Row label="Parameters">
                      {s.params.n_estimators} estimators · max depth {s.params.max_depth} · learning rate {s.params.learning_rate}
                    </Row>
                    <Row label="Validation">{s.validation}</Row>
                    <Row label="Features">{s.features.join(', ')}</Row>
                    <Row label="Status">
                      {s.status === 'TRAINED' ? (
                        `Trained${s.trained_at ? ` ${formatDateTime(s.trained_at)}` : ''}`
                      ) : (
                        <span className="text-content-muted">
                          Not trained. No artifact has been produced by its pipeline yet; its metrics will appear here once
                          one is.
                        </span>
                      )}
                    </Row>
                  </dl>
                  <Link
                    href="/admin/model-performance/training"
                    className="mt-2 inline-flex items-center gap-1 text-caption text-brand hover:underline"
                  >
                    Training configuration <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </PanelBody>
              </Panel>
            </div>

            <TargetVsActual o={o} />

            <DataFlow o={o} />

            {d.notes && d.notes.length > 0 && (
              <Panel flush>
                <PanelHeader title="Model card notes" subtitle="Written by the training pipeline at export" />
                <PanelBody>
                  <ul className="list-disc space-y-1 pl-5 text-caption text-content-muted">
                    {d.notes.map((n) => (
                      // Notes cite pipeline report files ("(see results/...)");
                      // file locations stay out of the UI.
                      <li key={n}>{n.replace(/\s*\(see [^)]*\)/g, '')}</li>
                    ))}
                  </ul>
                </PanelBody>
              </Panel>
            )}

            <MetricDefinitions />
          </>
        )
      }}
    </MlPage>
  )
}
