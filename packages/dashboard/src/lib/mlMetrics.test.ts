import { describe, expect, it } from 'vitest'

import { classErrorDistribution, matrixTotal, rowShares, seedRows } from './mlMetrics'

// The deployed model's real test matrix (rows actual, cols predicted).
const CM = [
  [702, 1114, 28, 0, 0],
  [2710, 40815, 18193, 366, 0],
  [171, 10864, 32973, 3130, 0],
  [0, 3, 751, 456, 0],
  [0, 0, 0, 0, 0],
]

describe('classErrorDistribution', () => {
  it('counts class distances from the matrix and nothing else', () => {
    const d = classErrorDistribution(CM)!
    expect(d.reduce((a, r) => a + r.count, 0)).toBe(matrixTotal(CM))
    expect(d[0].count).toBe(702 + 40815 + 32973 + 456)
    expect(d[3].count).toBe(0)
  })

  it('returns null for an empty matrix rather than zeros', () => {
    expect(classErrorDistribution([])).toBeNull()
    expect(classErrorDistribution([[0, 0], [0, 0]])).toBeNull()
  })
})

describe('rowShares', () => {
  it('leaves an empty actual-class row as null, not 0%', () => {
    const s = rowShares(CM)
    expect(s[4].every((v) => v === null)).toBe(true)
    expect(s[0].reduce((a: number, v) => a + (v ?? 0), 0)).toBeCloseTo(1)
  })
})

describe('seedRows', () => {
  it('splits card keys into split and metric, matching test_calibrated before test', () => {
    const rows = seedRows({
      seeds: [42, 43, 44],
      test_calibrated_f1_macro: { mean: 0.43, std: 0.01, values: [0.42, 0.45, 0.43] },
      training_accuracy: { mean: 0.68, std: 0.01, values: [0.7, 0.67, 0.68] },
    })
    expect(rows.map((r) => [r.split, r.metric])).toEqual([
      ['Training', 'Accuracy'],
      ['Test (served rule)', 'F1 (macro)'],
    ])
  })
})
