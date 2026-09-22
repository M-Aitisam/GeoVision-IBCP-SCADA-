// packages/dashboard/src/components/shell/navigation.ts
//
// One navigation definition, consumed by both the sidebar and the mobile drawer.
// Duplicating the list in two components is how a route ends up reachable on
// desktop and invisible on a phone.
import {
  AlertTriangle,
  Database,
  Droplets,
  FileText,
  Globe2,
  LayoutDashboard,
  LineChart,
  Map as MapIcon,
  Radio,
  Satellite,
  Settings,
  ShieldAlert,
  Sprout,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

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
      {
        name: 'Administration',
        href: '/admin',
        icon: Settings,
        roles: ['admin', 'operator'],
        description: 'Users, roles, pipeline and model operations',
      },
    ],
  },
]

/**
 * Filter the navigation for a role.
 *
 * A null/unknown role sees only the unrestricted entries — the safe direction
 * to fail, and consistent with the backend's require_operator check.
 */
export function visibleSections(role: string | null | undefined): NavSection[] {
  const normalised = (role ?? '').toLowerCase()
  return NAV_SECTIONS.map((section) => ({
    ...section,
    items: section.items.filter(
      (item) => !item.roles || item.roles.includes(normalised)
    ),
  })).filter((section) => section.items.length > 0)
}
