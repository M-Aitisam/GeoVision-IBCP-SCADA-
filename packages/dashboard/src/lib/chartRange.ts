// packages/dashboard/src/lib/chartRange.ts
//
// Time ranges for the dashboard charts, and counting dated rows by day.
//
// Days are Pakistan calendar days, as the server counts them. Nothing is
// estimated: a day before the first loaded row, when the list was cut off at
// its limit, is null (unknown) and never 0.
import { formatDay } from './dateRange'

export type RangeKey = '7d' | '30d' | '90d' | '1y'
export type ChartRange = { kind: RangeKey } | { kind: 'custom'; from: string; to: string }

export const CHART_RANGES: { key: RangeKey; label: string; days: number }[] = [
  { key: '7d', label: '7 days', days: 7 },
  { key: '30d', label: '30 days', days: 30 },
  { key: '90d', label: '90 days', days: 90 },
  { key: '1y', label: '1 year', days: 365 },
]

export interface DayValue {
  date: string
  value: number | null
}

const DAY_MS = 86_400_000
const PKT_MS = 5 * 3_600_000

/** The Pakistan calendar day of a timestamp. A plain date is already one. */
export function pakistanDay(iso: string): string {
  if (iso.length <= 10) return iso
  // The API's timestamps are UTC; one stored without a zone means UTC too.
  const time = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(iso) ? iso : `${iso}Z`)
  return Number.isNaN(time) ? iso.slice(0, 10) : new Date(time + PKT_MS).toISOString().slice(0, 10)
}

export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS)

export function rangeWindow(range: ChartRange, today = pakistanDay(new Date().toISOString())): { from: string; to: string } {
  if (range.kind === 'custom') return { from: range.from, to: range.to }
  const days = CHART_RANGES.find((r) => r.key === range.kind)!.days
  return { from: addDays(today, 1 - days), to: today }
}

export function rangeText(range: ChartRange): string {
  if (range.kind !== 'custom') return `Last ${CHART_RANGES.find((r) => r.key === range.kind)!.label}`
  return `${formatDay(range.from)} to ${formatDay(range.to)}`
}

export function inWindow(iso: string | null | undefined, { from, to }: { from: string; to: string }): boolean {
  if (!iso) return false
  const day = pakistanDay(iso)
  return day >= from && day <= to
}

/** The first day a list is complete for: null when nothing was cut off. */
export function completeFrom(dates: (string | null | undefined)[], limit: number): string | null {
  if (dates.length < limit) return null
  const oldest = dates.flatMap((d) => (d ? [pakistanDay(d)] : [])).sort()[0]
  return oldest ? addDays(oldest, 1) : null
}

/** How many of `dates` fall on each day of the window. */
export function countByDay(dates: (string | null | undefined)[], window: { from: string; to: string }, knownFrom: string | null = null): DayValue[] {
  const counts = new Map<string, number>()
  for (const d of dates) {
    if (!d) continue
    const day = pakistanDay(d)
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  const n = daysBetween(window.from, window.to) + 1
  return Array.from({ length: Math.max(0, n) }, (_, i) => {
    const date = addDays(window.from, i)
    return { date, value: knownFrom && date < knownFrom ? null : counts.get(date) ?? 0 }
  })
}

/** Days joined into weeks once there are too many to read, each named by its first day. */
export function toWeeks(days: DayValue[], over = 120): { days: DayValue[]; weekly: boolean } {
  if (days.length <= over) return { days, weekly: false }
  const out: DayValue[] = []
  // From the newest end, so the last week is always a full one.
  for (let end = days.length; end > 0; end -= 7) {
    const week = days.slice(Math.max(0, end - 7), end)
    out.unshift({ date: week[0].date, value: week.some((d) => d.value === null) ? null : week.reduce((sum, d) => sum + (d.value ?? 0), 0) })
  }
  return { days: out, weekly: true }
}

export interface Trend {
  direction: 'up' | 'down' | 'flat'
  text: string
  /** What the direction means here; neutral when more is neither better nor worse. */
  tone: 'good' | 'bad' | 'neutral'
}

/**
 * The last 7 days against the 7 before. With nothing in the earlier week there
 * is no percentage to give, so the count itself is stated.
 */
export function weekTrend(
  dates: (string | null | undefined)[],
  { moreIs = 'neutral', knownFrom = null, today }: { moreIs?: 'good' | 'bad' | 'neutral'; knownFrom?: string | null; today?: string } = {}
): Trend | null {
  const { from, to } = rangeWindow({ kind: '7d' }, today)
  if (knownFrom && addDays(from, -7) < knownFrom) return null
  const now = dates.filter((d) => inWindow(d, { from, to })).length
  const before = dates.filter((d) => inWindow(d, { from: addDays(from, -7), to: addDays(from, -1) })).length
  if (now === 0 && before === 0) return { direction: 'flat', text: 'None in 14 days', tone: 'neutral' }
  if (now === before) return { direction: 'flat', text: `${now} in 7 days, same as before`, tone: 'neutral' }
  const direction = now > before ? 'up' : 'down'
  const tone = moreIs === 'neutral' ? 'neutral' : (direction === 'up') === (moreIs === 'good') ? 'good' : 'bad'
  return { direction, tone, text: before === 0 ? `${now} new in 7 days` : `${Math.round((Math.abs(now - before) / before) * 100)}% vs last week` }
}

export function average(days: DayValue[]): number | null {
  const known = days.flatMap((d) => (d.value === null ? [] : [d.value]))
  return known.length ? known.reduce((a, b) => a + b, 0) / known.length : null
}
