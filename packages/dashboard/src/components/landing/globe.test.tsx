// packages/dashboard/src/components/landing/globe.test.tsx
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import Globe3D, { project, shouldAnimate, toVec } from './Globe3D'
import { DISTRICTS, provinceCounts } from './districts'

describe('globe geometry', () => {
  it('puts the view centre at the middle of the visible face', () => {
    const [x, y, depth] = project(toVec(30, 69), 30, 69)
    expect(Math.abs(x)).toBeLessThan(1e-9)
    expect(Math.abs(y)).toBeLessThan(1e-9)
    expect(depth).toBeCloseTo(1)
  })

  it('places the antipode behind the globe and north above the centre', () => {
    expect(project(toVec(-30, -111), 30, 69)[2]).toBeCloseTo(-1)
    expect(project(toVec(40, 69), 30, 69)[1]).toBeGreaterThan(0)
    expect(project(toVec(30, 75), 30, 69)[0]).toBeGreaterThan(0) // east is to the right
  })

  it('does not animate under reduced motion', () => {
    const original = window.matchMedia
    window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia
    expect(shouldAnimate()).toBe(false)
    window.matchMedia = original
  })

  it('renders an accessible canvas even without a 2D context', () => {
    render(<Globe3D />)
    expect(screen.getByRole('img', { name: /119 monitored districts/ })).toBeInTheDocument()
  })
})

describe('district data', () => {
  it('holds the 119 monitored districts with plausible coordinates', () => {
    expect(DISTRICTS).toHaveLength(119)
    expect(new Set(DISTRICTS.map((d) => d[0])).size).toBe(119)
    for (const [, , , lat, lon] of DISTRICTS) {
      expect(lat).toBeGreaterThan(23)
      expect(lat).toBeLessThan(38)
      expect(lon).toBeGreaterThan(60)
      expect(lon).toBeLessThan(78)
    }
    expect(provinceCounts().reduce((s, p) => s + p.count, 0)).toBe(119)
    expect(provinceCounts().find((p) => p.province === 'Punjab')?.count).toBe(34)
  })
})
