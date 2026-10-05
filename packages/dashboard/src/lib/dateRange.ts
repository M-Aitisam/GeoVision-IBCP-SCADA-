// packages/dashboard/src/lib/dateRange.ts
//
// Date-range presets shared by the trend dashboard, the report builder and
// the chart export captions.
//
// The presets are exactly the RangeKey values the backend accepts, so a preset
// travels to the API as `range=` and the server decides the window. Explicit
// start/end dates are computed here only for endpoints that take dates rather
// than a range key (the drought score history).
import { format, parseISO, subDays, subMonths, subYears } from 'date-fns'
import type { RangeKey } from '@/services/api/geovisionApi'

export type RangePreset = Extract<RangeKey, '7d' | '30d' | '3m' | '6m' | '1y'>

export const RANGE_PRESETS: Array<{ key: RangePreset; label: string }> = [
  { key: '7d', label: 'Last 7 days' },
  { key: '30d', label: 'Last 30 days' },
  { key: '3m', label: 'Last 3 months' },
  { key: '6m', label: 'Last 6 months' },
  { key: '1y', label: 'Last 12 months' },
]

export type DateRange =
  | { kind: 'preset'; preset: RangePreset }
  | { kind: 'custom'; start: string; end: string }

export const DEFAULT_RANGE: DateRange = { kind: 'preset', preset: '1y' }

const ISO = 'yyyy-MM-dd'

/** Concrete start/end (ISO dates) for a range, relative to `today`. */
export function resolveRange(range: DateRange, today: Date = new Date()): { start: string; end: string } {
  if (range.kind === 'custom') return { start: range.start, end: range.end }
  const end = today
  const start = {
    '7d': () => subDays(end, 7),
    '30d': () => subDays(end, 30),
    '3m': () => subMonths(end, 3),
    '6m': () => subMonths(end, 6),
    '1y': () => subYears(end, 1),
  }[range.preset]()
  return { start: format(start, ISO), end: format(end, ISO) }
}

/** Query params for the /geovision endpoints: a range key, or start+end. */
export function rangeParams(range: DateRange): { range?: RangeKey; start?: string; end?: string } {
  return range.kind === 'preset' ? { range: range.preset } : { start: range.start, end: range.end }
}

export function rangeLabel(range: DateRange): string {
  if (range.kind === 'preset') {
    return RANGE_PRESETS.find((p) => p.key === range.preset)?.label ?? range.preset
  }
  return `${formatDay(range.start)} – ${formatDay(range.end)}`
}

/** Validates a custom window; returns an error message or null. */
export function validateCustomRange(start: string, end: string, today: Date = new Date()): string | null {
  if (!start || !end) return 'Choose both a start and an end date.'
  if (start > end) return 'The start date must be on or before the end date.'
  if (end > format(today, ISO)) return 'The end date cannot be in the future.'
  return null
}

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return format(parseISO(iso), 'd MMM yyyy')
  } catch {
    return iso
  }
}

/**
 * Date AND time, for audit entries and lease expiries where the day alone is
 * not enough. Same one-place-only rule as formatDay: two components formatting
 * timestamps differently is how the same event appears to happen twice.
 *
 * Rendered in the viewer's local zone. Backend timestamps are UTC and
 * timezone-aware, so parseISO converts rather than guessing.
 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return format(parseISO(iso), 'd MMM yyyy HH:mm')
  } catch {
    return iso
  }
}

/** Stable key for React Query caches. */
export function rangeKey(range: DateRange): string {
  return range.kind === 'preset' ? range.preset : `${range.start}_${range.end}`
}
