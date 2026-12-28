import { describe, expect, it } from 'vitest'

import { average, completeFrom, countByDay, pakistanDay, rangeWindow, toWeeks, weekTrend } from './chartRange'

const today = '2026-12-27'

describe('chart ranges', () => {
  it('counts in Pakistan days, zone given or not', () => {
    expect(pakistanDay('2026-12-26T20:00:00Z')).toBe('2026-12-27')
    expect(pakistanDay('2026-12-26T20:00:00.123456')).toBe('2026-12-27')
    expect(pakistanDay('2026-12-26T18:00:00+00:00')).toBe('2026-12-26')
    expect(pakistanDay('2026-12-26')).toBe('2026-12-26')
  })

  it('includes today and exactly as many days as it says', () => {
    expect(rangeWindow({ kind: '7d' }, today)).toEqual({ from: '2026-12-21', to: today })
    expect(countByDay([], rangeWindow({ kind: '90d' }, today))).toHaveLength(90)
  })

  it('leaves days a cut-off list cannot speak for unknown, not zero', () => {
    const dates = ['2026-12-27', '2026-12-25', '2026-12-24']
    const known = completeFrom(dates, 3)
    expect(known).toBe('2026-12-25')
    expect(completeFrom(dates, 500)).toBeNull()
    expect(countByDay(dates, { from: '2026-12-23', to: today }, known).map((d) => d.value)).toEqual([null, null, 1, 0, 1])
  })

  it('joins long ranges into full weeks without losing a count', () => {
    const { days, weekly } = toWeeks(countByDay(['2026-12-27', '2026-12-21', '2026-12-20'], rangeWindow({ kind: '1y' }, today)))
    expect(weekly).toBe(true)
    expect(days.slice(-2)).toEqual([{ date: '2026-12-14', value: 1 }, { date: '2026-12-21', value: 2 }])
    expect(toWeeks(countByDay([], rangeWindow({ kind: '30d' }, today))).weekly).toBe(false)
  })
})

describe('week trend', () => {
  it('compares two weeks, and says which way is good', () => {
    const dates = ['2026-12-27', '2026-12-26', '2026-12-21', '2026-12-20', '2026-12-14']
    expect(weekTrend(dates, { today, moreIs: 'bad' })).toEqual({ direction: 'up', tone: 'bad', text: '50% vs last week' })
    expect(weekTrend(['2026-12-20'], { today, moreIs: 'bad' })).toMatchObject({ direction: 'down', tone: 'good', text: '100% vs last week' })
  })

  it('gives no percentage it cannot compute', () => {
    expect(weekTrend(['2026-12-27'], { today })?.text).toBe('1 new in 7 days')
    expect(weekTrend([], { today })?.text).toBe('None in 14 days')
    expect(weekTrend(['2026-12-27'], { today, knownFrom: '2026-12-20' })).toBeNull()
  })

  it('averages only the days with a value', () => {
    expect(average([{ date: 'a', value: 2 }, { date: 'b', value: null }, { date: 'c', value: 4 }])).toBe(3)
    expect(average([])).toBeNull()
  })
})
