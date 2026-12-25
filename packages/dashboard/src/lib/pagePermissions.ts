// packages/dashboard/src/lib/pagePermissions.ts
//
// The client half of role → page visibility. Mirrors PAGE_KEYS in
// packages/backend/app/api/v1/endpoints/admin_settings.py, which is the
// authority: this module decides what to *render*, and the API re-checks every
// request regardless, exactly as lib/roles.ts does for the role ladder.
//
// Two things live here. `pageKeyForHref` maps a sidebar entry to the key that
// governs it, and `pageAllowed` answers whether a role may see a key. Both are
// pure so the rules can be tested without mounting a sidebar.

import { FIELD_OFFICER, roleSatisfies } from '@/lib/roles'

/** Sidebar entries that open a view inside another route carry no guard. */
export type PageKind = 'route' | 'sidebar'

export interface PageKeyDef {
  key: string
  label: string
  group: string
  kind: PageKind
  /** The lowest tier that reaches the page with nothing configured. */
  default_min_role: string
}

/** {role: {page_key: allowed}} for every configurable role. */
export type PageMatrix = Record<string, Record<string, boolean>>

/**
 * Which key governs a given nav href.
 *
 * Several sidebar entries open the same route with a different query — Drought
 * and Flood are both /geovision/risk-index, Events and District Map are
 * both /geovision — and those ride on their route's key rather than getting
 * one each: they are views of a page, and a policy that permitted the page but
 * hid one of its views would not survive the first person who used a URL.
 *
 * The four anchor entries are the exception. They are the same /geovision
 * page, but the confirmed decision is that they stay independently hideable
 * from the sidebar, because they are how the four monitoring views are reached
 * at all. Hiding one removes the shortcut; /geovision itself stays governed by
 * its own key.
 */
export function pageKeyForHref(href: string): string | null {
  // Anchors first: they are the one case where the hash, not the path,
  // decides.
  const hash = href.includes('#') ? href.slice(href.indexOf('#') + 1) : null
  if (hash === 'satellite') return 'nav.satellite'
  if (hash === 'pipeline') return 'nav.pipeline'
  if (hash === 'status') return 'nav.status'

  const [path, query = ''] = href.split('#')[0].split('?')
  const clean = path !== '/' && path.endsWith('/') ? path.slice(0, -1) : path

  // The District Map shortcut, likewise sidebar-only.
  if (clean === '/geovision' && query.includes('view=map')) return 'nav.district_map'

  // Everything else is governed by the key for its route, so the sidebar and
  // the route guard cannot disagree about an entry.
  return pageKeyForPath(clean)
}

/**
 * Real route → key. Every /admin/model-performance page maps to the single ML
 * key: one feature, one backend gate (`require_operator` on /ml/admin/*), one
 * toggle. Per-page keys would offer 64 combinations of six pages that are only
 * coherent together.
 */
const ROUTE_KEYS: Record<string, string> = {
  '/dashboard': 'dashboard',
  '/geovision': 'geovision',
  '/geovision/alerts': 'geovision.alerts',
  '/geovision/risk-index': 'geovision.risk_index',
  '/geovision/trends': 'geovision.trends',
  '/geovision/reports': 'geovision.reports',
  '/flood': 'flood',
  '/soil': 'soil',
  // The key stays 'predictions': role_page_permissions rows are stored under it.
  '/forecast': 'predictions',
  '/admin': 'admin.overview',
  '/admin/users': 'admin.users',
  '/admin/alerts': 'geovision.alerts',
  '/admin/alerts/settings': 'admin.alerts',
  '/admin/districts': 'geovision.risk_index',
  '/admin/data-quality': 'admin.data_quality',
  '/admin/audit-logs': 'admin.audit_logs',
  '/admin/field-reports': 'admin.field_reports',
  '/admin/field-operations': 'admin.field_operations',
  // The field officer dashboard. /officer and /officer/profile have no key: a
  // withheld page redirects to /officer, so it must always be there.
  '/officer/district': 'officer.district',
  '/officer/map': 'officer.map',
  '/officer/explore': 'officer.explore',
  '/officer/inspections': 'officer.inspections',
  '/officer/drought': 'officer.drought',
  '/officer/flood': 'officer.flood',
  '/officer/agriculture': 'officer.agriculture',
  '/officer/reports': 'officer.reports',
  // Documents belong to reports, so they are shown and hidden together.
  '/officer/documents': 'officer.reports',
  '/officer/incidents': 'officer.incidents',
  '/officer/alerts': 'officer.alerts',
}

/** Officer pages exist for field officers only, and nothing else does (admin_settings.applies). */
export function pageExistsFor(role: string, page: Pick<PageKeyDef, 'default_min_role'>): boolean {
  return (role === FIELD_OFFICER) === (page.default_min_role === FIELD_OFFICER)
}

/**
 * The key governing a pathname, for the route guard.
 *
 * /admin/settings deliberately returns null: it is super_admin-only and
 * super_admin is not configurable, so the page that edits this policy can
 * never be hidden by it. Any other unknown path also returns null, which means
 * "not governed" rather than "denied" — a page nobody has classified must not
 * become unreachable because of an omission here.
 */
export function pageKeyForPath(pathname: string | null | undefined): string | null {
  if (!pathname) return null
  const clean = pathname !== '/' && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  if (clean.startsWith('/admin/model-performance')) return 'admin.model_performance'
  // The Incident Review page sits under the report queue and shares its key.
  if (clean.startsWith('/admin/field-reports/')) return 'admin.field_reports'
  return ROUTE_KEYS[clean] ?? null
}

/**
 * Pages retired from the UI: the model pages, and the placeholder Flood SCADA
 * and Soil modules, which hold no real data. They
 * are not in the menu, and opening one by URL sends every role, super_admin
 * included, to `to`. The page code is kept: deleting an entry here restores
 * the route.
 */
export const RETIRED_ROUTES: { path: string; prefix?: boolean; to: string }[] = [
  { path: '/admin/model-performance', prefix: true, to: '/dashboard' },
  { path: '/flood', to: '/dashboard' },
  { path: '/soil', to: '/dashboard' },
]

/** The page-policy keys of the retired pages, left out of the Page access matrix. */
export const RETIRED_PAGE_KEYS: ReadonlySet<string> = new Set([
  'admin.model_performance',
  'flood',
  'soil',
  'nav.satellite',
  'nav.pipeline',
  'nav.status',
  'nav.district_map',
])

/** Where a retired page sends the visitor, or null for a page still in use. */
export function retiredRedirect(pathname: string | null | undefined): string | null {
  if (!pathname) return null
  const clean = pathname !== '/' && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname
  const hit = RETIRED_ROUTES.find((r) =>
    r.prefix ? clean === r.path || clean.startsWith(`${r.path}/`) : clean === r.path
  )
  return hit?.to ?? null
}

/**
 * Whether `role` may see `key`.
 *
 * `matrix` is what the server reported for this account. Until it arrives it is
 * null and every key is permitted, so the sidebar renders its default shape
 * rather than flashing empty on each load; the API refuses anything the policy
 * forbids in the meantime, and the guard re-checks once the matrix lands.
 *
 * super_admin is never restricted. It is not a configurable column on the
 * server either — the tier that fixes a mistaken policy cannot be subject to
 * it.
 */
export function pageAllowed(
  role: string | null | undefined,
  key: string | null,
  allowedKeys: readonly string[] | null | undefined
): boolean {
  if (key === null) return true
  if (roleSatisfies(role, ['super_admin'])) return true
  if (!allowedKeys) return true
  return allowedKeys.includes(key)
}
