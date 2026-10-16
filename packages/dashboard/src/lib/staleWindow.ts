// packages/dashboard/src/lib/staleWindow.ts
//
// Is the selected time window older than the newest stored observation?
//
// When ingestion pauses, a short window ("Last 7 days") contains nothing even
// though plenty of data is stored, and every panel correctly reports "No
// observations". The page must say *why* and offer a window that has data. It
// must not silently widen the window: the label would then lie about what is
// shown.
import type { RangeKey } from '@/services/api/geovisionApi'

/** Mirrors backend RANGE_DAYS (app/services/geovision_service.py). */
export const RANGE_DAYS: Record<RangeKey, number> = {
  '7d': 7,
  '30d': 30,
  '3m': 90,
  '6m': 183,
  '1y': 365,
  '5y': 1826,
  '10y': 3652,
}

const ORDER: RangeKey[] = ['7d', '30d', '3m', '6m', '1y', '5y', '10y']

/** Whole days between an ISO date and `today` (UTC calendar days). */
export function daysSince(isoDate: string, today: Date = new Date()): number {
  const then = Date.UTC(+isoDate.slice(0, 4), +isoDate.slice(5, 7) - 1, +isoDate.slice(8, 10))
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  return Math.round((now - then) / 86_400_000)
}

/** True when the newest observation falls before the start of the named window. */
export function windowIsEmpty(range: RangeKey, latestObservation: string | null | undefined, today?: Date): boolean {
  if (!latestObservation) return false // nothing stored at all: a different message applies
  return daysSince(latestObservation, today) > RANGE_DAYS[range]
}

/** Smallest named window that includes the newest observation, or null if none does. */
export function smallestCoveringRange(latestObservation: string, today?: Date): RangeKey | null {
  const age = daysSince(latestObservation, today)
  return ORDER.find((r) => RANGE_DAYS[r] >= age) ?? null
}
