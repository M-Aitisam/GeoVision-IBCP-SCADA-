// packages/dashboard/src/components/intelligence/RiskExplain.tsx
'use client'

// Phases 9, 12 and 13 for one district: the risk score and level, the
// components it is built from, the strongest contributing inputs, the stored
// trend, and the recommended action.
//
// Every number is a field of GET /intelligence/hazards/{id} or its /history
// sibling. Contributions are the engine's weighted inputs: they say which
// input moved the score most, not what caused conditions on the ground, and the
// panel says so.
import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useRegionHazardHistory, useRegionHazards } from '@/hooks/useGeovision'
import { formatDay } from '@/lib/dateRange'
import { contributionShare, hasMeasurement, levelDirection, rankContributors, type Direction } from '@/lib/intelligence'
import { hazardLabel, riskAction } from '@/lib/severity'
import type { HazardContributor, HazardKey, RegionHazardDetail } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'
import { Row, Section, Unavailable } from './Sheet'

type HazardEntry = RegionHazardDetail['hazards'][number]

/** The components Module 9.6 fuses, in the order the brief lists them. */
const COMPONENTS: Array<{ hazard: string; label: string }> = [
  { hazard: 'flood', label: 'Flood risk' },
  { hazard: 'drought', label: 'Drought severity' },
  { hazard: 'building_damage', label: 'Building damage' },
  { hazard: 'crop_stress', label: 'Vegetation stress' },
  { hazard: 'heat_stress', label: 'Heat stress' },
]

const DIRECTION_TEXT: Record<Direction, { label: string; Icon: typeof ArrowUpRight; tone: string }> = {
  increasing: { label: 'Increasing', Icon: ArrowUpRight, tone: 'text-sev-critical' },
  stable: { label: 'Stable', Icon: Minus, tone: 'text-content-muted' },
  decreasing: { label: 'Decreasing', Icon: ArrowDownRight, tone: 'text-sev-ok' },
}

export function DirectionTag({ direction }: { direction: Direction | null }) {
  if (!direction) return <Unavailable>Not enough history</Unavailable>
  const { label, Icon, tone } = DIRECTION_TEXT[direction]
  return (
    <span className={`inline-flex items-center gap-1 ${tone}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {label}
    </span>
  )
}

function ContributorRow({ c, all }: { c: HazardContributor; all: HazardContributor[] }) {
  const share = contributionShare(c, all)
  return (
    <li className="space-y-1">
      <div className="flex items-baseline justify-between gap-3 text-caption">
        <span className="min-w-0 text-content">
          {c.label}
          {c.detail && <span className="block truncate text-micro text-content-subtle">{c.detail}</span>}
        </span>
        <span className="gv-numeric shrink-0 text-right text-content-muted">
          {!hasMeasurement(c) ? (
            <Unavailable />
          ) : (
            <>
              {c.anomaly !== null
                ? `${c.anomaly > 0 ? '+' : ''}${c.anomaly.toFixed(2)} SD`
                : Number.isInteger(c.value) ? c.value : (c.value as number).toFixed(2)}
              <span className="block text-micro text-content-subtle">
                weight {Math.round(c.weight * 100)}%{share !== null ? ` · ${share.toFixed(0)}% of score` : ''}
              </span>
            </>
          )}
        </span>
      </div>
      {share !== null && (
        <div className="h-1 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
          <div className="h-full rounded-full bg-brand" style={{ width: `${share}%` }} />
        </div>
      )}
    </li>
  )
}

/** The most informative scored entry: multi-hazard if scored, else the highest single hazard. */
export function leadingHazard(hazards: HazardEntry[]): HazardEntry | null {
  const multi = hazards.find((h) => h.hazard === 'multi_hazard')
  if (multi && multi.score !== null) return multi
  const scored = hazards.filter((h) => h.score !== null)
  if (scored.length === 0) return null
  return scored.reduce((a, b) => ((b.score as number) > (a.score as number) ? b : a))
}

export default function RiskExplain({ regionId }: { regionId: string }) {
  const detail = useRegionHazards(regionId)
  const hazards = detail.data?.hazards ?? []
  const lead = leadingHazard(hazards)
  // The trend follows the hazard the explanation is about, so a district with
  // no multi-hazard score still shows the history that does exist.
  const historyHazard = (lead?.hazard ?? 'multi_hazard') as HazardKey
  const history = useRegionHazardHistory(detail.data ? regionId : null, historyHazard)

  if (detail.isLoading) return <PanelLoading rows={4} />
  if (detail.isError) {
    return <ErrorState title="Unable to load risk intelligence." message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  }

  const byHazard = new Map(hazards.map((h) => [h.hazard as string, h]))
  const multi = byHazard.get('multi_hazard')
  const multiScored = multi && multi.score !== null
  const contributors = rankContributors(lead?.contributors)
  const strongest = contributors.filter(hasMeasurement).slice(0, 3)
  const missing = contributors.filter((c) => !hasMeasurement(c))
  const action = multiScored ? riskAction(multi!.level) : null
  const points = history.data?.points ?? []
  const scoredPoints = points.filter((p) => p.score !== null)
  const previous = scoredPoints.length >= 2 ? scoredPoints[scoredPoints.length - 2] : null
  const current = scoredPoints.length >= 1 ? scoredPoints[scoredPoints.length - 1] : null

  return (
    <>
      <Section
        title="Multi-hazard risk (9.6)"
        aside={detail.data?.reference_date ? `cycle ${formatDay(detail.data.reference_date)}` : undefined}
      >
        {hazards.length === 0 ? (
          <p className="text-caption text-content-subtle">
            No analytics cycle has scored this district yet. Nothing is estimated in its place.
          </p>
        ) : (
          <dl>
            <Row
              label="Risk score"
              value={multiScored ? `${Math.round(multi!.score as number)}/100` : <Unavailable>Not scored</Unavailable>}
              hint={
                multiScored
                  ? multi!.confidence !== null
                    ? `confidence ${Math.round(multi!.confidence * 100)}%`
                    : undefined
                  : multi?.reason ?? 'needs at least two scored hazards'
              }
            />
            <Row label="Risk level" value={multiScored ? <SeverityBadge level={multi!.level} /> : <Unavailable />} />
            <Row
              label="Recommended action"
              value={action ?? <Unavailable>None without a risk level</Unavailable>}
            />
          </dl>
        )}
      </Section>

      <Section title="Components">
        <dl>
          {COMPONENTS.map(({ hazard, label }) => {
            const h = byHazard.get(hazard)
            return (
              <Row
                key={hazard}
                label={label}
                value={
                  h && h.score !== null ? (
                    <span className="inline-flex items-center gap-2">
                      {Math.round(h.score)}
                      <SeverityBadge level={h.level} />
                    </span>
                  ) : (
                    <Unavailable />
                  )
                }
                hint={h && h.score === null ? h.reason ?? undefined : h?.primary_driver ?? undefined}
              />
            )
          })}
        </dl>
      </Section>

      <Section title="Why is this area at risk?">
        {!lead ? (
          <p className="text-caption text-content-subtle">
            No hazard is scored for this district in the latest cycle, so no contributing factor can be named.
          </p>
        ) : (
          <>
            <p className="mb-2 text-caption text-content-muted">
              {multiScored
                ? 'Strongest inputs to the multi-hazard score:'
                : `The multi-hazard index is not scored here; the strongest scored hazard is ${hazardLabel(
                    lead.hazard
                  ).toLowerCase()} (${Math.round(lead.score as number)}/100). Its strongest inputs:`}
            </p>
            {strongest.length === 0 ? (
              <p className="text-caption text-content-subtle">The engine recorded no contributor values.</p>
            ) : (
              <ul className="space-y-2">
                {strongest.map((c) => (
                  <ContributorRow key={c.component} c={c} all={contributors} />
                ))}
              </ul>
            )}
            {missing.length > 0 && (
              <p className="mt-2 text-micro text-content-subtle">
                Data unavailable: {missing.map((c) => c.label).join(', ')}.
              </p>
            )}
            <p className="mt-2 text-micro text-content-subtle">
              Weighted inputs as computed by the analytics engine. They show which input moved the score most; they
              are not proof of cause on the ground.
            </p>
          </>
        )}
      </Section>

      <Section title="Risk history" aside={hazardLabel(historyHazard)}>
        {history.isLoading ? (
          <PanelLoading rows={2} />
        ) : history.isError ? (
          <ErrorState message={apiErrorMessage(history.error)} onRetry={() => history.refetch()} />
        ) : scoredPoints.length === 0 ? (
          <p className="text-caption text-content-subtle">
            {points.length > 0
              ? `${points.length} stored cycle(s), none with a ${hazardLabel(historyHazard).toLowerCase()} score for this district.`
              : 'No stored cycles for this district.'}
          </p>
        ) : (
          <>
            <dl>
              <Row
                label="Previous"
                value={previous ? <SeverityBadge level={previous.level} label={`${Math.round(previous.score as number)} · ${previous.level}`} /> : <Unavailable>No earlier scored cycle</Unavailable>}
                hint={previous ? formatDay(previous.reference_date) : undefined}
              />
              <Row
                label="Current"
                value={current ? <SeverityBadge level={current.level} label={`${Math.round(current.score as number)} · ${current.level}`} /> : <Unavailable />}
                hint={current ? formatDay(current.reference_date) : undefined}
              />
              <Row
                label="Direction"
                value={<DirectionTag direction={history.data?.direction ?? levelDirection(previous?.level, current?.level)} />}
                hint={history.data?.delta !== null && history.data?.delta !== undefined ? `${history.data.delta > 0 ? '+' : ''}${history.data.delta} points` : undefined}
              />
            </dl>
            <ol className="mt-2 flex flex-wrap items-center gap-1 text-micro text-content-subtle" aria-label="Stored cycles">
              {points.slice(-8).map((p, i, arr) => (
                <li key={p.reference_date} className="inline-flex items-center gap-1">
                  <span title={formatDay(p.reference_date)} className="gv-numeric rounded-sm bg-surface-sunken px-1 py-0.5">
                    {p.score === null ? '–' : Math.round(p.score)}
                  </span>
                  {i < arr.length - 1 && <ArrowRight className="h-2.5 w-2.5" aria-hidden="true" />}
                </li>
              ))}
            </ol>
          </>
        )}
      </Section>
    </>
  )
}
