// packages/dashboard/src/components/officer/insights.tsx
'use client'

// Panels shared by the officer pages: the AI drought forecast with its model
// provenance and track record, the combined-risk breakdown with what each
// hazard contributed, and the list of inputs behind any one hazard score.
// Everything shown is a stored value with its date; nothing is filled in.
// A hazard that was not assessed is labelled as such, never counted as zero.
import Badge from '@/components/ui/Badge'
import type { ForecastDetail, ForecastSummary } from '@/services/api/forecastApi'
import type { HazardContributorItem, HazardDetail } from '@/services/api/officerApi'
import { MAX_AGE_DAYS, formatDate, levelLabel, levelTone } from '@/lib/officer'
import { AsOf } from './parts'

/** The hazards the combined score can draw on, in display order. */
export const COMBINED_HAZARDS = ['drought', 'flood', 'heat_stress', 'crop_stress', 'building_damage'] as const

export const HAZARD_NAME: Record<string, string> = {
  multi_hazard: 'Combined risk',
  drought: 'Drought',
  flood: 'Flood',
  crop_stress: 'Agricultural stress',
  heat_stress: 'Heat stress',
  building_damage: 'Building damage',
  field_incident: 'Field incident',
}

function signed(n: number): string {
  return `${n > 0 ? '+' : ''}${n.toFixed(1)}`
}

/** How the forecasts with an observed outcome compare with what happened. */
export function trackRecord(history: ForecastSummary[]): { checked: number; matched: number } {
  const checked = history.filter((f) => f.actual_class_name)
  return { checked: checked.length, matched: checked.filter((f) => f.actual_class_name === f.class_name).length }
}

export function ForecastPanel({
  forecast,
  note,
  history,
}: {
  forecast: ForecastDetail | null
  note: string | null
  history: ForecastSummary[]
}) {
  if (!forecast) {
    return (
      <p className="text-caption text-content-subtle">
        No stored forecast for this district{note ? `: ${note}` : '.'} Forecasts are produced by the scheduled model run.
      </p>
    )
  }
  const probs = forecast.probabilities
  const record = trackRecord(history)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={levelTone(forecast.class_name)}>{forecast.class_name}</Badge>
        <span className="text-sm text-content-muted">
          predicted for {formatDate(forecast.prediction_date)}
          {forecast.horizon_days ? `, ${forecast.horizon_days} days after the latest complete inputs` : ''}
        </span>
      </div>
      {forecast.current_class_name && (
        <p className="text-caption text-content-muted">
          Condition at the input date: <span className="font-medium text-content">{forecast.current_class_name}</span>
          {forecast.current_score != null && <> (score {forecast.current_score.toFixed(2)})</>}
        </p>
      )}
      {probs && (
        <ul className="space-y-1.5" aria-label="Class probabilities">
          {Object.entries(probs).map(([cls, p]) => (
            <li key={cls} className="grid grid-cols-[6rem_1fr_3rem] items-center gap-2 text-caption">
              <span>{cls}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                <span
                  className="block h-full rounded-full bg-brand transition-[width] duration-500"
                  style={{ width: `${Math.round((p ?? 0) * 100)}%` }}
                />
              </span>
              <span className="gv-numeric text-right">{Math.round((p ?? 0) * 100)}%</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-caption">
        <dt className="text-content-subtle">Inputs</dt>
        <dd><AsOf date={forecast.data_as_of} maxDays={MAX_AGE_DAYS.forecast} prefix="as of" /></dd>
        <dt className="text-content-subtle">Generated</dt>
        <dd>{forecast.generated_at ? formatDate(forecast.generated_at, true) : 'not recorded'}</dd>
        <dt className="text-content-subtle">Model</dt>
        <dd className="break-all">{forecast.model_version || forecast.model}</dd>
        {forecast.confidence != null && (
          <>
            <dt className="text-content-subtle">Confidence</dt>
            <dd>{Math.round(forecast.confidence * 100)}%</dd>
          </>
        )}
        <dt className="text-content-subtle">Track record</dt>
        <dd>
          {record.checked === 0
            ? 'No earlier forecast for this district has been checked against observations yet.'
            : `${record.matched} of ${record.checked} earlier forecasts matched the observed class.`}
        </dd>
      </dl>
      {forecast.missing_inputs?.length > 0 && (
        <p className="text-caption text-sev-high">Missing inputs: {forecast.missing_inputs.join(', ')}</p>
      )}
      <p className="text-caption text-content-subtle">
        {forecast.disclaimer || 'Model output from satellite inputs; not an official warning.'}
      </p>
    </div>
  )
}

export function ContributorList({ items, empty }: { items: HazardContributorItem[] | undefined; empty: string }) {
  if (!items?.length) return <p className="text-caption text-content-subtle">{empty}</p>
  return (
    <ul className="space-y-2">
      {items.map((c, i) => (
        <li key={`${c.component ?? c.label ?? i}`} className="flex items-start justify-between gap-3 text-caption">
          <span className="min-w-0">
            {c.label ?? c.name ?? c.component ?? 'input'}
            {c.detail && <span className="block text-content-subtle">{c.detail}</span>}
          </span>
          <span className="gv-numeric shrink-0 text-content-muted">
            {c.contribution != null ? signed(c.contribution) : 'not available'}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function CombinedRiskPanel({
  hazards,
  referenceDate,
}: {
  hazards: HazardDetail[]
  referenceDate: string | null | undefined
}) {
  if (hazards.length === 0) {
    return <p className="text-caption text-content-subtle">No analytics cycle has scored this district yet.</p>
  }
  const byName = new Map(hazards.map((h) => [h.hazard, h]))
  const combined = byName.get('multi_hazard')
  const contribution = new Map((combined?.contributors ?? []).map((c) => [c.component ?? '', c]))
  const assessed = COMBINED_HAZARDS.filter((h) => byName.get(h)?.score != null)

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="gv-numeric text-3xl font-semibold">
          {combined?.score != null ? Math.round(combined.score) : '—'}
          {combined?.score != null && <span className="ml-1 text-sm font-normal text-content-subtle">/ 100</span>}
        </span>
        <Badge tone={levelTone(combined?.level)}>{levelLabel(combined?.level)}</Badge>
      </div>
      {combined?.reason && <p className="text-caption text-content-muted">{combined.reason}</p>}
      <p className="text-caption">
        <span className="font-medium">
          {assessed.length} of {COMBINED_HAZARDS.length} hazards assessed
        </span>
        <span className="text-content-subtle"> · a hazard that was not assessed is left out of the score, not counted as zero.</span>
      </p>
      <ul className="divide-y divide-line-subtle">
        {COMBINED_HAZARDS.map((name) => {
          const h = byName.get(name)
          const part = contribution.get(name)
          return (
            <li key={name} className="flex items-start justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block text-label font-medium">{HAZARD_NAME[name]}</span>
                <span className="block text-caption text-content-subtle">
                  {h?.score == null
                    ? h?.reason || 'Not assessed in this cycle: no score is available.'
                    : part?.contribution != null
                      ? `Contributes ${signed(part.contribution)} to the combined score${part.weight != null ? ` (weight ${part.weight.toFixed(2)})` : ''}`
                      : h.reason || 'Scored, but not part of the combined score in this cycle.'}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <span className="gv-numeric text-sm">{h?.score == null ? '—' : Math.round(h.score)}</span>
                <Badge tone={levelTone(h?.level)}>{h ? levelLabel(h.level) : 'Not assessed'}</Badge>
              </span>
            </li>
          )
        })}
      </ul>
      <AsOf date={referenceDate} maxDays={MAX_AGE_DAYS.hazards} prefix="cycle" />
    </div>
  )
}
