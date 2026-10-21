// packages/dashboard/src/components/shell/navigation.ts
//
// One navigation definition, consumed by both the sidebar and the mobile drawer.
// Duplicating the list in two components is how a route ends up reachable on
// desktop and invisible on a phone.
import {
  AlertTriangle,
  BrainCircuit,
  Database,
  Droplets,
  FileText,
  Globe2,
  LayoutDashboard,
  LineChart,
  Map as MapIcon,
  Radio,
  Satellite,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sprout,
  Users,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { roleSatisfies } from '@/lib/roles'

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
    name: 'Model performance',
    href: '/admin/model-performance',
    icon: BrainCircuit,
    roles: ['admin', 'operator'],
    description: 'Trained drought model metrics and features',
  },
  {
    name: 'Audit logs',
    href: '/admin/audit-logs',
    icon: ScrollText,
    roles: ['admin'],
    description: 'Recorded operator and system actions',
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
        description: 'Cross-domain summary of current conditions',
      },
      {
        name: 'GIS Command',
        href: '/geovision',
        icon: Globe2,
        description: 'District-level map of hazard and vegetation conditions',
      },
      {
        name: 'District Map',
        href: '/geovision#map',
        icon: MapIcon,
        description: 'Drought, SPI, NDVI, LST, flood and risk layers by district',
      },
      {
        name: 'Alerts',
        href: '/geovision/alerts',
        icon: AlertTriangle,
        description: 'Alert feed, acknowledgement and lifecycle',
      },
      {
        name: 'Risk Index',
        href: '/geovision/risk-index',
        icon: ShieldAlert,
        description: 'Multi-hazard risk by district with recommended actions',
      },
    ],
  },
  {
    label: 'Analysis',
    items: [
      {
        name: 'Trends',
        href: '/geovision/trends',
        icon: LineChart,
        description: 'Drought score, NDVI, SPI and LST over time',
      },
      {
        name: 'Reports',
        href: '/geovision/reports',
        icon: FileText,
        description: 'Configurable PDF reports',
      },
    ],
  },
  {
    label: 'Domains',
    items: [
      {
        name: 'Flood SCADA',
        href: '/flood',
        icon: Droplets,
        description: 'Water level and flood telemetry',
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
    label: 'Sources',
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
    items: ADMIN_ITEMS,
  },
]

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
export function visibleSections(role: string | null | undefined): NavSection[] {
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter((item) => roleSatisfies(role, item.roles)),
  })).filter((section) => section.items.length > 0)
}
