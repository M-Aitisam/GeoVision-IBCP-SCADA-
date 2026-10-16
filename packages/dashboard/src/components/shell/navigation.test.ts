// packages/dashboard/src/components/shell/navigation.test.ts
import { describe, expect, it } from 'vitest'
import { NAV_SECTIONS, isNavItemActive, navPath, visibleSections } from './navigation'

const names = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.name))

describe('visibleSections', () => {
  it('shows operator-only entries to admins and operators', () => {
    expect(names('admin')).toContain('Data Pipeline')
    expect(names('operator')).toContain('Data Pipeline')
  })

  it('is case insensitive, since role casing varies across the API', () => {
    expect(names('ADMIN')).toContain('Data Pipeline')
  })

  // Failing closed matters: a viewer seeing an ingestion control they cannot
  // use produces a confusing 403 rather than a clean absence.
  it.each([null, undefined, 'viewer', 'nonsense'])(
    'hides operator-only entries from %p',
    (role) => {
      expect(names(role as string | null | undefined)).not.toContain('Data Pipeline')
      expect(names(role as string | null | undefined)).not.toContain('System Status')
    }
  )

  it('still shows unrestricted entries to a viewer', () => {
    expect(names('viewer')).toContain('GIS Command')
    expect(names('viewer')).toContain('Overview')
  })

  it('drops sections that end up empty rather than rendering a bare heading', () => {
    const sections = visibleSections('viewer')
    expect(sections.every((s) => s.items.length > 0)).toBe(true)
  })

  it('gives every entry a description, used as the sidebar tooltip', () => {
    const all = NAV_SECTIONS.flatMap((s) => s.items)
    expect(all.every((i) => i.description.length > 0)).toBe(true)
  })
})

describe('workflow navigation', () => {
  it('groups the sidebar as situation → analysis → operations → data → administration → ML', () => {
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual([
      'Situation',
      'Analysis',
      'Operations',
      'Data',
      'Administration',
      'ML Intelligence',
    ])
  })

  it('lists every href once, so no route appears twice', () => {
    const hrefs = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href))
    expect(new Set(hrefs).size).toBe(hrefs.length)
  })

  it('keeps admin-only entries admin-only after the move', () => {
    expect(names('operator')).toContain('Data quality')
    expect(names('operator')).not.toContain('Users')
    expect(names('viewer')).not.toContain('Data quality')
  })

  it('highlights only the plain entry for a shared page', () => {
    expect(isNavItemActive('/geovision', '/geovision/')).toBe(true)
    expect(isNavItemActive('/geovision?view=map', '/geovision/')).toBe(false)
    expect(isNavItemActive('/geovision#satellite', '/geovision/')).toBe(false)
    expect(navPath('/geovision/risk-index?hazard=flood')).toBe('/geovision/risk-index')
  })
})

describe('ML Intelligence navigation', () => {
  it('has its own section with the six ML pages', () => {
    const ml = NAV_SECTIONS.find((s) => s.label === 'ML Intelligence')
    expect(ml?.items.map((i) => i.name)).toEqual([
      'Model Overview',
      'Training',
      'Evaluation',
      'Predictions',
      'Feature Analysis',
      'Model Versions',
    ])
  })

  it('is hidden from viewers and plain users', () => {
    expect(names('viewer')).not.toContain('Training')
    expect(names('user')).not.toContain('Model Overview')
    expect(names('operator')).toContain('Evaluation')
  })
})
