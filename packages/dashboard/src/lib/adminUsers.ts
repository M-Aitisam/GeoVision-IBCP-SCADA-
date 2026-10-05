// packages/dashboard/src/lib/adminUsers.ts
//
// Account list filtering for /admin/users. In `lib` rather than beside the page
// for two reasons: a Next App Router `page.tsx` may only export `default` and a
// handful of framework names, so a named export there fails the production
// build; and the logic is worth testing without mounting the page.
//
// Filtering happens in the browser because GET /auth/users returns every account
// in one response — a handful of rows, not a paged resource — so a complete set
// is being filtered and no match can be hidden. If that endpoint ever pages,
// this has to move to the server.
import type { AdminUser } from '@/services/api/operationsApi'

export interface UserFilterState {
  search: string
  /** Exact role, or '' for any. */
  role: string
  /** 'active' | 'inactive' | '' for any. */
  status: string
}

export const DEFAULT_USER_FILTERS: UserFilterState = { search: '', role: '', status: '' }

/** Accounts matching every supplied filter. Filters combine conjunctively. */
export function filterUsers(users: AdminUser[], { search, role, status }: UserFilterState): AdminUser[] {
  const needle = search.trim().toLowerCase()
  return users.filter((u) => {
    if (role && u.role !== role) return false
    if (status === 'active' && !u.is_active) return false
    if (status === 'inactive' && u.is_active) return false
    if (!needle) return true
    // Username, name, email and team: the four things an administrator
    // actually has to hand when looking someone up. Null-safe, because
    // full_name and team are both nullable.
    return [u.username, u.full_name, u.email, u.team].some((field) =>
      (field ?? '').toLowerCase().includes(needle)
    )
  })
}

/** Accounts per role, for the summary metrics. */
export function countByRole(users: AdminUser[]): Record<string, number> {
  return users.reduce<Record<string, number>>((acc, u) => {
    acc[u.role] = (acc[u.role] ?? 0) + 1
    return acc
  }, {})
}
