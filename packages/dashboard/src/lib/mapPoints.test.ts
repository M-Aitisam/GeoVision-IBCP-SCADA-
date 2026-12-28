import { describe, expect, it } from 'vitest'

import { clusterColour, clusterPoints, heatWeight, isOneSpot, type MapPoint } from './mapPoints'
import { STEP_COLOURS } from './severity'

const at = (id: string, lat: number, lng: number, severity: string | null = null): MapPoint => ({ id, kind: 'report', lat, lng, label: id, detail: '', severity, href: '/' })

describe('map point clusters', () => {
  const lahore = at('a', 31.55, 74.34, 'low')
  const nearLahore = at('b', 31.6, 74.4, 'critical')
  const karachi = at('c', 24.86, 67.01)

  it('joins neighbours when zoomed out and separates them when zoomed in', () => {
    expect(clusterPoints([lahore, nearLahore, karachi], 5).map((c) => c.points.length)).toEqual([2, 1])
    expect(clusterPoints([lahore, nearLahore, karachi], 12)).toHaveLength(3)
  })

  it('counts every point once', () => {
    const many = Array.from({ length: 200 }, (_, i) => at(String(i), 24 + (i % 12), 62 + (i % 14)))
    for (const zoom of [4, 7, 10]) {
      expect(clusterPoints(many, zoom).flatMap((c) => c.points.map((p) => p.id)).sort()).toEqual(many.map((p) => p.id).sort())
    }
  })

  it('takes the colour of its most severe member', () => {
    const [cluster] = clusterPoints([lahore, nearLahore], 5)
    expect(clusterColour(cluster)).toBe(STEP_COLOURS[4])
    expect(heatWeight(nearLahore)).toBeGreaterThan(heatWeight(lahore))
  })

  it('knows when zooming cannot split a group', () => {
    expect(isOneSpot(clusterPoints([lahore, { ...lahore, id: 'd' }], 5)[0])).toBe(true)
    expect(isOneSpot(clusterPoints([lahore, nearLahore], 5)[0])).toBe(false)
  })
})
