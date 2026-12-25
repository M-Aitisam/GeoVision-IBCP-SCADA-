// packages/dashboard/src/lib/forecast.ts
//
// Pure helpers for the forecast page: ordering, change direction and labels.
// Nothing here estimates a value; it only arranges what the backend returned.
import { DROUGHT_CLASSES, type DroughtClass, type ForecastSummary, type MetricBlock, type ModelCard } from '@/services/api/forecastApi'

export type Outlook = 'worsening' | 'stable' | 'improving' | 'unknown'

/** Class index on the 0 (Normal) .. 4 (Extreme) scale, or null. */
export function classIndex(name: string | null | undefined): number | null {
  if (!name) return null
  const i = DROUGHT_CLASSES.indexOf(name as DroughtClass)
  return i < 0 ? null : i
}

/** Direction from today's class to the forecast class. Higher index = drier. */
export function outlook(f: Pick<ForecastSummary, 'current_class_name' | 'class_name'>): Outlook {
  const now = classIndex(f.current_class_name)
  const next = classIndex(f.class_name)
  if (now === null || next === null) return 'unknown'
  if (next > now) return 'worsening'
  if (next < now) return 'improving'
  return 'stable'
}

export const OUTLOOK_LABEL: Record<Outlook, string> = {
  worsening: 'Worsening',
  stable: 'No change',
  improving: 'Improving',
  unknown: 'Unknown',
}

/** Worst forecast first, then lower confidence first within a class (needs a look). */
export function priorityOrder(rows: ForecastSummary[]): ForecastSummary[] {
  return [...rows].sort((a, b) => {
    const d = (classIndex(b.class_name) ?? -1) - (classIndex(a.class_name) ?? -1)
    if (d !== 0) return d
    return (a.confidence ?? 1) - (b.confidence ?? 1)
  })
}

/** Rows matching every filter; '' means any. `level` is the forecast class. */
export function filterForecasts(
  rows: ForecastSummary[],
  f: { search: string; level: string; province: string }
): ForecastSummary[] {
  const needle = f.search.trim().toLowerCase()
  return rows.filter(
    (r) =>
      (!f.level || r.class_name === f.level) &&
      (!f.province || r.province === f.province) &&
      (!needle || districtName(r).toLowerCase().includes(needle))
  )
}

/** Probabilities in scale order, with a label; missing classes count as 0. */
export function probabilityRows(p: Partial<Record<DroughtClass, number>> | null | undefined) {
  return DROUGHT_CLASSES.map((c) => ({ label: c, value: p?.[c] ?? 0 }))
}

export function districtName(f: Pick<ForecastSummary, 'district' | 'region_id'>): string {
  return (f.district ?? f.region_id).replace(/ District$/, '')
}

export function pct(v: number | null | undefined, digits = 0): string {
  return v === null || v === undefined ? '–' : `${(v * 100).toFixed(digits)}%`
}

/**
 * "7 days" for a horizon the API reported, or null when it reported none. The
 * horizon is the model's, so pages read it from the API rather than writing a
 * number in: it moved from 14 to 7 days with the CatBoost retrain.
 */
export function horizonText(days: number | null | undefined): string | null {
  if (days === null || days === undefined) return null
  return `${days} day${days === 1 ? '' : 's'}`
}

/** Each metric block with the rows it was computed on, read from the card (never a fixed label). */
export function splitRows(card: ModelCard): { label: string; block: MetricBlock | undefined }[] {
  const period = card.training_period ?? {}
  const rows = card.metric_rows ?? {}
  const range = (r: string | undefined) => (r ? ` (${r.replace(' .. ', ' – ')})` : '')
  const validationName = card.validation_rows === 'early_stopping_window' ? 'Early-stopping window' : 'Validation'
  return [
    { label: `Training${range(rows.training ?? period.training ?? period.train)}`, block: card.metrics.training },
    { label: `${validationName}${range(rows.validation ?? period.validation)}`, block: card.metrics.validation },
    { label: `Test${range(rows.test ?? period.holdout ?? period.test)}`, block: card.metrics.test_served },
  ]
}
