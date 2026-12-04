// packages/dashboard/src/lib/districtGeometry.test.ts
//
// Province and outer borders are picked out of the district polygons, never
// drawn by hand: an edge between two provinces is a province border (drawn
// once), an edge between two districts of one province is not drawn, and an
// edge with nothing beyond it is the outer border.
import type { FeatureCollection, Position } from 'geojson'
import { describe, expect, it } from 'vitest'

import { boundsOf, containsPoint, deriveBorders, districtsFrom, labelPoint, shortName } from './districtGeometry'
import { columnHeight, heightDomain, MAX_COLUMN_M, MIN_COLUMN_M, NO_VALUE_SLAB_M } from './map3d'

const square = (x0: number, y0: number, size = 1): Position[] => [
  [x0, y0],
  [x0 + size, y0],
  [x0 + size, y0 + size],
  [x0, y0 + size],
  [x0, y0],
]

function fc(...parts: Array<{ id: string; province: string; ring: Position[]; hole?: Position[] }>): FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: parts.map((p) => ({
      type: 'Feature',
      properties: { region_id: p.id, name: `${p.id} District`, province: p.province },
      geometry: { type: 'Polygon', coordinates: p.hole ? [p.ring, p.hole] : [p.ring] },
    })),
  }
}

/** Total length (degrees) of a border collection. */
function length(c: FeatureCollection): number {
  let total = 0
  for (const f of c.features) {
    for (const line of (f.geometry as { coordinates: Position[][] }).coordinates) {
      for (let i = 1; i < line.length; i += 1) total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1])
    }
  }
  return total
}

/** Whether any border segment runs along the given vertical line x between y0 and y1. */
function hasVertical(c: FeatureCollection, x: number, y0: number, y1: number): boolean {
  for (const f of c.features) {
    for (const line of (f.geometry as { coordinates: Position[][] }).coordinates) {
      for (let i = 1; i < line.length; i += 1) {
        const [a, b] = [line[i - 1], line[i]]
        if (Math.abs(a[0] - x) < 1e-9 && Math.abs(b[0] - x) < 1e-9 && Math.min(a[1], b[1]) >= y0 - 1e-9 && Math.max(a[1], b[1]) <= y1 + 1e-9) return true
      }
    }
  }
  return false
}

describe('deriveBorders', () => {
  // A1 | A2 | B1 in a row, at Pakistan latitudes.
  const districts = districtsFrom(
    fc(
      { id: 'A1', province: 'A', ring: square(68, 30) },
      { id: 'A2', province: 'A', ring: square(69, 30) },
      { id: 'B1', province: 'B', ring: square(70, 30) }
    )
  )
  const borders = deriveBorders(districts)

  it('draws the edge between two provinces, once', () => {
    expect(hasVertical(borders.province, 70, 30, 31)).toBe(true)
    expect(length(borders.province)).toBeCloseTo(1, 6)
  })

  it('does not draw the edge between two districts of the same province', () => {
    expect(hasVertical(borders.province, 69, 30, 31)).toBe(false)
    expect(hasVertical(borders.outer, 69, 30, 31)).toBe(false)
  })

  it('draws the outer edge all round', () => {
    // 3 x 1 block: perimeter 8.
    expect(length(borders.outer)).toBeCloseTo(8, 6)
  })

  it('steps over a simplification gap between neighbours', () => {
    const gapped = districtsFrom(
      fc(
        { id: 'A1', province: 'A', ring: square(68, 30) },
        // 0.01° (~1 km) gap, as independent 1 km simplification leaves.
        { id: 'B1', province: 'B', ring: square(69.01, 30) }
      )
    )
    const b = deriveBorders(gapped)
    expect(length(b.province)).toBeCloseTo(1, 6)
    expect(hasVertical(b.outer, 69, 30, 31)).toBe(false)
  })
})

describe('district helpers', () => {
  it('respects holes when testing a point', () => {
    const [d] = districtsFrom(fc({ id: 'H', province: 'A', ring: square(68, 30, 3), hole: square(69, 31, 1) }))
    expect(containsPoint(d, 68.5, 30.5)).toBe(true)
    expect(containsPoint(d, 69.5, 31.5)).toBe(false)
  })

  it('puts the label inside even a U-shaped district', () => {
    const u: Position[] = [
      [68, 30], [71, 30], [71, 33], [70, 33], [70, 31], [69, 31], [69, 33], [68, 33], [68, 30],
    ]
    const [d] = districtsFrom(fc({ id: 'U', province: 'A', ring: u }))
    const [lon, lat] = labelPoint(d)
    expect(containsPoint(d, lon, lat)).toBe(true)
  })

  it('closes an unclosed ring and skips non-polygon features', () => {
    const open: FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        { type: 'Feature', properties: { region_id: '1' }, geometry: { type: 'Polygon', coordinates: [square(68, 30).slice(0, 4)] } },
        { type: 'Feature', properties: { region_id: '2' }, geometry: { type: 'LineString', coordinates: [[68, 30], [69, 31]] } },
      ],
    }
    const ds = districtsFrom(open)
    expect(ds).toHaveLength(1)
    expect(containsPoint(ds[0], 68.5, 30.5)).toBe(true)
    expect(boundsOf(ds)).toEqual([
      [68, 30],
      [69, 31],
    ])
  })

  it('shortens names for labels only', () => {
    expect(shortName('Nasirabad District')).toBe('Nasirabad')
    expect(shortName('Khyber Agency')).toBe('Khyber Agency')
  })
})

describe('column heights', () => {
  it('scales a 0–100 score onto the column range', () => {
    expect(columnHeight(0, [0, 100])).toBe(MIN_COLUMN_M)
    expect(columnHeight(100, [0, 100])).toBe(MAX_COLUMN_M)
    expect(columnHeight(50, [0, 100])).toBe(Math.round(MIN_COLUMN_M + (MAX_COLUMN_M - MIN_COLUMN_M) / 2))
  })

  it('keeps a district without a value flat', () => {
    expect(columnHeight(null, [0, 100])).toBe(NO_VALUE_SLAB_M)
    expect(columnHeight(Number.NaN, [0, 100])).toBe(NO_VALUE_SLAB_M)
  })

  it('stretches over the values shown when the layer has no fixed scale', () => {
    expect(heightDomain(null, [0.2, null, 0.6])).toEqual([0.2, 0.6])
    expect(heightDomain([0, 100], [5])).toEqual([0, 100])
    expect(heightDomain(null, [null])).toBeNull()
  })
})
