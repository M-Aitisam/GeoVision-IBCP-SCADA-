// packages/dashboard/src/app/admin/components/UserRoles.tsx
'use client'

// User list, role assignment and enable/disable. Admin only — GET /auth/users,
// PUT /auth/users/{id}/role and PUT /auth/users/{id}/status are all
// require_admin on the server, which is what actually enforces this.
//
// `rows` lets the caller supply an already-filtered list (the /admin/users page
// does the searching and filtering). Omitted, the component shows every account
// it loaded, so it still works standalone.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import SortableTable from '@/components/ui/SortableTable'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAdminUsers, useRestoreUser, useSetUserStatus } from '@/hooks/useOperations'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { canManageRoleOf, isAdmin, isSuperAdmin } from '@/lib/roles'
import DeleteUserDialog from './DeleteUserDialog'
import EditUserDialog from './EditUserDialog'
import ResetPasswordDialog from './ResetPasswordDialog'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

export default function UserRoles({
  rows,
  deleted = false,
}: {
  rows?: AdminUser[]
  /** Render the deleted-accounts view: Restore instead of the usual actions. */
  deleted?: boolean
} = {}) {
  const { user: me } = useAuth()
  const users = useAdminUsers(true, deleted)
  const setStatus = useSetUserStatus()
  const restore = useRestoreUser()
  const toast = useToast()
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [toggling, setToggling] = useState<AdminUser | null>(null)
  const [removing, setRemoving] = useState<AdminUser | null>(null)
  const [resetting, setResetting] = useState<AdminUser | null>(null)
  const [restoring, setRestoring] = useState<AdminUser | null>(null)

  async function confirmRestore() {
    if (!restoring) return
    try {
      await restore.mutateAsync(restoring.id)
      toast.success(
        'Account restored',
        `${restoring.username} is back in the list, still disabled. Enable it to allow sign-in.`
      )
    } catch (error) {
      toast.error('Restore failed', apiErrorMessage(error))
      throw error
    }
  }

  async function confirmToggle() {
    if (!toggling) return
    const next = !toggling.is_active
    try {
      await setStatus.mutateAsync({ userId: toggling.id, isActive: next })
      toast.success(
        next ? 'Account enabled' : 'Account disabled',
        next
          ? `${toggling.username} can sign in again.`
          : `${toggling.username} is signed out everywhere and cannot sign in.`
      )
    } catch (error) {
      // The server refuses to disable the last administrator, and to disable
      // the caller's own account. Both arrive as a 400 with the reason.
      toast.error('Status change failed', apiErrorMessage(error))
      throw error
    }
  }

  // Mirrors the server's guards in assign_role / set_user_status. Every one of
  // these is enforced again on the API; this only avoids offering a control
  // whose single outcome is a 403.
  const manageable = (u: AdminUser) => canManageRoleOf(me?.role, u.role)
  const cannotManage = (u: AdminUser) =>
    manageable(u)
      ? undefined
      : 'Only a super administrator may manage an administrator account'

  return (
    <Panel flush>
      <PanelHeader
        title="Users and roles"
        subtitle="Role changes and disabling both take effect immediately — every request re-reads the account from the database."
      />
      {users.isLoading ? (
        <PanelLoading rows={4} />
      ) : users.isError ? (
        <ErrorState title="Unable to load users." message={apiErrorMessage(users.error)} onRetry={() => users.refetch()} />
      ) : (
        <SortableTable
          rows={rows ?? users.data?.users ?? []}
          empty={
            <p className="p-4 text-caption text-content-muted">
              No account matches these filters.
            </p>
          }
          rowKey={(u) => u.id}
          caption="User accounts"
          initialSort={{ key: 'created', direction: 'asc' }}
          columns={[
            {
              key: 'username',
              header: 'Username',
              render: (u) => (
                <>
                  <span className="font-medium">{u.username}</span>
                  {u.id === me?.id && (
                    <span className="ml-1.5 text-micro text-content-subtle">you</span>
                  )}
                  <span className="block text-micro text-content-subtle">
                    {u.auth_method === 'google' ? 'Google sign-in' : 'Password'}
                  </span>
                </>
              ),
              sortValue: (u) => u.username,
            },
            { key: 'name', header: 'Name', render: (u) => u.full_name ?? '—', sortValue: (u) => u.full_name },
            { key: 'email', header: 'Email', render: (u) => u.email, sortValue: (u) => u.email },
            { key: 'role', header: 'Role', render: (u) => u.role, sortValue: (u) => u.role },
            { key: 'team', header: 'Team', render: (u) => u.team ?? '—', sortValue: (u) => u.team },
            {
              key: 'active',
              header: 'Status',
              render: (u) => (
                <span className={u.is_active ? 'text-content' : 'text-sev-critical'}>
                  {u.is_active ? 'Active' : 'Disabled'}
                </span>
              ),
              sortValue: (u) => (u.is_active ? 1 : 0),
            },
            {
              key: 'last_login',
              header: 'Last sign-in',
              // Never signed in is a fact worth stating, not an em dash: it is
              // the difference between a dormant account and a never-used one.
              render: (u) =>
                u.last_login_at ? (
                  formatDateTime(u.last_login_at)
                ) : (
                  <span className="text-content-subtle">Never</span>
                ),
              sortValue: (u) => u.last_login_at,
            },
            { key: 'created', header: 'Created', render: (u) => formatDay(u.created_at), sortValue: (u) => u.created_at },
            {
              key: 'edit',
              header: '',
              render: (u) =>
                deleted ? (
                  <div className="flex justify-end gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!manageable(u)}
                      title={cannotManage(u)}
                      onClick={() => setRestoring(u)}
                    >
                      Restore
                    </Button>
                    {/* Accounts deleted before deletion became permanent still
                        hold their username; this frees it. */}
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={!manageable(u)}
                      title={cannotManage(u)}
                      onClick={() => setRemoving(u)}
                    >
                      Delete permanently
                    </Button>
                  </div>
                ) : (
                  // Every disabled state here mirrors a guard the server
                  // enforces anyway; the point is to explain the refusal
                  // before the round trip rather than after it.
                  <div className="flex flex-wrap justify-end gap-1.5">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!manageable(u)}
                      title={cannotManage(u)}
                      onClick={() => setEditing(u)}
                    >
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      // A Google account has no password to reset, and giving
                      // it one would convert it into a password account.
                      disabled={!manageable(u) || u.auth_method === 'google'}
                      title={
                        u.auth_method === 'google'
                          ? 'This account signs in with Google and has no password'
                          : cannotManage(u)
                      }
                      onClick={() => setResetting(u)}
                    >
                      Reset password
                    </Button>
                    <Button
                      size="sm"
                      variant={u.is_active ? 'danger' : 'secondary'}
                      disabled={(u.id === me?.id && u.is_active) || !manageable(u)}
                      title={
                        u.id === me?.id && u.is_active
                          ? 'You cannot disable your own account'
                          : cannotManage(u)
                      }
                      onClick={() => setToggling(u)}
                    >
                      {u.is_active ? 'Disable' : 'Enable'}
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={u.id === me?.id || !manageable(u)}
                      title={
                        u.id === me?.id
                          ? 'You cannot delete your own account'
                          : cannotManage(u)
                      }
                      onClick={() => setRemoving(u)}
                    >
                      Delete
                    </Button>
                  </div>
                ),
            },
          ]}
        />
      )}

      {toggling && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setToggling(null)}
          title={toggling.is_active ? `Disable ${toggling.username}?` : `Enable ${toggling.username}?`}
          description={
            toggling.is_active
              ? 'They are signed out immediately: every request re-checks the account, so an existing session stops working too. Nothing is deleted, and the account can be enabled again.'
              : 'They will be able to sign in again with their existing password.'
          }
          confirmLabel={toggling.is_active ? 'Disable account' : 'Enable account'}
          tone={toggling.is_active ? 'danger' : 'primary'}
          onConfirm={confirmToggle}
        />
      )}

      {restoring && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setRestoring(null)}
          title={`Restore ${restoring.username}?`}
          description="The account returns to the list still disabled. Restoring a record and handing back a sign-in are separate decisions, so enable it afterwards if that is what you want."
          confirmLabel="Restore account"
          onConfirm={confirmRestore}
        />
      )}

      <EditUserDialog
        user={editing}
        roles={users.data?.roles ?? ['operator', 'user', 'viewer']}
        actorRole={me?.role}
        onClose={() => setEditing(null)}
      />

      <DeleteUserDialog user={removing} onClose={() => setRemoving(null)} />

      <ResetPasswordDialog user={resetting} onClose={() => setResetting(null)} />

    </Panel>
  )
}
