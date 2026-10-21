import { describe, expect, it } from 'vitest'

import { daysSince, smallestCoveringRange, windowIsEmpty } from './staleWindow'

const today = new Date(Date.UTC(2026, 9, 5)) // 5 Oct 2026

describe('stale window detection', () => {
  it('counts calendar days', () => {
    expect(daysSince('2026-08-29', today)).toBe(37)
    expect(daysSince('2026-10-05', today)).toBe(0)
  })

  it('flags a window that ends before the newest observation', () => {
    expect(windowIsEmpty('7d', '2026-08-29', today)).toBe(true)
    expect(windowIsEmpty('30d', '2026-08-29', today)).toBe(true)
    expect(windowIsEmpty('3m', '2026-08-29', today)).toBe(false)
    expect(windowIsEmpty('1y', '2026-08-29', today)).toBe(false)
  })

  it('does not claim staleness when nothing is stored at all', () => {
    expect(windowIsEmpty('7d', null, today)).toBe(false)
  })

  it('suggests the smallest window that contains data', () => {
    expect(smallestCoveringRange('2026-08-29', today)).toBe('3m')
    expect(smallestCoveringRange('2026-10-01', today)).toBe('7d')
    expect(smallestCoveringRange('2010-01-01', today)).toBeNull()
  })
})
