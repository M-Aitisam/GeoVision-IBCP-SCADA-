// packages/dashboard/src/components/shell/navigation.ts
//
// One navigation definition, consumed by both the sidebar and the mobile drawer.
// Duplicating the list in two components is how a route ends up reachable on
// desktop and invisible on a phone.
import {
  AlertTriangle,
  BarChartHorizontal,
  BrainCircuit,
  ClipboardCheck,
  Cpu,
  Gauge,
  GitBranch,
  Target,
  Database,
  Droplets,
  FileText,
  Globe2,
  LayoutDashboard,
  LineChart,
  MapPinned,
  Map as MapIcon,
  Radio,
  Satellite,
  ScrollText,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  ShieldCheck,
  Siren,
  Sprout,
  Sun,
  TrendingUp,
  Users,
  Waves,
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
 * The /admin sub-routes. Exported because both the sidebar and the admin page's
 * own tab strip need them, and a second copy is how a route ends up in one and
 * not the other.
 *
 * Operators see the operational pages; anything that exposes other people's
 * accounts or actions is admin-only, matching the backend (`require_admin` on
 * /auth/users and /intelligence/audit-logs, `require_operator` elsewhere).
 */
export const ADMIN_ITEMS: NavItem[] = [
  {
    // Not "Overview": the Situation section already has one, and two identical
    // entries in one sidebar is a coin toss for the reader.
    name: 'System overview',
    href: '/admin',
    icon: Settings,
    roles: ['admin', 'operator'],
    description: 'System health, pipeline and model operations',
  },
  {
    name: 'Users',
    href: '/admin/users',
    icon: Users,
    roles: ['admin'],
    description: 'Accounts, roles and teams',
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
    // AI inspection candidates, admin-assigned inspections and officer
    // discoveries (/field-ops is require_admin on the backend).
    name: 'Field operations',
    href: '/admin/field-operations',
    icon: MapPinned,
    roles: ['admin'],
    description: 'Inspection tasks from AI detections, administrators and field officers',
  },
  {
    name: 'Alert config',
    href: '/admin/alerts',
    icon: ShieldCheck,
    roles: ['admin', 'operator'],
    description: 'Notification channels and alert thresholds',
  },
  {
    name: 'Data quality',
    href: '/admin/data-quality',
    icon: Database,
    roles: ['admin', 'operator'],
    description: 'Per-dataset coverage, freshness and ingestion failures',
  },
  {
    // One tab in the admin strip; the six ML pages have their own strip and
    // their own sidebar group (ML_ITEMS below).
    name: 'ML Intelligence',
    href: '/admin/model-performance',
    icon: BrainCircuit,
    roles: ['admin', 'operator'],
    description: 'Drought forecast model: training, evaluation, predictions and versions',
  },
  {
    name: 'Audit logs',
    href: '/admin/audit-logs',
    icon: ScrollText,
    roles: ['admin'],
    description: 'Recorded operator and system actions',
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

/** The admin entries that belong in the sidebar's Data section instead. */
const DATA_QUALITY = ADMIN_ITEMS.find((i) => i.href === '/admin/data-quality')!

/**
 * The sidebar follows the operational workflow — what is happening, why, what
 * to do about it, what the data behind it is, and who runs the platform — and
 * every entry points at an existing page. Entries that share a page carry a
 * query (?view=, ?hazard=, ?layer=) that opens it on the right view; nothing
 * here is a second copy of a route.
 */
/**
 * ML Intelligence pages. Admin and operator, matching the backend
 * (`require_operator` on /ml/admin/*); the training action itself is further
 * limited to administrators on the page.
 */
const ML_ROLES = ['admin', 'operator']
export const ML_ITEMS: NavItem[] = [
  {
    name: 'Model Overview',
    href: '/admin/model-performance',
    icon: BrainCircuit,
    roles: ML_ROLES,
    description: 'Model status, data flow, target vs actual',
  },
  {
    name: 'Training',
    href: '/admin/model-performance/training',
    icon: Cpu,
    roles: ML_ROLES,
    description: 'Training configuration, dataset, status and run history',
  },
  {
    name: 'Evaluation',
    href: '/admin/model-performance/evaluation',
    icon: Gauge,
    roles: ML_ROLES,
    description: 'Measured metrics, confusion matrix, learning curve, validation',
  },
  {
    // Not the same page as Analysis → Forecast (/forecast). That one is the
    // forecast itself, for every signed-in user; this one is the model's audit
    // trail: stored forecasts per model version, scored against what happened.
    name: 'Predictions',
    href: '/admin/model-performance/predictions',
    icon: Target,
    roles: ML_ROLES,
    description: 'Stored forecasts per model version, with actual outcomes where observed',
  },
  {
    name: 'Feature Analysis',
    href: '/admin/model-performance/features',
    icon: BarChartHorizontal,
    roles: ML_ROLES,
    description: 'Feature usage by the trained model and input availability',
  },
  {
    name: 'Model Versions',
    href: '/admin/model-performance/versions',
    icon: GitBranch,
    roles: ML_ROLES,
    description: 'Deployed and previous model versions',
  },
]

export const NAV_SECTIONS: NavSection[] = [
  {
    label: 'Situation',
    items: [
      {
        name: 'Overview',
        href: '/dashboard',
        icon: LayoutDashboard,
        description: 'National situation: critical areas, active events, alerts and data freshness',
      },
      {
        name: 'GIS Command',
        href: '/geovision',
        icon: Globe2,
        description: 'Command centre: district hazard map, conditions and monitoring',
      },
      {
        name: 'Alerts',
        href: '/geovision/alerts',
        icon: AlertTriangle,
        description: 'Alert feed, acknowledgement and lifecycle',
      },
    ],
  },
  {
    label: 'Analysis',
    items: [
      {
        name: 'Drought',
        href: '/geovision/risk-index?hazard=drought',
        icon: Sun,
        description: 'Drought hazard scores by district (Module 9.2 inputs)',
      },
      {
        name: 'Flood',
        href: '/geovision/risk-index?hazard=flood',
        icon: Waves,
        description: 'Flood hazard scores and Sentinel-1 flood extent (Module 9.3)',
      },
      {
        name: 'Risk Index',
        href: '/geovision/risk-index',
        icon: ShieldAlert,
        description: 'Multi-hazard risk by district with drivers and recommended actions (Module 9.6)',
      },
      {
        name: 'Trends',
        href: '/geovision/trends',
        icon: LineChart,
        description: 'Drought score, NDVI, SPI and LST over time',
      },
      {
        // The end-user forecast, open to every signed-in role. The admin page
        // ML Intelligence → Predictions is a different route; see ML_ITEMS.
        name: 'Forecast',
        href: '/forecast',
        icon: TrendingUp,
        description: '7-day drought forecast by district (CatBoost model)',
      },
    ],
  },
  {
    label: 'Operations',
    items: [
      {
        name: 'Events',
        href: '/geovision?view=situation',
        icon: Siren,
        description: 'Hazard events, hotspots, regional ranking and what changed',
      },
      {
        name: 'District Map',
        href: '/geovision?view=map',
        icon: MapIcon,
        description: 'Drought, SPI, NDVI, LST, flood, damage and risk layers by district',
      },
      {
        name: 'Reports',
        href: '/geovision/reports',
        icon: FileText,
        description: 'Configurable PDF reports',
      },
      {
        name: 'Flood SCADA',
        href: '/flood',
        icon: Droplets,
        description: 'Barrage gate and water level telemetry',
      },
      {
        name: 'Soil & Crop',
        href: '/soil',
        icon: Sprout,
        description: 'Soil moisture and crop health monitoring',
      },
    ],
  },
  {
    label: 'Data',
    items: [
      {
        name: 'Satellite',
        href: '/geovision#satellite',
        icon: Satellite,
        description: 'Scene coverage and acquisition freshness',
      },
      {
        name: 'Data Pipeline',
        href: '/geovision#pipeline',
        icon: Database,
        // Operators run and monitor ingestion; viewers do not need it.
        roles: ['admin', 'operator'],
        description: 'Ingestion runs, quality scores and lineage',
      },
      DATA_QUALITY,
      {
        name: 'System Status',
        href: '/geovision#status',
        icon: Radio,
        roles: ['admin', 'operator'],
        description: 'Service health and last successful run',
      },
    ],
  },
  {
    label: 'Administration',
    // The ML entry is replaced by its own group below; listing both would put
    // /admin/model-performance in the sidebar twice.
    items: ADMIN_ITEMS.filter((i) => i !== DATA_QUALITY && i.href !== '/admin/model-performance'),
  },
  {
    label: 'ML Intelligence',
    items: ML_ITEMS,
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
