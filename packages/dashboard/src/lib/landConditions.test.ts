import { describe, expect, it } from 'vitest'

import { atRiskShare, countByLevel, floodSquares, headline, levelSegments, rankDistricts, riskOutline, type LandDistrictView } from './landConditions'

const view = (over: Partial<LandDistrictView>): LandDistrictView => ({
  region_id: 'r', name: 'R', province: null, level: 'normal', p: 0,
  share: { watch: 0, warning: 0, severe: 0 }, squares: 1000, main_driver: null, ...over,
})

describe('landConditions', () => {
  it('says all clear when no land is at risk', () => {
    expect(headline(view({}), 'drought')).toMatch(/normal condition/)
    expect(headline(view({}), 'flood')).toMatch(/No farmland is expected to flood/)
  })

  it('names the share, the squares and the worst level', () => {
    const d = view({ level: 'warning', share: { watch: 0.2, warning: 0.1, severe: 0 } })
    expect(atRiskShare(d)).toBeCloseTo(0.3)
    expect(headline(d, 'drought')).toBe('30% of farmland (300 of 1,000 squares) shows signs of drought, up to warning level.')
    expect(headline(d, 'flood')).toMatch(/could flood in the next 8 days, up to warning level/)
  })

  it('ranks worst level first, then the most land at risk', () => {
    const a = view({ region_id: 'a', name: 'A', level: 'watch', share: { watch: 0.9, warning: 0, severe: 0 } })
    const b = view({ region_id: 'b', name: 'B', level: 'severe', share: { watch: 0, warning: 0, severe: 0.05 } })
    const c = view({ region_id: 'c', name: 'C', level: 'watch', share: { watch: 0.1, warning: 0, severe: 0 } })
    expect(rankDistricts([c, a, b]).map((d) => d.region_id)).toEqual(['b', 'a', 'c'])
    expect(countByLevel([a, b, c])).toEqual({ normal: 0, watch: 2, warning: 0, severe: 1 })
  })

  it('builds bar segments that add up to the whole district', () => {
    const segs = levelSegments(view({ share: { watch: 0.25, warning: 0.05, severe: 0 } }))
    expect(segs.map((s) => s.level)).toEqual(['warning', 'watch', 'normal'])
    expect(segs.reduce((s, x) => s + x.share, 0)).toBeCloseTo(1)
  })

  it('notes radar water and the rain forecast on flood squares', () => {
    const [q] = floodSquares([{ cell_id: 'x', lon: 68, lat: 28, p_flood: 0.7, risk_level: 'severe', main_driver: 'm', wet_now: true, rain_forecast_mm: 41.6 }])
    expect(q.p).toBe(0.7)
    expect(q.note).toBe('Under water now (radar) · Rain forecast 42 mm')
  })
})

describe('riskOutline', () => {
  const sq = (id: string, level: string) => {
    const [x, y] = id.split(',').map(Number)
    return { cell_id: id, lon: 70 + x * 0.0103, lat: 30 + y * 0.009, risk_level: level, p: 0.5, main_driver: null }
  }
  it('draws only the outer edges of a block of risky squares', () => {
    // 2 x 1 block of risky squares next to a normal one: 6 outer edges, none shared.
    const out = riskOutline([sq('0,0', 'warning'), sq('1,0', 'severe'), sq('2,0', 'normal')])
    expect(out).toHaveLength(6)
  })
  it('ignores squares below the chosen level', () => {
    expect(riskOutline([sq('0,0', 'watch')], 'warning')).toHaveLength(0)
    expect(riskOutline([sq('0,0', 'normal')])).toHaveLength(0)
  })
})
