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
