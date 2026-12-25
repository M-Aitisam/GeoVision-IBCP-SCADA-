// packages/dashboard/src/lib/roles.ts
//
// Role checks for SHOWING controls. The backend enforces every one of these
// independently (require_operator / require_admin / require_super_admin);
// hiding a button is a usability measure, never the security boundary.

/**
 * The role ladder, least privileged first. Each tier satisfies every check
 * the tiers below it satisfy.
 *
 * This exists because the three places that gate on a role all did literal
 * array membership — `roles.includes(user.role)`. Adding the super_admin tier
 * therefore took the whole Administration section out of the sidebar and
 * locked super_admin out of every /admin route, because 'super_admin' is not
 * the string 'admin'. Enumerating the new tier in each `roles: [...]` list
 * would have fixed the symptom and left the next tier to break it again, so
 * the hierarchy lives here instead and the call sites ask this module.
 *
 * Mirrors app/core/deps.py, where require_admin admits super_admin and
 * require_operator admits both administrative tiers.
 */
export const ROLE_LADDER = ['viewer', 'user', 'operator', 'admin', 'super_admin'] as const

export type Role = (typeof ROLE_LADDER)[number]

function rank(role: string | null | undefined): number {
  return ROLE_LADDER.indexOf((role ?? '').toLowerCase() as Role)
}

/**
 * True when `role` satisfies at least one entry of `allowed`.
 *
 * A tier satisfies any requirement at or below its own level, so a page marked
 * `['admin']` is reachable by a super_admin without naming it. An unrecognised
 * requirement is matched literally rather than by rank: a typo in a `roles`
 * list must not silently admit everyone above it. An unrecognised *role*
 * satisfies nothing, which is the safe direction to fail.
 */
export function roleSatisfies(
  role: string | null | undefined,
  allowed: readonly string[] | null | undefined
): boolean {
  if (!allowed || allowed.length === 0) return true
  const held = rank(role)
  const normalised = (role ?? '').toLowerCase()
  return allowed.some((required) => {
    const needed = rank(required)
    if (needed < 0) return normalised === required.toLowerCase()
    return held >= needed
  })
}

/** Mirrors app.core.deps.require_operator. */
export function canOperate(role: string | null | undefined): boolean {
  return roleSatisfies(role, ['operator'])
}

/** Mirrors app.core.deps.require_admin — both administrative tiers. */
export function isAdmin(role: string | null | undefined): boolean {
  return roleSatisfies(role, ['admin'])
}

/**
 * Mirrors app.core.deps.require_super_admin.
 *
 * Only a super_admin may create, demote or disable another administrator. A
 * plain admin manages operators, users and viewers. The server enforces all
 * three rules in assign_role / create_user / set_user_status; this is for
 * hiding controls that would only come back as a 403.
 */
export function isSuperAdmin(role: string | null | undefined): boolean {
  return roleSatisfies(role, ['super_admin'])
}

/** True when `actor` may change `target`'s role. */
export function canManageRoleOf(
  actorRole: string | null | undefined,
  targetRole: string | null | undefined
): boolean {
  if (isSuperAdmin(actorRole)) return true
  return isAdmin(actorRole) && !isAdmin(targetRole)
}

/** The field officer role: confined server-side to the /officer API. */
export const FIELD_OFFICER = 'field_officer'

export function isFieldOfficer(role: string | null | undefined): boolean {
  return role === FIELD_OFFICER
}

/**
 * Where a role lands after signing in: field officers, and the operators and
 * administrators, on their own dashboard; everyone else on Home.
 */
export function homeFor(role: string | null | undefined): string {
  if (isFieldOfficer(role)) return '/officer'
  return canOperate(role) ? '/admin' : '/dashboard'
}

/** "super_admin" -> "Super admin". */
export function roleLabel(role: string): string {
  const text = role.replace(/_/g, ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
