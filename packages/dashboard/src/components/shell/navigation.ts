// packages/dashboard/src/components/shell/navigation.ts
//
// One navigation definition, consumed by both the sidebar and the mobile drawer.
// Duplicating the list in two components is how a route ends up reachable on
// desktop and invisible on a phone.
//
// The menu is written for the people who run the programme, not the people who
// built it: seven plain destinations, with no model, satellite or pipeline
// pages. Those technical pages are retired from the UI (see RETIRED_ROUTES in
// lib/pagePermissions.ts); their code stays in the repository.
import {
  AlertTriangle,
  BrainCircuit,
  ClipboardCheck,
  Cpu,
  Gauge,
  GitBranch,
  Target,
  BarChartHorizontal,
  LayoutDashboard,
  ListOrdered,
  MapPinned,
  Map as MapIcon,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Users,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { roleSatisfies } from '@/lib/roles'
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
 * The tab strip shown on every /admin page. Exported because both the sidebar
 * and the admin pages' own tab strip need it, and a second copy is how a route
 * ends up in one and not the other.
 *
 * Anything that exposes other people's accounts or actions is admin-only,
 * matching the backend (`require_admin` on /auth/users and
 * /intelligence/audit-logs, `require_operator` elsewhere).
 */
export const ADMIN_ITEMS: NavItem[] = [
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
    name: 'Field reports',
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
    href: '/admin/alerts',
    icon: ShieldCheck,
    roles: ['admin', 'operator'],
    description: 'Who is notified, and when',
  },
  {
    name: 'Activity log',
    href: '/admin/audit-logs',
    icon: ScrollText,
    roles: ['admin'],
    description: 'Who did what, and when',
  },
  {
    // super_admin only, and deliberately not governed by the page policy it
    // edits: a key for this page would let one save remove the only route
    // back. See pageKeyForPath.
    name: 'Page access',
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

/** The admin entries that appear in the sidebar itself. */
const USERS = ADMIN_ITEMS.find((i) => i.href === '/admin/users')!
const FIELD_REPORTS = ADMIN_ITEMS.find((i) => i.href === '/admin/field-reports')!

export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Menu',
    items: [
      {
        name: 'Home',
        href: '/dashboard',
        icon: LayoutDashboard,
        description: 'Districts at risk, active alerts and new field reports',
      },
      {
        name: 'Map',
        href: '/geovision',
        icon: MapIcon,
        description: 'Every district coloured by its current risk',
      },
      {
        name: 'Forecast',
        href: '/forecast',
        icon: TrendingUp,
        description: 'Which districts may get worse',
      },
      {
        name: 'Alerts',
        href: '/geovision/alerts',
        icon: AlertTriangle,
        description: 'Active and past alerts by district',
      },
      { ...FIELD_REPORTS, name: 'Field Reports' },
      {
        name: 'Districts',
        href: '/geovision/risk-index',
        icon: ListOrdered,
        description: 'All districts ranked by risk, with what is driving it',
      },
      USERS,
    ],
  },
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

/**
 * Filter the navigation for a role.
 *
 * A null/unknown role sees only the unrestricted entries — the safe direction
 * to fail, and consistent with the backend's require_operator check.
 *
 * Membership is decided by roleSatisfies, not by `Array.includes`. The literal
 * check this replaced meant a super_admin matched none of the `['admin']` and
 * `['admin', 'operator']` entries above, so the entire Administration section
 * vanished from the sidebar for the one account that outranks everyone.
 */
export function visibleSections(
  role: string | null | undefined,
  /**
   * The page keys this account may see, from /admin/settings/my-pages, or
   * null/undefined while they are not yet known. Not-yet-known permits
   * everything the role gate allows, so the sidebar keeps its default shape
   * rather than flashing empty on each load; see pageAllowed.
   */
  allowedKeys?: readonly string[] | null
): NavSection[] {
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) =>
        // Two independent gates, both of which must pass. The role ladder is
        // the built-in rule; the page policy is what a super_admin configured
        // on /admin/settings. Neither can widen the other: a page a role
        // cannot reach does not become reachable by being permitted in the
        // matrix, because the API still applies require_admin and friends.
        roleSatisfies(role, item.roles) &&
        pageAllowed(role, pageKeyForHref(item.href), allowedKeys)
    ),
  })).filter((section) => section.items.length > 0)
}
