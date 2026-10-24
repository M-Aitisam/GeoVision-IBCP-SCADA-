// packages/dashboard/src/app/admin/model-performance/features/page.tsx
'use client'

// ML Intelligence — Feature Analysis.
//
// For the newly trained models: feature importance from each model's own
// library (XGBoost gain; CatBoost PredictionValuesChange), published with the
// training report. For the deployed model the exported artifact lacks the leaf
// weights importance needs, so it shows split usage — how often its trees
// consult each input — and says so.
import { useState } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { horizonText } from '@/lib/forecast'
import { modelViews, type ModelKey } from '@/lib/mlModels'
import { MlPage, ModelPicker, NotTrained } from '../components/ml'

interface Row {
  feature: string
  share: number
  rank: number | null
  detail?: string
}

/** Plain-language names for the most common inputs; the code name stays visible. */
const FRIENDLY: Record<string, string> = {
  rain_carryover: 'Rain carried over from recent weeks',
  score_vs_clim: 'Drought score vs seasonal normal',
  score_clim_now: 'Seasonal normal drought score (today)',
  score_clim_change: 'Expected seasonal change in score',
  day_of_year: 'Day of year',
  season: 'Season',
  month: 'Month',
  spi_3month: 'SPI-3 (rainfall anomaly)',
  drought_score: 'Current drought score',
  drought_class: 'Current drought class',
  ndvi: 'NDVI (vegetation)',
  evi: 'EVI (vegetation)',
  ndvi_anomaly: 'NDVI anomaly',
  lst_anomaly: 'Land-surface temperature anomaly',
  lst_clim_anomaly: 'LST vs climatology',
}

/** The inputs that look `horizon` ahead (ml-pipeline preprocess/horizon.py) say how far. */
function friendlyName(feature: string, horizon: string | null): string {
  if (feature === 'score_clim_ahead') return `Seasonal normal drought score (${horizon ? `in ${horizon}` : 'at the forecast date'})`
  if (feature === 'rain_clim_next') return `Normal rainfall for the next ${horizon ?? 'forecast period'}`
  return FRIENDLY[feature] ?? feature
}

export default function FeaturesPage() {
  const [choice, setChoice] = useState<ModelKey | null>(null)
  const [showAll, setShowAll] = useState(false)
  return (
    <MlPage title="ML Intelligence · Feature analysis">
      {(o) => {
        const views = modelViews(o)
        if (views.length === 0) {
          return (
            <Panel flush>
              <PanelBody>
                <p className="text-caption text-content-subtle">Feature importance is unavailable until a trained model is evaluated.</p>
              </PanelBody>
              <NotTrained what="feature analysis" />
            </Panel>
          )
        }
        const v = views.find((x) => x.key === choice) ?? views.find((x) => x.role === 'candidate') ?? views[0]
        const candidate = o.training_report?.models.find((m) => m.key === v.key)
        let rows: Row[] = []
        let method = ''
        let explainer = ''
        if (v.role === 'candidate' && candidate) {
          rows = candidate.feature_importance.map((f) => ({ feature: f.feature, share: f.share, rank: f.rank }))
          method = candidate.importance_method
          explainer =
            'Share of the model’s total importance. Higher means the input changed the predictions more. It shows association learnt from data, not cause.'
        } else {
          rows = (o.deployed.split_usage ?? [])
            .filter((u) => u.splits > 0)
            .map((u) => ({ feature: u.feature, share: u.share, rank: u.rank, detail: `${u.splits} splits` }))
          method = 'split usage (structural)'
          explainer =
            'True importance is unavailable for the deployed model: its exported file keeps no leaf weights. This is how often its trees split on each input — a structural measure, not influence.'
        }
        const shown = showAll ? rows : rows.slice(0, 15)
        // A new candidate was trained at the report's horizon; the deployed model at its artifact's.
        const horizon = horizonText(v.role === 'candidate' ? o.training_report?.data.horizon_days : o.deployed.horizon_days)
        const max = rows[0]?.share || 1
        return (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <ModelPicker views={views} value={v.key} onChange={(k) => { setChoice(k); setShowAll(false) }} />
              <p className="text-micro text-content-subtle">Method: {method}</p>
            </div>

            <Panel flush>
              <PanelHeader title={`What drives ${v.label}`} subtitle={`${rows.length} inputs ranked`} />
              <PanelBody>
                <p className="mb-3 rounded border border-line bg-surface-sunken/60 p-2.5 text-caption text-content-muted">{explainer}</p>
                <ol className="space-y-1.5">
                  {shown.map((r) => (
                    <li key={r.feature} className="grid grid-cols-[2rem_minmax(10rem,18rem)_1fr_5rem] items-center gap-3 text-caption">
                      <span className="gv-numeric text-right text-content-subtle">{r.rank}</span>
                      <span className="min-w-0">
                        <span className="block truncate text-content" title={friendlyName(r.feature, horizon)}>
                          {friendlyName(r.feature, horizon)}
                        </span>
                        <span className="block truncate font-mono text-micro text-content-subtle">{r.feature}</span>
                      </span>
                      <span className="h-2 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                        <span className="block h-full rounded-full bg-brand" style={{ width: `${(r.share / max) * 100}%` }} />
                      </span>
                      <span className="gv-numeric text-right text-content">
                        {(r.share * 100).toFixed(1)}%
                        {r.detail && <span className="block text-micro text-content-subtle">{r.detail}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
                {rows.length > 15 && (
                  <button
                    type="button"
                    onClick={() => setShowAll((x) => !x)}
                    className="mt-3 text-caption text-brand hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    {showAll ? 'Show top 15' : `Show all ${rows.length}`}
                  </button>
                )}
              </PanelBody>
            </Panel>

            <Panel flush>
              <PanelHeader title="Project specification features" subtitle="How the documented inputs map onto the models’ columns" />
              <div className="overflow-x-auto">
                <table className="w-full text-caption">
                  <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                    <tr>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Feature</th>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Model columns</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Combined share ({v.label})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {o.feature_availability.rows.map((f) => {
                      const share = rows.filter((r) => f.model_columns.includes(r.feature)).reduce((a, r) => a + r.share, 0)
                      return (
                        <tr key={f.feature}>
                          <th scope="row" className="px-4 py-2 text-left font-medium text-content">{f.feature}</th>
                          <td className="px-4 py-2 font-mono text-micro text-content-muted">
                            {f.model_columns.length ? f.model_columns.join(', ') : <span className="font-sans text-content-subtle">Not a model input</span>}
                          </td>
                          <td className="gv-numeric px-4 py-2 text-right text-content">{f.in_model ? `${(share * 100).toFixed(1)}%` : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Panel>
          </>
        )
      }}
    </MlPage>
  )
}
