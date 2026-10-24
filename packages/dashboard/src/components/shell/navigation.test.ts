// packages/dashboard/src/components/shell/navigation.test.ts
import { describe, expect, it } from 'vitest'
import { ADMIN_ITEMS, NAV_SECTIONS, isNavItemActive, navPath, visibleSections } from './navigation'

const names = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.name))

const hrefs = (role: string | null | undefined) =>
  visibleSections(role).flatMap((s) => s.items.map((i) => i.href))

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

// The regression this guards against: the role ladder was added to the API and
// to lib/roles.ts, but the filter here still did `roles.includes(role)`. Since
// 'super_admin' is not the string 'admin', the entire Administration section
// disappeared from the sidebar for the one account that outranks everyone.
describe('the role ladder in the sidebar', () => {
  const sectionLabels = (role: string) => visibleSections(role).map((s) => s.label)

  it('shows a super_admin every administration entry', () => {
    // Checked by href, not by name: ADMIN_ITEMS is the admin page's own tab
    // strip, and its ML entry reaches the sidebar under the ML Intelligence
    // group's label ('Model Overview') rather than its own, since listing both
    // would put /admin/model-performance in the sidebar twice. Every
    // administration route must still be reachable for the tier that outranks
    // everyone — which is the regression this guards against.
    const reachable = hrefs('super_admin')
    for (const item of ADMIN_ITEMS) {
      expect(reachable).toContain(item.href)
    }
    expect(sectionLabels('super_admin')).toContain('Administration')
    expect(sectionLabels('super_admin')).toContain('ML Intelligence')
  })

  it('shows a super_admin everything a plain admin sees', () => {
    expect(new Set(names('admin'))).toEqual(
      new Set(names('super_admin').filter((n) => names('admin').includes(n)))
    )
    // Nothing an admin can reach is hidden from the tier above it.
    for (const entry of names('admin')) {
      expect(names('super_admin')).toContain(entry)
    }
  })

  it('still shows a plain admin the admin-only entries', () => {
    expect(names('admin')).toContain('Users')
    expect(names('admin')).toContain('Audit logs')
  })

  it('hides admin-only entries from an operator but keeps the shared ones', () => {
    expect(names('operator')).not.toContain('Users')
    expect(names('operator')).not.toContain('Audit logs')
    expect(names('operator')).toContain('System overview')
    expect(names('operator')).toContain('Data quality')
  })

  it.each(['user', 'viewer'])('hides the Administration section from %s', (role) => {
    expect(sectionLabels(role)).not.toContain('Administration')
  })

  it('is case insensitive for the new tier too', () => {
    expect(names('SUPER_ADMIN')).toContain('Users')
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

// Two different pages that both show forecasts: the end-user Forecast and the
// admin model audit trail. Neither may be mistaken for, or hide, the other.
describe('forecast pages', () => {
  const sectionOf = (href: string) => NAV_SECTIONS.find((s) => s.items.some((i) => i.href === href))?.label

  it.each(['viewer', 'user', 'operator', 'admin', 'super_admin'])(
    'shows the Forecast (/predictions) to %s',
    (role) => {
      expect(hrefs(role)).toContain('/predictions')
    }
  )

  it.each(['operator', 'admin', 'super_admin'])(
    'shows the admin Predictions page to %s',
    (role) => {
      expect(hrefs(role)).toContain('/admin/model-performance/predictions')
    }
  )

  it.each([null, 'viewer', 'user'])('hides the admin Predictions page from %p', (role) => {
    expect(hrefs(role)).not.toContain('/admin/model-performance/predictions')
  })

  it('keeps them in separate sections', () => {
    expect(sectionOf('/predictions')).toBe('Analysis')
    expect(sectionOf('/admin/model-performance/predictions')).toBe('ML Intelligence')
  })
})