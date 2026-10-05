// packages/dashboard/src/lib/mlMetrics.ts
//
// Arithmetic over evaluation results the backend returned — never a new metric.
// Each function only re-arranges counts that are already in a confusion matrix
// or a seed summary, so its output is exactly as real as its input.

/** Rows = actual class, columns = predicted class (the pipeline's convention). */
export type ConfusionMatrix = number[][]

/**
 * How far off the forecasts were, in classes: |predicted − actual| per test
 * row, counted from the matrix. Classes are ordinal (Normal … Extreme), so a
 * distance of 1 is a near miss and 3 a gross error. Null for an empty matrix.
 */
export function classErrorDistribution(cm: ConfusionMatrix | null | undefined): Array<{ distance: number; count: number; share: number }> | null {
  if (!cm || cm.length === 0) return null
  const counts = new Map<number, number>()
  let total = 0
  cm.forEach((row, actual) =>
    row.forEach((n, predicted) => {
      const d = Math.abs(predicted - actual)
      counts.set(d, (counts.get(d) ?? 0) + n)
      total += n
    })
  )
  if (total === 0) return null
  const max = cm.length - 1
  return Array.from({ length: max + 1 }, (_, d) => ({
    distance: d,
    count: counts.get(d) ?? 0,
    share: (counts.get(d) ?? 0) / total,
  }))
}

/** Each cell as a share of its actual-class row; null where the row is empty. */
export function rowShares(cm: ConfusionMatrix): Array<Array<number | null>> {
  return cm.map((row) => {
    const sum = row.reduce((a, b) => a + b, 0)
    return row.map((n) => (sum > 0 ? n / sum : null))
  })
}

export function matrixTotal(cm: ConfusionMatrix): number {
  return cm.reduce((a, row) => a + row.reduce((b, n) => b + n, 0), 0)
}

export interface SeedRow {
  split: string
  metric: string
  values: number[]
  mean: number
  std: number
}

const SPLIT_LABEL: Record<string, string> = {
  training: 'Training',
  validation: 'Validation',
  test: 'Test',
  test_calibrated: 'Test (served rule)',
}
const METRIC_LABEL: Record<string, string> = {
  accuracy: 'Accuracy',
  f1_macro: 'F1 (macro)',
  f1_weighted: 'F1 (weighted)',
  log_loss: 'Log-loss',
}

/**
 * Flattens the card's seed_summary ({ "<split>_<metric>": {mean, std, values} })
 * into table rows, in a stable split then metric order. Unknown keys are kept,
 * labelled by their raw name, rather than dropped.
 */
export function seedRows(summary: Record<string, unknown> | null | undefined): SeedRow[] {
  if (!summary) return []
  const rows: SeedRow[] = []
  for (const [key, value] of Object.entries(summary)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const v = value as { mean?: number; std?: number; values?: number[] }
    if (typeof v.mean !== 'number' || typeof v.std !== 'number') continue
    const split = Object.keys(SPLIT_LABEL)
      .sort((a, b) => b.length - a.length)
      .find((s) => key.startsWith(`${s}_`))
    const metric = split ? key.slice(split.length + 1) : key
    rows.push({
      split: split ? SPLIT_LABEL[split] : key,
      metric: METRIC_LABEL[metric] ?? metric,
      values: v.values ?? [],
      mean: v.mean,
      std: v.std,
    })
  }
  const splitOrder = Object.values(SPLIT_LABEL)
  return rows.sort((a, b) => splitOrder.indexOf(a.split) - splitOrder.indexOf(b.split))
}
