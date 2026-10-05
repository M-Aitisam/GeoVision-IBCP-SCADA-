import { describe, expect, it } from 'vitest'

import { splitPercents } from './mlModels'

describe('splitPercents', () => {
  it('rounds the recorded split to whole percentages that sum to 100', () => {
    expect(splitPercents([0.7475, 0.0977, 0.1548])).toEqual([75, 10, 15])
  })

  it('keeps an exact split exact', () => {
    expect(splitPercents([0.75, 0.1, 0.15])).toEqual([75, 10, 15])
  })
})
