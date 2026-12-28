// packages/dashboard/src/components/shell/breadcrumb.test.ts
//
// The URL-to-trail mapping. It is pure, so it needs no DOM, and it is the part
// that can silently go wrong: a route the navigation does not list still has to
// produce a sensible trail rather than an empty one.
import { describe, expect, it } from 'vitest'

import { ROOT_LABEL, crumbsFor } from './Breadcrumb'

const labels = (path: string | null) => crumbsFor(path).map((c) => c.label)

describe('crumbsFor', () => {
  it('shows Home alone on the home pages', () => {
    expect(labels('/dashboard')).toEqual([ROOT_LABEL])
    expect(labels('/officer/')).toEqual([ROOT_LABEL])
  })

  it('names the page using the same words as the sidebar link', () => {
    expect(labels('/geovision/alerts')).toEqual([ROOT_LABEL, 'Alerts'])
    expect(labels('/geovision/trends')).toEqual([ROOT_LABEL, 'Trends'])
    expect(labels('/geovision/reports')).toEqual([ROOT_LABEL, 'Reports'])
  })

  it('sends a field officer back to their own home', () => {
    expect(crumbsFor('/officer/drought/')).toEqual([{ label: ROOT_LABEL, href: '/officer' }, { label: 'Drought' }])
  })

  it('keeps the Admin section in the trail', () => {
    expect(labels('/admin/users')).toEqual([ROOT_LABEL, 'Admin', 'Users'])
    expect(labels('/admin/audit-logs')).toEqual([ROOT_LABEL, 'Admin', 'Activity Log'])
  })

  it('does not repeat Admin on the admin root', () => {
    expect(labels('/admin')).toEqual([ROOT_LABEL, 'Admin'])
  })

  it('tolerates the trailing slash the static export adds', () => {
    // next.config.js sets trailingSlash: true, so every real pathname arrives
    // with one. Matching would fail against the slash-less hrefs otherwise.
    expect(labels('/admin/users/')).toEqual(labels('/admin/users'))
    expect(labels('/geovision/alerts/')).toEqual(labels('/geovision/alerts'))
  })

  it('falls back to the last segment for a route the navigation omits', () => {
    expect(labels('/geovision/something-new')).toEqual([ROOT_LABEL, 'Something new'])
  })

  it('links every crumb except the current page', () => {
    const trail = crumbsFor('/admin/users')
    expect(trail[trail.length - 1].href).toBeUndefined()
    expect(trail[0].href).toBe('/dashboard')
  })

  it('survives a null pathname', () => {
    // usePathname can return null during the first client render.
    expect(labels(null)).toEqual([ROOT_LABEL])
  })
})

describe('crumbsFor with query-variant entries', () => {
  it('names a shared page after its plain entry, not a ?view= variant', () => {
    expect(labels('/geovision/')).toEqual([ROOT_LABEL, 'Map'])
    expect(labels('/geovision/risk-index/')).toEqual([ROOT_LABEL, 'Risk index'])
  })
})

describe('crumbsFor ML pages', () => {
  it('nests ML pages under Admin > ML Intelligence', () => {
    expect(labels('/admin/model-performance/training/')).toEqual([ROOT_LABEL, 'Admin', 'ML Intelligence', 'Training'])
    expect(labels('/admin/model-performance/')).toEqual([ROOT_LABEL, 'Admin', 'ML Intelligence'])
  })
})
