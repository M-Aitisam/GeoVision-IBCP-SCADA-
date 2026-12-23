// packages/dashboard/src/components/shell/navigation.test.ts
import { describe, expect, it } from 'vitest'
import { ADMIN_ITEMS, NAV_SECTIONS, isNavItemActive, navPath, visibleSections } from './navigation'
import { RETIRED_ROUTES, retiredRedirect } from '@/lib/pagePermissions'

const names = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.name))

const hrefs = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.href))

describe('the simplified menu', () => {
  it('is seven plain destinations for an administrator, in this order', () => {
    expect(names('admin')).toEqual([
      'Home',
      'Map',
      'Forecast',
      'Alerts',
      'Field Reports',
      'Districts',
      'Users',
    ])
  })

  it('shows a super_admin the same seven, with no technical pages', () => {
    expect(names('super_admin')).toEqual(names('admin'))
  })

  it.each(['viewer', 'user', 'operator', 'admin', 'super_admin', null])(
    'never lists a model, satellite, pipeline or placeholder page for %p',
    (role) => {
      const listed = hrefs(role).map(navPath)
      for (const path of listed) {
        expect(retiredRedirect(path)).toBeNull()
      }
      expect(names(role)).not.toContain('Satellite')
      expect(names(role)).not.toContain('Data Pipeline')
      expect(names(role)).not.toContain('Model Overview')
    }
  )

  it('lists every href once, so no route appears twice', () => {
    const all = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.href))
    expect(new Set(all).size).toBe(all.length)
  })

  it('gives every entry a description, used as the sidebar tooltip', () => {
    const all = NAV_SECTIONS.flatMap((s) => s.items)
    expect(all.every((i) => i.description.length > 0)).toBe(true)
  })
})

describe('visibleSections', () => {
  it('shows Field Reports to operators but not Users', () => {
    expect(names('operator')).toContain('Field Reports')
    expect(names('operator')).not.toContain('Users')
  })

  it('is case insensitive, since role casing varies across the API', () => {
    expect(names('ADMIN')).toContain('Users')
    expect(names('SUPER_ADMIN')).toContain('Users')
  })

  // Failing closed matters: a viewer seeing a review queue they cannot use
  // produces a confusing 403 rather than a clean absence.
  it.each([null, undefined, 'viewer', 'nonsense'])('hides restricted entries from %p', (role) => {
    expect(names(role as string | null | undefined)).not.toContain('Field Reports')
    expect(names(role as string | null | undefined)).not.toContain('Users')
  })

  it('still shows the shared entries to a viewer', () => {
    expect(names('viewer')).toEqual(['Home', 'Map', 'Forecast', 'Alerts', 'Districts'])
  })

  it('drops sections that end up empty rather than rendering a bare heading', () => {
    expect(visibleSections('viewer').every((s) => s.items.length > 0)).toBe(true)
  })
})

describe('the admin tab strip', () => {
  it('keeps the account and review pages, and no technical page', () => {
    expect(ADMIN_ITEMS.map((i) => i.href)).toEqual([
      '/admin/users',
      '/admin/field-reports',
      '/admin/field-operations',
      '/admin/alerts',
      '/admin/audit-logs',
      '/admin/settings',
    ])
    for (const item of ADMIN_ITEMS) expect(retiredRedirect(item.href)).toBeNull()
  })
})

describe('retired routes', () => {
  it.each([
    ['/admin/', '/admin/field-reports'],
    ['/admin/model-performance/', '/dashboard'],
    ['/admin/model-performance/training/', '/dashboard'],
    ['/admin/data-quality/', '/dashboard'],
    ['/flood/', '/dashboard'],
    ['/soil/', '/dashboard'],
  ])('sends %s to %s', (path, to) => {
    expect(retiredRedirect(path)).toBe(to)
  })

  it.each(['/admin/users/', '/admin/field-reports/', '/dashboard/', '/geovision/', '/forecast/', null])(
    'leaves %p alone',
    (path) => {
      expect(retiredRedirect(path)).toBeNull()
    }
  )

  it('matches a prefix only at a path boundary', () => {
    expect(retiredRedirect('/admin/model-performance-notes')).toBeNull()
    expect(RETIRED_ROUTES.length).toBeGreaterThan(0)
  })
})

describe('active state', () => {
  it('highlights only the plain entry for a shared page', () => {
    expect(isNavItemActive('/geovision', '/geovision/')).toBe(true)
    expect(isNavItemActive('/geovision?view=map', '/geovision/')).toBe(false)
    expect(navPath('/geovision/risk-index?hazard=flood')).toBe('/geovision/risk-index')
  })
})
