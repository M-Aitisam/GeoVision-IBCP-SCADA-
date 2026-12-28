// packages/dashboard/src/components/drought/LandDroughtPanel.tsx
'use client'

// Land-level (1 km) wheat drought for one district: the latest warning, the
// district's squares on a map, and every past season's warning next to what
// actually happened to the harvest. Kharif shows conditions only.
//
// `base` picks the API mount: 'officer' for field officers, 'features' for
// super admins and operators. The backend scopes both to the caller.
import dynamic from 'next/dynamic'
import { useMemo } from 'react'

import Badge from '@/components/ui/Badge'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useKharifConditions, useWheatHistory, useWheatSquares } from '@/hooks/useLandDrought'
import {
  LAND_LEVELS,
  LEVEL_OBSERVED_LOSS_RATE,
  VERDICT_LABEL,
  landLevelColour,
  landLevelLabel,
  pct,
  warningVerdict,
  yieldOutcome,
} from '@/lib/landDrought'
import type { LandDroughtBase } from '@/services/api/landDroughtApi'
import { apiErrorMessage } from '@/utils/axios'

const LandSquaresMap = dynamic(() => import('./LandSquaresMap'), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-full items-center justify-center text-caption text-content-subtle">
      Loading map…
    </div>
  ),
})

function LevelDot({ level }: { level: string }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: landLevelColour(level) }} />
}

export default function LandDroughtPanel({
  regionId,
  base,
  districtName,
}: {
  regionId: string | null
  base: LandDroughtBase
  districtName?: string | null
}) {
  const history = useWheatHistory(base, regionId)
  const squares = useWheatSquares(base, regionId)
  const kharif = useKharifConditions(base)

  const latest = history.data?.items.at(-1) ?? null
  const counts = useMemo(() => {
    const c: Record<string, number> = { normal: 0, watch: 0, warning: 0, severe: 0 }
    for (const q of squares.data?.items ?? []) c[q.risk_level] = (c[q.risk_level] ?? 0) + 1
    return c
  }, [squares.data])
  const kharifRow = kharif.data?.items.find((k) => k.region_id === regionId) ?? null
  const mapSquares = useMemo(
    () => (squares.data?.items ?? []).map((q) => ({ ...q, p: q.p_drought })),
    [squares.data],
  )

  if (!regionId) {
    return (
      <Panel flush>
        <EmptyState title="Select a district" description="Pick a district to see its 1 km wheat drought map." />
      </Panel>
    )
  }
  if (history.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (history.isError) {
    return (
      <Panel flush>
        <ErrorState title="Unable to load the land drought results." message={apiErrorMessage(history.error)}
          onRetry={() => history.refetch()} />
      </Panel>
    )
  }

  const pastRows = [...(history.data?.items ?? [])].reverse()

  return (
    <div className="space-y-4">
      <Panel flush>
        <PanelHeader
          title={`Wheat drought risk by 1 km farmland square${districtName ? ` — ${districtName}` : ''}`}
          subtitle={latest ? `Harvest ${latest.harvest_year} · issued ${latest.issued_on} · model ${history.data?.model_version}` : undefined}
        />
        <PanelBody>
          {latest ? (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
              <div className="h-[26rem] overflow-hidden rounded border border-line">
                {squares.isLoading ? (
                  <PanelLoading rows={6} />
                ) : squares.isError ? (
                  <ErrorState title="Unable to load the squares." message={apiErrorMessage(squares.error)}
                    onRetry={() => squares.refetch()} />
                ) : (squares.data?.count ?? 0) === 0 ? (
                  <EmptyState title="No squares for this season" description="This district has no farmland squares in the latest published season." />
                ) : (
                  <LandSquaresMap squares={mapSquares} />
                )}
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone={latest.risk_level === 'severe' ? 'critical' : latest.risk_level === 'warning' ? 'high' : latest.risk_level === 'watch' ? 'watch' : 'ok'}>
                    {landLevelLabel(latest.risk_level)}
                  </Badge>
                  <span className="gv-numeric text-lg font-semibold">{pct(latest.p_drought)}</span>
                  <span className="text-caption text-content-subtle">chance of a drought loss</span>
                </div>
                {latest.main_driver && latest.risk_level !== 'normal' && (
                  <p className="text-caption">Main reason: <span className="font-medium">{latest.main_driver}</span></p>
                )}
                <ul className="space-y-1" aria-label="Squares per level">
                  {LAND_LEVELS.slice().reverse().map((l) => (
                    <li key={l} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2"><LevelDot level={l} />{landLevelLabel(l)}</span>
                      <span className="gv-numeric text-content-muted">{counts[l].toLocaleString()} squares</span>
                    </li>
                  ))}
                </ul>
                <div className="rounded border border-line p-2 text-caption text-content-muted">
                  <p className="mb-1 font-medium text-content">What the levels mean</p>
                  <p>In past seasons the model never saw, districts rated
                    {' '}severe lost their wheat to drought {pct(LEVEL_OBSERVED_LOSS_RATE.severe)} of the time,
                    warning {pct(LEVEL_OBSERVED_LOSS_RATE.warning)}, watch {pct(LEVEL_OBSERVED_LOSS_RATE.watch)},
                    normal {pct(LEVEL_OBSERVED_LOSS_RATE.normal)}.</p>
                  <p className="mt-1">Shows risk to farmland in the wheat season. It is learned from district
                    yields, so single squares are not verified on the ground; field reports are.</p>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState title="No land drought results for this district" description="The pipeline has not published this district." />
          )}
        </PanelBody>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel flush>
          <PanelHeader title="Past seasons: warning vs. what happened"
            subtitle="Each warning is from a model trained without that year" />
          <div tabIndex={0} role="region" aria-label="Table, scrolls" className="max-h-[24rem] overflow-auto [contain:layout_style]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-left text-caption text-content-subtle">
                <tr>
                  <th className="px-3 py-2">Harvest</th>
                  <th className="px-3 py-2">Warning</th>
                  <th className="px-3 py-2">Wheat yield</th>
                  <th className="px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody>
                {pastRows.map((r) => {
                  const v = warningVerdict(r)
                  return (
                    <tr key={r.harvest_year} className="border-t border-line">
                      <td className="gv-numeric px-3 py-1.5">{r.harvest_year}</td>
                      <td className="px-3 py-1.5">
                        <span className="flex items-center gap-2"><LevelDot level={r.risk_level} />
                          {landLevelLabel(r.risk_level)} <span className="text-content-subtle">{pct(r.p_drought)}</span></span>
                      </td>
                      <td className="px-3 py-1.5">{yieldOutcome(r.yield_anomaly, r.loss_cause)}</td>
                      <td className="px-3 py-1.5 text-caption text-content-muted">
                        {v ? VERDICT_LABEL[v] : r.held_out ? '—' : 'Not a test year'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>

        <Panel flush>
          <PanelHeader title="Kharif (rice, cotton, sugarcane) conditions"
            subtitle={kharif.data?.year ? `June–August ${kharif.data.year}` : undefined} />
          <PanelBody>
            {kharif.isLoading ? (
              <PanelLoading rows={4} />
            ) : kharifRow ? (
              <div className="space-y-2 text-sm">
                <p className="text-caption text-content-muted">{kharif.data?.note}</p>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <dt className="text-content-subtle">Overall condition</dt><dd className="gv-numeric">{kharifRow.condition_pct?.toFixed(0) ?? '—'} / 100</dd>
                  <dt className="text-content-subtle">Very dry squares</dt><dd className="gv-numeric">{pct(kharifRow.share_very_dry)}</dd>
                  <dt className="text-content-subtle">Rain, 3 months</dt><dd className="gv-numeric">{kharifRow.rain_3m_pct?.toFixed(0) ?? '—'}</dd>
                  <dt className="text-content-subtle">Soil moisture</dt><dd className="gv-numeric">{kharifRow.soil_pct?.toFixed(0) ?? '—'}</dd>
                  <dt className="text-content-subtle">Crop greenness</dt><dd className="gv-numeric">{kharifRow.ndvi_pct?.toFixed(0) ?? '—'}</dd>
                  <dt className="text-content-subtle">Canal supply</dt><dd className="gv-numeric">{kharifRow.canal_supply_pct?.toFixed(0) ?? '—'}</dd>
                </dl>
                <p className="text-caption text-content-subtle">Percentiles against the same place in other years; low = drier than usual.</p>
              </div>
            ) : (
              <p className="text-caption text-content-subtle">No Kharif condition published for this district.</p>
            )}
          </PanelBody>
        </Panel>
      </div>
    </div>
  )
}
