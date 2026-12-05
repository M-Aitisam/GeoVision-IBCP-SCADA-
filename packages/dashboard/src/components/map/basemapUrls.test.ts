import { describe, expect, it } from 'vitest'

import { BASEMAP_STYLES, basemapSpec, fillOpacityFor, isBasemapStyle } from './basemapUrls'

describe('basemap styles', () => {
  it('offers default, street, satellite, hybrid and terrain', () => {
    expect(BASEMAP_STYLES.map((s) => s.key)).toEqual(['default', 'street', 'satellite', 'hybrid', 'terrain'])
  })

  it('uses keyless tile URLs only', () => {
    for (const { key } of BASEMAP_STYLES) {
      for (const theme of ['light', 'dark'] as const) {
        const spec = basemapSpec(key, theme)
        for (const url of [spec.base, spec.labels].filter(Boolean) as string[]) {
          expect(url).toMatch(/^https:\/\/server\.arcgisonline\.com\//)
          expect(url).not.toMatch(/key=|token=|access_token/i)
        }
        expect(spec.attribution).toMatch(/Esri/)
      }
    }
  })

  it('draws place names over imagery only for hybrid', () => {
    expect(basemapSpec('hybrid', 'light').labels).toMatch(/World_Boundaries_and_Places/)
    expect(basemapSpec('satellite', 'light').labels).toBeNull()
    expect(basemapSpec('satellite', 'light').base).toBe(basemapSpec('hybrid', 'light').base)
  })

  it('keeps the default canvas following the theme', () => {
    expect(basemapSpec('default', 'light').base).toMatch(/Light_Gray/)
    expect(basemapSpec('default', 'dark').base).toMatch(/Dark_Gray/)
    expect(basemapSpec('street', 'dark').base).toBe(basemapSpec('street', 'light').base)
  })

  it('lightens the district fill over busier basemaps', () => {
    expect(fillOpacityFor('default')).toBe(0.78)
    expect(fillOpacityFor('satellite')).toBeLessThan(fillOpacityFor('street'))
  })

  it('rejects unknown stored values', () => {
    expect(isBasemapStyle('terrain')).toBe(true)
    expect(isBasemapStyle('streetview')).toBe(false)
    expect(isBasemapStyle(null)).toBe(false)
  })
})
