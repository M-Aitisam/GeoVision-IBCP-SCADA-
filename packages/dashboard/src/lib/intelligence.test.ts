import { describe, expect, it } from 'vitest'

import type { HazardContributor } from '@/services/api/geovisionApi'
import { decodeTarget, encodeTarget, useIntelligenceDrawer } from '@/store/intelligenceDrawer'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import {
  ageLabel,
  confidenceTier,
  contributionShare,
  layerForHazard,
  levelDirection,
  links,
  lowerTier,
  rankContributors,
  riskBandLabel,
} from './intelligence'

const c = (component: string, value: number | null, contribution: number, anomaly: number | null = null): HazardContributor => ({
  component,
  label: component,
  value,
  anomaly,
  weight: 0.25,
  contribution,
  direction: 'stable',
  detail: '',
})

describe('links', () => {
  it('builds cross-module links that carry the district', () => {
    expect(links.map('PK-1', 'flood')).toBe('/geovision/?view=map&region=PK-1&layer=flood')
    expect(links.risk('PK-1', 'heat_stress')).toBe('/geovision/risk-index/?region=PK-1&hazard=heat_stress')
    expect(links.report('PK-1')).toBe('/geovision/reports/?region=PK-1&type=district')
    expect(links.alerts({ alert: 'AL-1' })).toBe('/geovision/alerts/?alert=AL-1')
  })

  it('omits empty parameters rather than sending them blank', () => {
    expect(links.risk(null, null)).toBe('/geovision/risk-index/')
    expect(links.report(null, null)).toBe('/geovision/reports/')
  })

  it('maps hazards to the map layer that shows them, and nothing for unknowns', () => {
    expect(layerForHazard('building_damage')).toBe('damage')
    expect(layerForHazard('multi_hazard')).toBe('risk')
    expect(layerForHazard('unknown')).toBeNull()
  })
})

describe('risk direction and bands', () => {
  it('compares stored levels on their own scale', () => {
    expect(levelDirection('MEDIUM', 'HIGH')).toBe('increasing')
    expect(levelDirection('SEVERE', 'WATCH')).toBe('decreasing')
    expect(levelDirection('HIGH', 'HIGH')).toBe('stable')
  })

  it('reports no direction without a previous scored level', () => {
    expect(levelDirection(null, 'HIGH')).toBeNull()
    expect(levelDirection('INSUFFICIENT_DATA', 'HIGH')).toBeNull()
  })

  it('uses the specified 80/60/40 boundaries', () => {
    expect(riskBandLabel(80)).toBe('CRITICAL')
    expect(riskBandLabel(79.9)).toBe('HIGH')
    expect(riskBandLabel(60)).toBe('HIGH')
    expect(riskBandLabel(40)).toBe('MEDIUM')
    expect(riskBandLabel(39)).toBe('LOW')
    expect(riskBandLabel(null)).toBeNull()
  })
})

describe('explainability', () => {
  it('ranks by contribution and puts missing inputs last instead of dropping them', () => {
    const ranked = rankContributors([c('spi', 0.4, 10), c('ndvi', null, 0), c('lst', 0.9, 30)])
    expect(ranked.map((r) => r.component)).toEqual(['lst', 'spi', 'ndvi'])
  })

  it('treats an anomaly-only input as present, not missing', () => {
    // Real shape: nighttime LST anomaly +4.19 SD with a null raw value.
    const all = [c('lst_night', null, 40, 4.19), c('lst_day', 18.49, 1.8, 0.09)]
    expect(rankContributors(all)[0].component).toBe('lst_night')
    expect(contributionShare(all[0], all)).toBeCloseTo(95.7, 1)
  })

  it('gives no share to an input without a value', () => {
    const all = [c('a', 1, 30), c('b', 1, 10), c('m', null, 0)]
    expect(contributionShare(all[0], all)).toBe(75)
    expect(contributionShare(all[2], all)).toBeNull()
  })
})

describe('confidenceTier', () => {
  it("prefers the engine's own confidence and says so", () => {
    const r = confidenceTier(0.82, [])
    expect(r.tier).toBe('HIGH')
    expect(r.basis).toMatch(/82%/)
  })

  it('falls back to the share of inputs present, ignoring unchecked ones', () => {
    const r = confidenceTier(null, [
      { label: 'a', available: true },
      { label: 'b', available: false },
      { label: 'c', available: null },
    ])
    expect(r.tier).toBe('MODERATE')
    expect(r.basis).toBe('1 of 2 supporting inputs available')
  })

  it('is LIMITED when nothing could be checked', () => {
    expect(confidenceTier(undefined, [{ label: 'a', available: null }]).tier).toBe('LIMITED')
  })
})

describe('lowerTier', () => {
  it('keeps the weaker tier', () => {
    expect(lowerTier('HIGH', 'LIMITED')).toBe('LIMITED')
    expect(lowerTier('MODERATE', 'HIGH')).toBe('MODERATE')
  })
})

describe('ageLabel', () => {
  const now = new Date('2026-10-05T12:00:00Z')
  it('describes age without inventing a date', () => {
    expect(ageLabel('2026-10-05T10:00:00Z', now)).toBe('2h ago')
    expect(ageLabel('2026-10-03T12:00:00Z', now)).toBe('2d ago')
    expect(ageLabel(null, now)).toBeNull()
    expect(ageLabel('not a date', now)).toBeNull()
  })
})

describe('intelligence drawer store', () => {
  it('round-trips the ?investigate= value and rejects junk', () => {
    expect(decodeTarget(encodeTarget({ kind: 'region', regionId: 'PK-12' }))).toEqual({ kind: 'region', regionId: 'PK-12' })
    expect(decodeTarget('event:EV-1')).toEqual({ kind: 'event', eventId: 'EV-1' })
    expect(decodeTarget('nope')).toBeNull()
    expect(decodeTarget('region:')).toBeNull()
    expect(decodeTarget('other:x')).toBeNull()
  })

  it('keeps a back-stack and remembers the district for other pages', () => {
    const s = useIntelligenceDrawer.getState()
    s.close()
    s.open({ kind: 'region', regionId: 'PK-1' })
    s.open({ kind: 'event', eventId: 'EV-1' })
    expect(useIntelligenceDrawer.getState().stack).toHaveLength(1)
    expect(useGeovisionFilters.getState().selectedRegionId).toBe('PK-1')
    useIntelligenceDrawer.getState().back()
    expect(useIntelligenceDrawer.getState().target).toEqual({ kind: 'region', regionId: 'PK-1' })
    useIntelligenceDrawer.getState().close()
    expect(useIntelligenceDrawer.getState().target).toBeNull()
  })
})
