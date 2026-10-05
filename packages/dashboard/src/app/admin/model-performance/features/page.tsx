// packages/dashboard/src/app/admin/model-performance/features/page.tsx
'use client'

// ML Intelligence — Feature Analysis.
//
// The deployed artifact keeps each tree's split features but not the per-leaf
// sample weights CatBoost's own importance needs, so true importance cannot be
// recovered from it. What CAN be read off the trees, exactly, is how often the
// model splits on each input — shown here and named as split usage, never as
// importance. The specification features are mapped to the model's inputs.
import { useState } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { MlPage, NotTrained } from '../components/ml'

export default function FeaturesPage() {
  const [showAll, setShowAll] = useState(false)
  return (
    <MlPage title="ML Intelligence · Feature analysis">
      {(o) => {
        const d = o.deployed
        if (d.status !== 'TRAINED' || !d.split_usage) {
          return (
            <Panel flush>
              <PanelBody>
                <p className="text-caption text-content-subtle">
                  Feature importance is unavailable until a trained model is evaluated.
                </p>
              </PanelBody>
              <NotTrained what="feature analysis" />
            </Panel>
          )
        }
        const usage = d.split_usage
        const used = usage.filter((u) => u.splits > 0)
        const unused = usage.filter((u) => u.splits === 0)
        const shown = showAll ? used : used.slice(0, 15)
        const max = used[0]?.share ?? 1
        return (
          <>
            <Panel flush>
              <PanelHeader
                title="Feature usage by the deployed model"
                subtitle={`Share of all ${d.n_trees} trees' splits made on each input · ${used.length} of ${d.n_features} inputs used`}
              />
              <PanelBody>
                <div className="mb-3 rounded border border-line bg-surface-sunken/60 p-2.5 text-caption text-content-muted">
                  Feature importance (CatBoost’s prediction-value change) is unavailable: the deployed artifact does not keep
                  the leaf weights it needs. This chart is split usage — how often the model consults each input — a
                  structural measure, not a ranking of influence.
                </div>
                <ol className="space-y-1.5">
                  {shown.map((u) => (
                    <li key={u.feature} className="grid grid-cols-[2rem_minmax(8rem,14rem)_1fr_5.5rem] items-center gap-3 text-caption">
                      <span className="gv-numeric text-right text-content-subtle">{u.rank}</span>
                      <span className="truncate font-mono text-content" title={u.feature}>{u.feature}</span>
                      <span className="h-2 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
                        <span className="block h-full rounded-full bg-brand" style={{ width: `${(u.share / max) * 100}%` }} />
                      </span>
                      <span className="gv-numeric text-right text-content-muted">
                        {(u.share * 100).toFixed(1)}%
                        <span className="block text-micro text-content-subtle">{u.splits} splits</span>
                      </span>
                    </li>
                  ))}
                </ol>
                {used.length > 15 && (
                  <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="mt-3 text-caption text-brand hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    {showAll ? 'Show top 15' : `Show all ${used.length} used inputs`}
                  </button>
                )}
                {unused.length > 0 && (
                  <p className="mt-3 text-micro text-content-subtle">
                    Never split on: {unused.map((u) => u.feature).join(', ')}.
                  </p>
                )}
              </PanelBody>
            </Panel>

            <Panel flush>
              <PanelHeader title="Specification features in the deployed model" subtitle="How the documented inputs map onto the model's columns" />
              <div className="overflow-x-auto">
                <table className="w-full text-caption">
                  <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                    <tr>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Feature</th>
                      <th scope="col" className="px-4 py-2 text-left font-medium">Model columns</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Split share</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">Best rank</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {o.feature_availability.rows.map((r) => {
                      const rows = usage.filter((u) => r.model_columns.includes(u.feature))
                      const share = rows.reduce((a, u) => a + u.share, 0)
                      const ranks = rows.map((u) => u.rank).filter((x): x is number => x != null)
                      return (
                        <tr key={r.feature}>
                          <th scope="row" className="px-4 py-2 text-left font-medium text-content">{r.feature}</th>
                          <td className="px-4 py-2 font-mono text-micro text-content-muted">
                            {r.model_columns.length ? r.model_columns.join(', ') : <span className="font-sans text-content-subtle">Not an input of the deployed model</span>}
                          </td>
                          <td className="gv-numeric px-4 py-2 text-right text-content">{r.in_model ? `${(share * 100).toFixed(1)}%` : '—'}</td>
                          <td className="gv-numeric px-4 py-2 text-right text-content">{ranks.length ? Math.min(...ranks) : '—'}</td>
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
