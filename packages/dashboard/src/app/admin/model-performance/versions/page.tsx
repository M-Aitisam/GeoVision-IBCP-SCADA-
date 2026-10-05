// packages/dashboard/src/app/admin/model-performance/versions/page.tsx
'use client'

// ML Intelligence — Model Versions.
//
// The loaded artifact (ACTIVE), every gv_model_versions row, and any version
// that only appears on stored forecasts. Nothing else: a version that was never
// trained or registered is not listed.
import { Panel, PanelHeader } from '@/components/ui/Card'
import { EmptyState } from '@/components/ui/States'
import { formatDateTime } from '@/lib/dateRange'
import { fx, MlPage, StatusPill } from '../components/ml'

function params(p: Record<string, unknown> | null): string {
  if (!p) return '—'
  const keep = ['depth', 'learning_rate', 'iterations', 'n_estimators', 'max_depth', 'l2_leaf_reg']
  const parts = Object.entries(p)
    .filter(([k]) => keep.includes(k))
    .map(([k, v]) => `${k.replace(/_/g, ' ')} ${String(v)}`)
  return parts.length ? parts.join(' · ') : '—'
}

export default function VersionsPage() {
  return (
    <MlPage title="ML Intelligence · Model versions">
      {(o) => (
        <Panel flush>
          <PanelHeader title="Model versions" subtitle={`${o.versions.length} version(s) known to this deployment`} />
          {o.versions.length === 0 ? (
            <EmptyState title="No model versions" description="No artifact is loaded and none is registered." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-caption">
                <thead className="bg-canvas/50 text-micro uppercase tracking-wider text-content-subtle">
                  <tr>
                    {['Model version', 'Training date', 'Dataset', 'Algorithm', 'Parameters', 'Evaluation', 'Performance', 'Forecasts', 'Status'].map((h) => (
                      <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {o.versions.map((v) => (
                    <tr key={v.model_version} className={v.status === 'ACTIVE' ? 'bg-brand/5' : undefined}>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-content">
                        {v.model_version}
                        {!v.registered && <span className="block font-sans text-micro text-content-subtle">not in model registry</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{v.trained_at ? formatDateTime(v.trained_at) : '—'}</td>
                      <td className="px-3 py-2 text-content-muted">
                        {v.dataset
                          ? Object.entries(v.dataset)
                              .filter(([, x]) => x)
                              .map(([k, x]) => `${k} ${x}`)
                              .join(' · ') || '—'
                          : '—'}
                      </td>
                      <td className="px-3 py-2">{v.algorithm ?? '—'}</td>
                      <td className="px-3 py-2 text-content-muted">{params(v.parameters)}</td>
                      <td className="px-3 py-2">{v.evaluation}</td>
                      <td className="gv-numeric whitespace-nowrap px-3 py-2">
                        {v.performance
                          ? [
                              v.performance.f1_macro != null ? `F1 macro ${fx(v.performance.f1_macro)}` : null,
                              v.performance.accuracy != null ? `acc ${fx(v.performance.accuracy)}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')
                          : '—'}
                      </td>
                      <td className="gv-numeric px-3 py-2 text-right">{v.forecasts.toLocaleString()}</td>
                      <td className="px-3 py-2">
                        <StatusPill status={v.status} />
                        {v.registry_status && <span className="block text-micro text-content-subtle">registry: {v.registry_status}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="px-4 py-2 text-micro text-content-subtle">
            ACTIVE is the artifact the API has loaded. Versions are content hashes of the model, so a re-export with any
            change gets a new version and earlier forecasts stay attached to the version that produced them. The{' '}
            {o.specification.model} specification model has no version until it is trained.
          </p>
        </Panel>
      )}
    </MlPage>
  )
}
