// packages/dashboard/src/components/shell/navigation.test.ts
import { describe, expect, it } from 'vitest'
import {
  ADMIN_ITEMS, ADMIN_PAGES, OFFICER_ITEMS, OPERATOR_ITEMS, READER_ITEMS, isNavItemActive, navPath, searchablePages, visibleSections,
} from './navigation'
import { RETIRED_ROUTES, pageKeyForHref, retiredRedirect } from '@/lib/pagePermissions'

const names = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.name))

const hrefs = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.href))

describe('the menu', () => {
  it('lists its entries in this order', () => {
    expect(names('admin')).toEqual([
      'Home',
      'Map',
      'Forecast',
      'Alerts',
      'Districts',
      'Users',
      'Field Reports',
      'Activity Log',
      'Data Quality',
    ])
  })

  it('adds only Settings for a super_admin', () => {
    expect(names('super_admin').filter((n) => !names('admin').includes(n))).toEqual(['Settings'])
    expect(names('super_admin')).toHaveLength(10)
    expect(hrefs('admin')[0]).toBe('/admin')
    expect(hrefs('operator')[0]).toBe('/admin')
    expect(hrefs('viewer')[0]).toBe('/dashboard')
  })

  it('gives an operator five entries', () => {
    expect(names('operator')).toEqual(['Home', 'Field Reports', 'Alerts', 'Alert settings', 'Data Quality'])
  })

  it('gives a field officer ten of their own and nothing of anyone else', () => {
    expect(names('field_officer')).toEqual([
      'Overview', 'Drought', 'Flood', 'Agriculture', 'Map', 'Explore', 'Inspections', 'Reports', 'Alerts', 'Profile',
    ])
    expect(hrefs('field_officer').every((h) => h === '/officer' || h.startsWith('/officer/'))).toBe(true)
    for (const role of ['viewer', 'operator', 'admin', 'super_admin', null]) {
      expect(hrefs(role).some((h) => h.startsWith('/officer'))).toBe(false)
    }
  })

  it('drops an officer page the policy withholds, but never Overview or Profile', () => {
    expect(visibleSections('field_officer', []).flatMap((s) => s.items.map((i) => i.name))).toEqual(['Overview', 'Profile'])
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
    for (const list of [ADMIN_ITEMS, OPERATOR_ITEMS, OFFICER_ITEMS, READER_ITEMS]) {
      expect(new Set(list.map((i) => i.href)).size).toBe(list.length)
    }
  })

  it('gives every entry a description, used as the sidebar tooltip', () => {
    const all = [...ADMIN_ITEMS, ...OPERATOR_ITEMS, ...OFFICER_ITEMS, ...READER_ITEMS]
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

  it('groups what administers the system apart from what watches the districts', () => {
    const sections = (role: string) => visibleSections(role).map((s) => [s.label, s.items.length])
    expect(sections('super_admin')).toEqual([['Menu', 5], ['Administration', 5]])
    expect(sections('operator')).toEqual([['Menu', 3], ['Administration', 2]])
    expect(sections('field_officer')).toEqual([['Menu', 10]])
  })

  it('drops sections that end up empty rather than rendering a bare heading', () => {
    expect(visibleSections('viewer').every((s) => s.items.length > 0)).toBe(true)
  })
})

describe('search', () => {
  it('still finds the pages an operator menu leaves out, and only those they may open', () => {
    const found = searchablePages('operator').map((i) => i.name)
    expect(found).toEqual(expect.arrayContaining(['Map', 'Forecast', 'Districts']))
    for (const name of ['Users', 'Inspections', 'Activity Log', 'Settings']) expect(found).not.toContain(name)
    expect(new Set(found).size).toBe(found.length)
  })

  it('offers a field officer their own pages only', () => {
    expect(searchablePages('field_officer')).toEqual(OFFICER_ITEMS)
    expect(OFFICER_ITEMS.filter((i) => pageKeyForHref(i.href) === null).map((i) => i.name)).toEqual(['Overview', 'Profile'])
  })
})

describe('the admin tab strip', () => {
  it('keeps the account and review pages, and no technical page', () => {
    expect(ADMIN_PAGES.map((i) => i.href)).toEqual([
      '/admin',
      '/admin/users',
      '/admin/field-reports',
      '/admin/field-operations',
      '/admin/alerts/settings',
      '/admin/audit-logs',
      '/admin/data-quality',
      '/admin/settings',
    ])
    for (const item of ADMIN_PAGES) expect(retiredRedirect(item.href)).toBeNull()
  })
})

describe('retired routes', () => {
  it.each([
    ['/admin/model-performance/', '/dashboard'],
    ['/admin/model-performance/training/', '/dashboard'],
    ['/flood/', '/dashboard'],
    ['/soil/', '/dashboard'],
  ])('sends %s to %s', (path, to) => {
    expect(retiredRedirect(path)).toBe(to)
  })

  it.each(['/admin/', '/admin/data-quality/', '/admin/users/', '/admin/field-reports/', '/dashboard/', '/geovision/', '/forecast/', null])(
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
