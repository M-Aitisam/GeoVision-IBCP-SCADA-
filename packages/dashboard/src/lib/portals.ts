// packages/dashboard/src/lib/portals.ts
//
// The three sign-in portals offered on the landing page and the login page:
// Admin, Operator and Field Officer. There is no portal for viewer accounts.
//
// A portal only decides which accounts the sign-in screen accepts and how it
// is worded. It is not a security boundary: the backend still checks every
// request against the account's real role.
import type { LucideIcon } from 'lucide-react'
import { LayoutDashboard, ShieldCheck, Sprout } from 'lucide-react'

export type PortalKey = 'admin' | 'operator' | 'field_officer'

export interface Portal {
  key: PortalKey
  title: string
  description: string
  /** Roles this portal signs in. */
  roles: readonly string[]
  icon: LucideIcon
}

export const PORTALS: readonly Portal[] = [
  {
    key: 'admin',
    title: 'Admin',
    description: 'Manage users, review escalated reports and oversee every district.',
    roles: ['admin', 'super_admin'],
    icon: ShieldCheck,
  },
  {
    key: 'operator',
    title: 'Operator',
    description: 'Watch your districts, act on alerts and review field reports.',
    roles: ['operator'],
    icon: LayoutDashboard,
  },
  {
    key: 'field_officer',
    title: 'Field Officer',
    description: 'See your assigned districts and report what you find on the ground.',
    roles: ['field_officer'],
    icon: Sprout,
  },
]

/** Remembers the chosen portal across the Google sign-in round trip. */
export const PORTAL_STORAGE_KEY = 'gv-portal'

export function portalByKey(key: string | null | undefined): Portal | null {
  return PORTALS.find((p) => p.key === key) ?? null
}

export function portalHref(key: PortalKey): string {
  return `/login?portal=${key}`
}

/** True when the role may sign in through this portal. No portal = no check. */
export function roleFitsPortal(role: string | null | undefined, key: string | null | undefined): boolean {
  const portal = portalByKey(key)
  if (!portal) return true
  return Boolean(role && portal.roles.includes(role))
}

export class PortalMismatchError extends Error {
  constructor(portal: Portal) {
    super(
      `This account cannot sign in to the ${portal.title} portal. Go back and choose the portal that matches your account.`
    )
    this.name = 'PortalMismatchError'
  }
}
