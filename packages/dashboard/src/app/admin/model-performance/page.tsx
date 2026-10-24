// packages/dashboard/src/app/admin/model-performance/page.tsx
'use client'

// ML Intelligence — Model Overview.
//
// One screen that answers: which model serves forecasts, how the latest
// training run was split, how every model scores on the same test rows, and
// whether any meets the project targets. All values come from
// GET /ml/admin/overview (artifact card, published training report, registry,
// stored forecasts); nothing is estimated here.
import { Info } from 'lucide-react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { bestOnTest, modelViews } from '@/lib/mlModels'
import {
  ComparisonTable,
  count,
  DataFlow,
  MetricDefinitions,
  MlPage,
  ModelStatusCard,
  NotTrained,
  SplitBar,
  TargetVsActual,
} from './components/ml'

export default function ModelOverviewPage() {
  return (
    <MlPage title="ML Intelligence · Model overview">
      {(o) => {
        const views = modelViews(o)
        const r = o.training_report
        const best = bestOnTest(views)
        if (o.deployed.status !== 'TRAINED' && !r) {
          return (
            <Panel flush>
              <NotTrained />
            </Panel>
          )
        }
        return (
          <>
            <ModelStatusCard o={o} views={views} />

            {r ? (
              <Panel flush>
                <PanelHeader
                  title="Latest training run"
                  subtitle={`Published ${formatDateTime(r.published_at)} · ${count(r.data.observations)} observations · ${r.data.districts} districts · ${r.data.features} features`}
                />
                <PanelBody className="space-y-3">
                  <SplitBar report={r} />
                  <p className="flex gap-2 text-micro text-content-subtle">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Split by date, not at random, so the model is always tested on days after the ones it learnt from.
                      The {r.data.horizon_days} days before each cut are left out so no training target overlaps validation. Only 2024–2026
                      observations are stored, so SPI was fitted on all three years (rainfall only, never labels).
                    </span>
                  </p>
                </PanelBody>
              </Panel>
            ) : (
              <Panel flush>
                <PanelHeader title="Latest training run" />
                <PanelBody>
                  <p className="text-caption text-content-subtle">No training report has been published yet.</p>
                </PanelBody>
              </Panel>
            )}

            <Panel flush>
              <PanelHeader
                title="All models on the same test rows"
                subtitle={r ? `${count(r.split.test.rows)} district-days, ${formatDay(r.split.test.start)} – ${formatDay(r.split.test.end)}` : undefined}
              />
              <ComparisonTable o={o} views={views} />
              {best && (
                <p className="border-t border-line-subtle px-4 py-2.5 text-caption text-content">
                  <strong>{best.label}</strong> has the best test F1 macro ({best.current.test?.f1_macro?.toFixed(3)}).{' '}
                  {best.role === 'deployed'
                    ? 'It stays deployed; the new models are kept as candidates with their own forecasts for comparison.'
                    : 'It outperforms the deployed model on these rows; promote it by exporting it as the serving artifact.'}{' '}
                  {r?.data.persistence_accuracy?.test != null &&
                    `For reference, simply repeating today's class scores ${r.data.persistence_accuracy.test.toFixed(3)} accuracy.`}
                </p>
              )}
            </Panel>

            <TargetVsActual o={o} views={views} />
            <DataFlow o={o} views={views} />
            <MetricDefinitions />
          </>
        )
      }}
    </MlPage>
  )
}
