// packages/dashboard/src/lib/series.ts
//
// Small pure helpers for the trend charts.

export interface Point {
  date: string
  value: number | null
}

/**
 * Merge several per-region series into rows keyed by date, for a multi-line
 * chart. A region with no value on a date gets no key on that row, so the
 * chart draws a gap rather than a drop to zero.
 */
export function mergeSeries(byRegion: Record<string, Point[]>): Array<Record<string, number | string>> {
  const rows = new Map<string, Record<string, number | string>>()
  for (const [regionId, points] of Object.entries(byRegion)) {
    for (const p of points) {
      if (p.value === null || !Number.isFinite(p.value)) continue
      const row = rows.get(p.date) ?? { date: p.date }
      row[regionId] = p.value
      rows.set(p.date, row)
    }
  }
  return Array.from(rows.values()).sort((a, b) => String(a.date).localeCompare(String(b.date)))
}

export interface SeriesStats {
  count: number
  mean: number | null
  min: { value: number; date: string } | null
  max: { value: number; date: string } | null
  latest: { value: number; date: string } | null
}

/** Summary statistics over the non-missing points. Empty input → nulls, not zeros. */
export function seriesStats(points: Point[]): SeriesStats {
  const valid = points.filter((p): p is { date: string; value: number } => p.value !== null && Number.isFinite(p.value))
  if (valid.length === 0) return { count: 0, mean: null, min: null, max: null, latest: null }
  let min = valid[0]
  let max = valid[0]
  let sum = 0
  for (const p of valid) {
    sum += p.value
    if (p.value < min.value) min = p
    if (p.value > max.value) max = p
  }
  const latest = [...valid].sort((a, b) => a.date.localeCompare(b.date))[valid.length - 1]
  return {
    count: valid.length,
    mean: sum / valid.length,
    min: { value: min.value, date: min.date },
    max: { value: max.value, date: max.date },
    latest: { value: latest.value, date: latest.date },
  }
}

/** Distinct line colours for comparison charts. Deliberately NOT the severity
 *  ramp: a district's identity colour must never read as a severity. */
export const COMPARISON_COLOURS = ['#2563eb', '#7c3aed', '#0d9488', '#db2777', '#475569', '#ca8a04']

/** 30 consecutive days ending on the newest dated value; a day without a value is null. */
export function last30Days(points: Point[]): Point[] {
  const values = new Map(points.filter((p) => p.value !== null).map((p) => [p.date.slice(0, 10), p.value]))
  const newest = Array.from(values.keys()).sort().pop()
  if (!newest) return []
  return Array.from({ length: 30 }, (_, i) => {
    const date = new Date(Date.parse(`${newest}T00:00:00Z`) - (29 - i) * 86_400_000).toISOString().slice(0, 10)
    return { date, value: values.get(date) ?? null }
  })
}
