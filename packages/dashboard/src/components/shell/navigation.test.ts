// packages/dashboard/src/components/shell/navigation.test.ts
import { describe, expect, it } from 'vitest'
import { ADMIN_ITEMS, NAV_SECTIONS, visibleSections } from './navigation'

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

// The regression this guards against: the role ladder was added to the API and
// to lib/roles.ts, but the filter here still did `roles.includes(role)`. Since
// 'super_admin' is not the string 'admin', the entire Administration section
// disappeared from the sidebar for the one account that outranks everyone.
describe('the role ladder in the sidebar', () => {
  const sectionLabels = (role: string) => visibleSections(role).map((s) => s.label)

  it('shows a super_admin every administration entry', () => {
    const visible = names('super_admin')
    for (const item of ADMIN_ITEMS) {
      expect(visible).toContain(item.name)
    }
    expect(sectionLabels('super_admin')).toContain('Administration')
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
