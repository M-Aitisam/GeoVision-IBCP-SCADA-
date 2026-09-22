// packages/dashboard/src/lib/roles.ts
//
// Role checks for SHOWING controls. The backend enforces every one of these
// independently (require_operator / require_admin); hiding a button is a
// usability measure, never the security boundary.

/** Mirrors app.core.deps.require_operator. */
export function canOperate(role: string | null | undefined): boolean {
  return role === 'admin' || role === 'operator'
}

/** Mirrors app.core.deps.require_admin. */
export function isAdmin(role: string | null | undefined): boolean {
  return role === 'admin'
}
