// packages/dashboard/src/lib/pagePermissions.test.ts
//
// Which key governs which page, and the sidebar filter built on it.
//
// The mapping is the part that can silently go wrong: a sidebar entry whose
// href resolves to no key is permanently visible however the policy is
// configured, and one that resolves to the wrong key disappears when a
// different page is hidden. Both are quiet failures, so they are asserted
// rather than assumed.
import { describe, expect, it } from 'vitest'

import { pageAllowed, pageKeyForHref, pageKeyForPath } from './pagePermissions'
import { ADMIN_ITEMS, ML_ITEMS, NAV_SECTIONS, visibleSections } from '@/components/shell/navigation'

describe('pageKeyForPath', () => {
  it.each([
    ['/dashboard', 'dashboard'],
    ['/dashboard/', 'dashboard'],
    ['/geovision', 'geovision'],
    ['/geovision/alerts/', 'geovision.alerts'],
    ['/geovision/risk-index', 'geovision.risk_index'],
    ['/flood/', 'flood'],
    ['/forecast/', 'predictions'],
    ['/forecast', 'predictions'],
    ['/admin', 'admin.overview'],
    ['/admin/users/', 'admin.users'],
  ])('maps %s to %s', (path, key) => {
    expect(pageKeyForPath(path)).toBe(key)
  })

  it('maps every ML page to the one shared key', () => {
    // One feature, one backend gate (require_operator on /ml/admin/*), one
    // toggle. Six keys would offer 64 combinations, almost all incoherent.
    for (const item of ML_ITEMS) {
      expect(pageKeyForPath(item.href)).toBe('admin.model_performance')
    }
    expect(pageKeyForPath('/admin/model-performance/versions/')).toBe(
      'admin.model_performance'
    )
  })

  it('leaves /admin/settings ungoverned, so a save cannot hide the way back', () => {
    expect(pageKeyForPath('/admin/settings/')).toBeNull()
  })

  it('leaves an unclassified path ungoverned rather than denied', () => {
    // An omission here must not make a page unreachable.
    expect(pageKeyForPath('/change-password/')).toBeNull()
    expect(pageKeyForPath('/login/')).toBeNull()
    expect(pageKeyForPath(null)).toBeNull()
  })
})

describe('pageKeyForHref', () => {
  it('gives each of the four anchor entries its own sidebar-only key', () => {
    expect(pageKeyForHref('/geovision#satellite')).toBe('nav.satellite')
    expect(pageKeyForHref('/geovision#pipeline')).toBe('nav.pipeline')
    expect(pageKeyForHref('/geovision#status')).toBe('nav.status')
    expect(pageKeyForHref('/geovision?view=map')).toBe('nav.district_map')
  })

  it('rides query views on their route key rather than giving each one', () => {
    // Drought and Flood are both the risk-index page; a policy that permitted
    // the page but hid one of its views would not survive the first URL.
    expect(pageKeyForHref('/geovision/risk-index?hazard=drought')).toBe('geovision.risk_index')
    expect(pageKeyForHref('/geovision/risk-index?hazard=flood')).toBe('geovision.risk_index')
    expect(pageKeyForHref('/geovision?view=situation')).toBe('geovision')
    expect(pageKeyForHref('/geovision?view=map&layer=damage')).toBe('nav.district_map')
  })

  it('resolves a key for every sidebar entry that is not Settings', () => {
    // An entry with no key can never be hidden, whatever the matrix says.
    const unresolved = NAV_SECTIONS.flatMap((s) => s.items)
      .filter((i) => i.href !== '/admin/settings')
      .filter((i) => pageKeyForHref(i.href) === null)
      .map((i) => i.name)
    expect(unresolved).toEqual([])
  })

  it('resolves a key for every admin tab-strip entry but Settings', () => {
    const unresolved = ADMIN_ITEMS.filter((i) => i.href !== '/admin/settings').filter(
      (i) => pageKeyForHref(i.href) === null
    )
    expect(unresolved).toEqual([])
  })
})

describe('pageAllowed', () => {
  it('never restricts a super_admin', () => {
    // Not a configurable column on the server either: the tier that fixes a
    // mistaken policy cannot be subject to it.
    expect(pageAllowed('super_admin', 'flood', [])).toBe(true)
  })

  it('permits while the policy is unknown', () => {
    expect(pageAllowed('operator', 'flood', null)).toBe(true)
  })

  it('permits an ungoverned page', () => {
    expect(pageAllowed('operator', null, [])).toBe(true)
  })

  it('denies a governed page absent from the list', () => {
    expect(pageAllowed('operator', 'flood', ['dashboard'])).toBe(false)
    expect(pageAllowed('operator', 'flood', ['dashboard', 'flood'])).toBe(true)
  })
})

describe('the sidebar under a configured policy', () => {
  const names = (role: string, keys?: string[] | null) =>
    visibleSections(role, keys).flatMap((s) => s.items.map((i) => i.name))

  it('hides a page withheld from the role', () => {
    const permitted = ['dashboard', 'geovision', 'soil']
    expect(names('operator', permitted)).not.toContain('Flood SCADA')
    expect(names('operator', permitted)).toContain('Soil & Crop')
  })

  it('shows a super_admin everything regardless of the policy', () => {
    const withNothing = names('super_admin', [])
    expect(withNothing).toEqual(names('super_admin', null))
    expect(withNothing).toContain('Flood SCADA')
    expect(withNothing).toContain('Settings')
  })

  it('keeps Settings visible to a super_admin when every key is withheld', () => {
    // It carries no key, so the policy cannot reach it.
    expect(names('super_admin', [])).toContain('Settings')
  })

  it('never shows Settings to a plain admin, policy or not', () => {
    // The role ladder still applies: the matrix narrows access, it cannot
    // widen it.
    expect(names('admin', null)).not.toContain('Settings')
    expect(names('admin', ['admin.users'])).not.toContain('Settings')
  })

  it('cannot widen the role ladder', () => {
    // Permitting admin.users for a viewer in the matrix must not reveal it:
    // the API still applies require_admin.
    expect(names('viewer', ['admin.users', 'dashboard'])).not.toContain('Users')
  })

  it('hides the four anchors independently of /geovision itself', () => {
    const permitted = ['geovision', 'dashboard']
    const visible = names('operator', permitted)
    expect(visible).toContain('GIS Command')
    expect(visible).not.toContain('Satellite')
    expect(visible).not.toContain('Data Pipeline')
    expect(visible).not.toContain('System Status')
    expect(visible).not.toContain('District Map')
  })

  it('hides all six ML entries together, since they share one key', () => {
    const permitted = ['dashboard', 'admin.overview']
    const visible = names('admin', permitted)
    for (const item of ML_ITEMS) {
      expect(visible).not.toContain(item.name)
    }
    // And shows all six when the key is permitted.
    const withMl = names('admin', [...permitted, 'admin.model_performance'])
    for (const item of ML_ITEMS) {
      expect(withMl).toContain(item.name)
    }
  })

  it('drops a section that the policy empties rather than leaving a heading', () => {
    const sections = visibleSections('operator', ['dashboard'])
    expect(sections.every((s) => s.items.length > 0)).toBe(true)
  })
})
