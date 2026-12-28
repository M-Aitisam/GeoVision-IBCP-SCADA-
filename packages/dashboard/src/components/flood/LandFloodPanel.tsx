// packages/dashboard/src/components/flood/LandFloodPanel.tsx
'use client'

// Land-level (1 km) flood nowcast for one district: the latest issue (risk
// for the next 8 days per farmland square, on a map), and past issues next
// to what the radar later saw.
//
// `base` picks the API mount: 'officer' for field officers, 'features' for
// super admins and operators. The backend scopes both to the caller.
import dynamic from 'next/dynamic'
import { useMemo } from 'react'

import type { MapSquare } from '@/components/drought/LandSquaresMap'
import Badge from '@/components/ui/Badge'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useFloodHistory, useFloodSquares } from '@/hooks/useLandFlood'
import { LAND_LEVELS, landLevelColour, landLevelLabel, pct } from '@/lib/landDrought'
import {
  FLOOD_LEVEL_HIT_RATE,
  FLOOD_VERDICT_LABEL,
  floodOutcome,
  floodVerdict,
  rainText,
} from '@/lib/landFlood'
import type { LandFloodBase } from '@/services/api/landFloodApi'
import { apiErrorMessage } from '@/utils/axios'

const LandSquaresMap = dynamic(() => import('@/components/drought/LandSquaresMap'), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-full items-center justify-center text-caption text-content-subtle">
      Loading map…
    </div>
  ),
})

/** Past issues worth showing: anything warned or flooded, newest first. */
const PAST_ROWS = 40

function LevelDot({ level }: { level: string }) {
  return <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: landLevelColour(level) }} />
}

const tone = (level: string) =>
  level === 'severe' ? 'critical' : level === 'warning' ? 'high' : level === 'watch' ? 'watch' : 'ok'

export default function LandFloodPanel({
  regionId,
  base,
  districtName,
}: {
  regionId: string | null
  base: LandFloodBase
  districtName?: string | null
}) {
  const history = useFloodHistory(base, regionId)
  const squares = useFloodSquares(base, regionId)

  const latest = history.data?.items.at(-1) ?? null
  const counts = useMemo(() => {
    const c: Record<string, number> = { normal: 0, watch: 0, warning: 0, severe: 0 }
    for (const q of squares.data?.items ?? []) c[q.risk_level] = (c[q.risk_level] ?? 0) + 1
    return c
  }, [squares.data])
  const mapSquares = useMemo<MapSquare[]>(
    () => (squares.data?.items ?? []).map((q) => ({
      ...q,
      p: q.p_flood,
      note: [
        q.wet_now ? 'Under water at the last radar pass' : null,
        q.rain_forecast_mm != null ? `Forecast rain: ${rainText(q.rain_forecast_mm)}` : null,
      ].filter(Boolean).join(' · ') || null,
    })),
    [squares.data],
  )
  const pastRows = useMemo(
    () => [...(history.data?.items ?? [])]
      .reverse()
      .filter((r) => r.risk_level !== 'normal' || (r.observed_flood_share ?? 0) > 0)
      .slice(0, PAST_ROWS),
    [history.data],
  )
  const measured = Object.values(FLOOD_LEVEL_HIT_RATE).some((v) => v > 0)

  if (!regionId) {
    return (
      <Panel flush>
        <EmptyState title="Select a district" description="Pick a district to see its 1 km flood risk map." />
      </Panel>
    )
  }
  if (history.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (history.isError) {
    return (
      <Panel flush>
        <ErrorState title="Unable to load the land flood results." message={apiErrorMessage(history.error)}
          onRetry={() => history.refetch()} />
      </Panel>
    )
  }

  return (
    <div className="space-y-4">
      <Panel flush>
        <PanelHeader
          title={`Flood risk by 1 km farmland square${districtName ? ` — ${districtName}` : ''}`}
          subtitle={latest
            ? `Issued ${latest.issued_on} for ${latest.issued_on} – ${latest.window_end} · model ${history.data?.model_version}`
            : undefined}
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
                  <EmptyState title="No squares in the latest issue"
                    description="This district has no farmland squares in the latest published nowcast." />
                ) : (
                  <LandSquaresMap squares={mapSquares} />
                )}
              </div>
              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-2">
                  <Badge tone={tone(latest.risk_level)}>{landLevelLabel(latest.risk_level)}</Badge>
                  <span className="text-caption text-content-subtle">district level for the next 8 days</span>
                </div>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-caption">
                  <dt className="text-content-subtle">Highest square</dt>
                  <dd className="gv-numeric">{pct(latest.p_max)}</dd>
                  <dt className="text-content-subtle">Under water now (radar)</dt>
                  <dd className="gv-numeric">{pct(latest.flooded_now_share, 1)}</dd>
                  <dt className="text-content-subtle">Forecast rain (GFS, avg)</dt>
                  <dd className="gv-numeric">{rainText(latest.rain_forecast_mm)}</dd>
                </dl>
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
                  {measured ? (
                    <p>In the 2022 floods, in districts the model never saw, squares rated severe were really
                      under water {pct(FLOOD_LEVEL_HIT_RATE.severe)} of the time, warning
                      {' '}{pct(FLOOD_LEVEL_HIT_RATE.warning)}, watch {pct(FLOOD_LEVEL_HIT_RATE.watch)},
                      normal {pct(FLOOD_LEVEL_HIT_RATE.normal, 1)}.</p>
                  ) : (
                    <p>Chance that at least 30% of the square is under water in the next 8 days.</p>
                  )}
                  <p className="mt-1">Uses the GFS rain forecast, recent rain, river inflow from the mountains,
                    the last radar pass and the land itself. Radar passes every 6–12 days, so short floods can be
                    missed; field reports are the ground truth.</p>
                </div>
              </div>
            </div>
          ) : (
            <EmptyState title="No land flood results for this district" description="The pipeline has not published this district." />
          )}
        </PanelBody>
      </Panel>

      <Panel flush>
        <PanelHeader title="Past issues: warning vs. what the radar saw"
          subtitle={`Issues with a warning or with flooding, newest first (up to ${PAST_ROWS})`} />
        <div tabIndex={0} role="region" aria-label="Table, scrolls" className="max-h-[24rem] overflow-auto [contain:layout_style]">
          {pastRows.length === 0 ? (
            <p className="px-3 py-3 text-caption text-content-subtle">No warnings or floods in the published history.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-left text-caption text-content-subtle">
                <tr>
                  <th className="px-3 py-2">Window</th>
                  <th className="px-3 py-2">Warning</th>
                  <th className="px-3 py-2">Radar saw</th>
                  <th className="px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody>
                {pastRows.map((r) => {
                  const v = floodVerdict(r)
                  return (
                    <tr key={r.issued_on} className="border-t border-line">
                      <td className="gv-numeric px-3 py-1.5">{r.issued_on} – {r.window_end.slice(5)}</td>
                      <td className="px-3 py-1.5">
                        <span className="flex items-center gap-2"><LevelDot level={r.risk_level} />
                          {landLevelLabel(r.risk_level)} <span className="text-content-subtle">max {pct(r.p_max)}</span></span>
                      </td>
                      <td className="px-3 py-1.5">{floodOutcome(r.observed_flood_share, r.observed_squares)}</td>
                      <td className="px-3 py-1.5 text-caption text-content-muted">
                        {v ? FLOOD_VERDICT_LABEL[v] : r.held_out ? '—' : 'Training data'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </Panel>
    </div>
  )
}
