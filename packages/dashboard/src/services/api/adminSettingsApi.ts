// packages/dashboard/src/services/api/adminSettingsApi.ts
//
// Typed client for /admin/settings/* — role → page visibility.
//
// Two endpoints, deliberately separate: `rolePages` is the whole policy and is
// super_admin-only, `myPages` is the caller's own row and is open to any
// signed-in account, because every account needs its own list to render a
// sidebar and none but a super_admin may see the policy for other roles.
import apiClient from '@/utils/axios'

import type { PageKeyDef, PageMatrix } from '@/lib/pagePermissions'

export interface RolePagesResponse {
  pages: PageKeyDef[]
  roles: string[]
  /** The access in force: defaults with the stored overrides applied. */
  permissions: PageMatrix
  /** What Reset restores. Served so the client holds no second copy. */
  defaults: PageMatrix
}

export interface MyPagesResponse {
  role: string
  pages: string[]
}

export const adminSettingsApi = {
  rolePages: async (): Promise<RolePagesResponse> => {
    const { data } = await apiClient.get<RolePagesResponse>('/admin/settings/role-pages')
    return data
  },

  saveRolePages: async (permissions: PageMatrix): Promise<RolePagesResponse> => {
    const { data } = await apiClient.put<RolePagesResponse>(
      '/admin/settings/role-pages',
      { permissions }
    )
    return data
  },

  myPages: async (): Promise<MyPagesResponse> => {
    const { data } = await apiClient.get<MyPagesResponse>('/admin/settings/my-pages')
    return data
  },
}
