// packages/dashboard/src/lib/roles.ts
//
// Role checks for SHOWING controls. The backend enforces every one of these
// independently (require_operator / require_admin); hiding a button is a
// usability measure, never the security boundary.

/** Mirrors app.core.deps.require_operator. */
export function canOperate(role: string | null | undefined): boolean {
  return role === 'super_admin' || role === 'admin' || role === 'operator'
}

/** Mirrors app.core.deps.require_admin — both administrative tiers. */
export function isAdmin(role: string | null | undefined): boolean {
  return role === 'super_admin' || role === 'admin'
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
  return role === 'super_admin'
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
 * Where a role lands after signing in. Field officers have their own
 * dashboard; everyone else keeps the existing one.
 */
export function homeFor(role: string | null | undefined): string {
  return isFieldOfficer(role) ? '/officer' : '/dashboard'
}

/**
 * Whether `role` meets a list of allowed roles, with the hierarchy the backend
 * applies: super_admin reaches everything admin can (require_admin and
 * require_operator both include it). Page guards and the sidebar list 'admin';
 * without this the seeded super_admin account could not open the very pages
 * it exists to administer.
 */
export function roleSatisfies(role: string | null | undefined, allowed: readonly string[]): boolean {
  if (!role) return false
  if (allowed.includes(role)) return true
  return role === 'super_admin' && allowed.includes('admin')
}
