// packages/dashboard/src/hooks/usePagePermissions.ts
'use client'

// The caller's own page visibility, shared by the sidebar and the route guard.
//
// One query, cached: the sidebar renders on every page and the guard runs on
// every navigation, so a per-consumer fetch would be a request per mount.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { useAuth } from '@/context/AuthContext'
import { adminSettingsApi } from '@/services/api/adminSettingsApi'
import type { PageMatrix } from '@/lib/pagePermissions'

const ROOT = ['admin', 'settings'] as const

/**
 * The page keys this account may see, or null until they are known.
 *
 * null is "not yet known", not "none": consumers treat it as permit-all so the
 * sidebar keeps its default shape instead of flashing empty on every load. The
 * API refuses anything the policy forbids regardless, so the window is a
 * cosmetic one.
 *
 * Not requested while signed out, and not while a password change is
 * outstanding: get_current_user answers 403 on every route but the three it
 * allows, so the call could only fail.
 */
export function useMyPages(): { keys: string[] | null; loading: boolean } {
  const { user, loading: authLoading } = useAuth()
  const enabled = !authLoading && user !== null && !user.must_change_password

  const query = useQuery({
    queryKey: [...ROOT, 'my-pages', user?.role ?? 'anonymous'],
    queryFn: () => adminSettingsApi.myPages(),
    enabled,
    // The policy changes when an administrator saves it, which is rare, and a
    // stale sidebar for a few minutes is not a security consequence.
    staleTime: 300_000,
  })

  return {
    // On error, permit-all rather than hide everything: a failed policy fetch
    // must not look like a console with no pages in it.
    keys: query.data?.pages ?? null,
    loading: enabled && query.isPending,
  }
}

/** The whole policy matrix. super_admin only; the API enforces that. */
export function useRolePages(enabled = true) {
  return useQuery({
    queryKey: [...ROOT, 'role-pages'],
    queryFn: () => adminSettingsApi.rolePages(),
    enabled,
  })
}

export function useSaveRolePages() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (permissions: PageMatrix) => adminSettingsApi.saveRolePages(permissions),
    onSuccess: () => {
      // Both views of the same policy: the editor's matrix and, for a
      // super_admin who just changed their own sidebar's rules, their own row.
      void queryClient.invalidateQueries({ queryKey: [...ROOT] })
    },
  })
}
