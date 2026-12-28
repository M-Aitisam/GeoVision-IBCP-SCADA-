// packages/dashboard/src/components/shell/navigation.ts
//
// One navigation definition, consumed by both sidebars (AppShell and the field
// officer's OfficerShell), the search and the breadcrumb.
//
// Each role has a list of its own: OFFICER_ITEMS, OPERATOR_ITEMS, ADMIN_ITEMS,
// and READER_ITEMS for the read-only roles. visibleSections() picks one, so no
// role is ever shown another's menu with entries taken out. A page left out of
// a menu stays reachable through search (searchablePages) if the role may open
// it. The model pages are retired from the UI (see RETIRED_ROUTES in
// lib/pagePermissions.ts); their code stays in the repository.
import {
  AlertTriangle,
  Bell,
  BrainCircuit,
  ClipboardCheck,
  ClipboardList,
  CloudSun,
  Compass,
  Cpu,
  DatabaseZap,
  Gauge,
  GitBranch,
  Target,
  BarChartHorizontal,
  Home,
  LayoutDashboard,
  ListOrdered,
  MapPinned,
  Map as MapIcon,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  Sprout,
  TrendingUp,
  UserRound,
  Users,
  Waves,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { FIELD_OFFICER, isAdmin, isFieldOfficer, roleSatisfies } from '@/lib/roles'
import { pageAllowed, pageKeyForHref } from '@/lib/pagePermissions'

export interface NavItem {
  name: string
  href: string
  icon: LucideIcon
  /**
   * Roles permitted to see the entry. Undefined = visible to any signed-in
   * user. This governs *visibility only* — the backend is still the authority
   * on access, and hiding a link is never treated as a security control.
   */
  roles?: string[]
  description: string
}

export interface NavSection {
  label: string
  items: NavItem[]
}

/**
 * Every admin page.
 *
 * Anything that exposes other people's accounts or actions is admin-only,
 * matching the backend (`require_admin` on /auth/users and
 * /intelligence/audit-logs, `require_operator` elsewhere).
 */
export const ADMIN_PAGES: NavItem[] = [
  {
    name: 'Home',
    href: '/admin',
    icon: LayoutDashboard,
    roles: ['admin', 'operator'],
    description: 'Users, reports, alerts, activity and data freshness',
  },
  {
    name: 'Users',
    href: '/admin/users',
    icon: Users,
    roles: ['admin'],
    description: 'Accounts, roles and field officer districts',
  },
  {
    // Ground reports from field officers, reviewed by operators and admins
    // (POST /field/{id}/review is require_operator).
    name: 'Field Reports',
    href: '/admin/field-reports',
    icon: ClipboardCheck,
    roles: ['admin', 'operator'],
    description: 'Review field officer reports and incidents',
  },
  {
    // Inspection tasks assigned to field officers (/field-ops is
    // require_admin on the backend).
    name: 'Inspections',
    href: '/admin/field-operations',
    icon: MapPinned,
    roles: ['admin'],
    description: 'Inspection tasks for field officers',
  },
  {
    name: 'Alert settings',
    href: '/admin/alerts/settings',
    icon: ShieldCheck,
    roles: ['admin', 'operator'],
    description: 'Who is notified, and when',
  },
  {
    name: 'Activity Log',
    href: '/admin/audit-logs',
    icon: ScrollText,
    roles: ['admin'],
    description: 'Who did what, and when',
  },
  {
    name: 'Data Quality',
    href: '/admin/data-quality',
    icon: DatabaseZap,
    roles: ['admin', 'operator'],
    description: 'Whether each satellite dataset is arriving and up to date',
  },
  {
    // super_admin only, and deliberately not governed by the page policy it
    // edits: a key for this page would let one save remove the only route
    // back. See pageKeyForPath.
    name: 'Settings',
    href: '/admin/settings',
    icon: SlidersHorizontal,
    roles: ['super_admin'],
    description: 'Which pages each role can see',
  },
]

/**
 * The model pages' own tab strip. They are retired from the UI (no sidebar
 * entry, and their routes redirect home), but the list is kept so the pages
 * still compile and can be brought back by removing the RETIRED_ROUTES entry.
 */
const ML_ROLES = ['admin', 'operator']
export const ML_ITEMS: NavItem[] = [
  { name: 'Model Overview', href: '/admin/model-performance', icon: BrainCircuit, roles: ML_ROLES, description: 'Model status' },
  { name: 'Training', href: '/admin/model-performance/training', icon: Cpu, roles: ML_ROLES, description: 'Training runs' },
  { name: 'Evaluation', href: '/admin/model-performance/evaluation', icon: Gauge, roles: ML_ROLES, description: 'Measured metrics' },
  { name: 'Predictions', href: '/admin/model-performance/predictions', icon: Target, roles: ML_ROLES, description: 'Stored forecasts' },
  { name: 'Feature Analysis', href: '/admin/model-performance/features', icon: BarChartHorizontal, roles: ML_ROLES, description: 'Feature usage' },
  { name: 'Model Versions', href: '/admin/model-performance/versions', icon: GitBranch, roles: ML_ROLES, description: 'Model versions' },
]

const page = (href: string) => ADMIN_PAGES.find((i) => i.href === href)!

const HOME: NavItem = { name: 'Home', href: '/dashboard', icon: Home, description: 'Districts at risk, active alerts and new field reports' }
const MAP: NavItem = { name: 'Map', href: '/geovision', icon: MapIcon, description: 'Every district coloured by its current risk' }
const FORECAST: NavItem = { name: 'Forecast', href: '/forecast', icon: TrendingUp, description: 'Which districts may get worse' }
const ALERTS: NavItem = { name: 'Alerts', href: '/admin/alerts', icon: AlertTriangle, description: 'Active and past alerts by district' }
const DISTRICTS: NavItem = { name: 'Districts', href: '/admin/districts', icon: ListOrdered, description: 'All districts ranked by risk, with what is driving it' }

/** Administrators: at most ten entries (Settings is for super_admin only). */
export const ADMIN_ITEMS: NavItem[] = [
  page('/admin'),
  MAP,
  FORECAST,
  ALERTS,
  DISTRICTS,
  page('/admin/users'),
  page('/admin/field-reports'),
  page('/admin/settings'),
  page('/admin/audit-logs'),
  page('/admin/data-quality'),
]

/** Operators: reviewing one district's reports and alerts. */
export const OPERATOR_ITEMS: NavItem[] = [
  page('/admin'),
  page('/admin/field-reports'),
  ALERTS,
  page('/admin/alerts/settings'),
  page('/admin/data-quality'),
]

/** Read-only roles, and an account whose role is not known yet. */
export const READER_ITEMS: NavItem[] = [HOME, MAP, FORECAST, ALERTS, DISTRICTS]

const officer = (name: string, path: string, icon: LucideIcon, description: string): NavItem => ({
  name, href: `/officer${path}`, icon, roles: [FIELD_OFFICER], description,
})

/** Field officers. Their API access ends at /officer, and so does this list. */
export const OFFICER_ITEMS: NavItem[] = [
  officer('Overview', '', LayoutDashboard, 'Your districts, reports and alerts at a glance'),
  officer('Drought', '/drought', CloudSun, 'Drought level, forecast and what is driving it'),
  officer('Flood', '/flood', Waves, 'Flood risk and radar checks'),
  officer('Agriculture', '/agriculture', Sprout, 'Crop stress and vegetation'),
  officer('Map', '/map', MapIcon, 'Your districts coloured by risk'),
  officer('Explore', '/explore', Compass, 'Find affected land and propose an inspection'),
  officer('Inspections', '/inspections', ClipboardCheck, 'Inspection tasks and proposals'),
  officer('Reports', '/reports', ClipboardList, 'File field reports and follow their review'),
  officer('Alerts', '/alerts', Bell, 'Alerts in your districts'),
  officer('Profile', '/profile', UserRound, 'Your account and districts'),
]

/** The path part of a nav href, without query, hash or trailing slash. */
export function navPath(href: string): string {
  const path = href.split(/[?#]/)[0]
  return path !== '/' && path.endsWith('/') ? path.slice(0, -1) : path
}

/**
 * Active-state for a sidebar link. Only the plain entry for a path lights up:
 * the router exposes no query or hash here, so four entries that all open
 * /geovision would otherwise all be highlighted at once.
 */
export function isNavItemActive(href: string, pathname: string | null): boolean {
  if (!pathname || /[?#]/.test(href)) return false
  return navPath(href) === navPath(pathname)
}

type AllowedKeys = readonly string[] | null | undefined

/**
 * Two independent gates, both of which must pass. The role ladder is the
 * built-in rule; the page policy is what a super_admin configured on
 * /admin/settings. Neither can widen the other: a page a role cannot reach does
 * not become reachable by being permitted in the matrix, because the API still
 * applies require_admin and friends.
 */
const permitted = (role: string | null | undefined, allowedKeys: AllowedKeys) => (item: NavItem) =>
  roleSatisfies(role, item.roles) && pageAllowed(role, pageKeyForHref(item.href), allowedKeys)

function itemsFor(role: string | null | undefined): NavItem[] {
  if (isFieldOfficer(role)) return OFFICER_ITEMS
  if (isAdmin(role)) return ADMIN_ITEMS
  return (role ?? '').toLowerCase() === 'operator' ? OPERATOR_ITEMS : READER_ITEMS
}

/** Managing accounts and the system itself, as opposed to watching the districts. */
const ADMINISTRATION = new Set([
  '/admin/users',
  '/admin/field-reports',
  '/admin/settings',
  '/admin/audit-logs',
  '/admin/data-quality',
  '/admin/alerts/settings',
])

/**
 * The sidebar for a role, in two sections: Menu and Administration. A null or
 * unknown role gets the read-only list, the safe direction to fail.
 *
 * `allowedKeys` are the page keys this account may see, from
 * /admin/settings/my-pages, or null while they are not yet known. Not-yet-known
 * permits everything the role gate allows, so the sidebar keeps its default
 * shape rather than flashing empty on each load; see pageAllowed.
 */
export function visibleSections(role: string | null | undefined, allowedKeys?: AllowedKeys): NavSection[] {
  const visible = permitted(role, allowedKeys)
  const items = itemsFor(role)
    // With the admin dashboard withheld, Home is the shared one.
    .map((item) => (item.href === '/admin' && !visible(item) ? HOME : item))
    .filter(visible)
  // Reviewing reports is an operator's daily work, not administration.
  const administers = (i: NavItem) => ADMINISTRATION.has(i.href) && (isAdmin(role) || i.href !== '/admin/field-reports')
  return [
    { label: 'Menu', items: items.filter((i) => !administers(i)) },
    { label: 'Administration', items: items.filter(administers) },
  ].filter((s) => s.items.length > 0)
}

/** Every page this role may open, for the search: the sidebar first, then the rest. */
export function searchablePages(role: string | null | undefined, allowedKeys?: AllowedKeys): NavItem[] {
  const menu = visibleSections(role, allowedKeys).flatMap((s) => s.items)
  if (isFieldOfficer(role)) return menu
  const listed = new Set(menu.map((i) => i.href))
  const rest = [...READER_ITEMS.slice(1), ...ADMIN_PAGES].filter((i) => !listed.has(i.href) && permitted(role, allowedKeys)(i))
  return [...menu, ...rest]
}
