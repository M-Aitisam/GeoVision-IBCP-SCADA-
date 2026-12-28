// packages/dashboard/src/app/admin/components/UserRoles.tsx
'use client'

// User list, role assignment and enable/disable. Admin only — GET /auth/users,
// PUT /auth/users/{id}/role and PUT /auth/users/{id}/status are all
// require_admin on the server, which is what actually enforces this.
//
// `rows` lets the caller supply an already-filtered list (the /admin/users page
// does the searching and filtering). Omitted, the component shows every account
// it loaded, so it still works standalone.
import { KeyRound, Pencil, Trash2, UserCheck, UserX, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { ConfirmDialog } from '@/components/ui/Dialog'
import SortableTable, { TableSkeleton } from '@/components/ui/SortableTable'
import { ErrorState } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAdminUsers, useRestoreUser, useSetUserStatus } from '@/hooks/useOperations'
import { formatDateTime } from '@/lib/dateRange'
import { districtName } from '@/lib/officer'
import { canManageRoleOf, roleLabel } from '@/lib/roles'
import BulkUserStatus from './BulkUserStatus'
import AssignDistrictsDialog from './AssignDistrictsDialog'
import DeleteUserDialog from './DeleteUserDialog'
import EditUserDialog from './EditUserDialog'
import ResetPasswordDialog from './ResetPasswordDialog'
import UserDetailDialog from './UserDetailDialog'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

/** One action on a row. Named for screen readers and on hover, since four labelled buttons do not fit a row. */
function RowAction({ icon: Icon, label, reason, disabled, danger, onClick }: {
  icon: LucideIcon
  label: string
  /** Why it is unavailable. */
  reason?: string
  disabled?: boolean
  danger?: boolean
  onClick: () => void
}) {
  return (
    // The title sits on a wrapper: a disabled button receives no pointer events.
    <span title={reason ?? label}>
      <Button size="icon" variant="ghost" aria-label={label} disabled={disabled} onClick={onClick} className={danger ? 'h-8 w-8 hover:text-sev-critical' : 'h-8 w-8'}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </Button>
    </span>
  )
}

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
  const [assigning, setAssigning] = useState<AdminUser | null>(null)
  const [viewing, setViewing] = useState<AdminUser | null>(null)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [toggling, setToggling] = useState<AdminUser | null>(null)
  const [removing, setRemoving] = useState<AdminUser | null>(null)
  const [resetting, setResetting] = useState<AdminUser | null>(null)
  const [restoring, setRestoring] = useState<AdminUser | null>(null)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())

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
      {users.isLoading ? (
        <TableSkeleton columns={6} />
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
          onRowClick={setViewing}
          selection={
            deleted
              ? undefined
              : { selected: picked, onChange: setPicked, labelFor: (u) => u.username, canSelect: (u) => u.id !== me?.id && manageable(u) }
          }
          bulkActions={(chosen) => <BulkUserStatus users={chosen} onDone={() => setPicked(new Set())} />}
          columns={[
            {
              key: 'username',
              header: 'Username',
              render: (u) => (
                <button type="button" onClick={() => setViewing(u)} className="text-left font-medium text-brand hover:underline">
                  {u.username}
                </button>
              ),
              sortValue: (u) => u.username,
            },
            { key: 'email', header: 'Email', render: (u) => u.email, sortValue: (u) => u.email },
            { key: 'role', header: 'Role', render: (u) => roleLabel(u.role), sortValue: (u) => u.role },
            {
              key: 'districts',
              header: 'District',
              render: (u) => {
                if (u.role !== 'field_officer' && u.role !== 'operator') return <span className="text-content-subtle">All</span>
                const names = (u.districts ?? []).map(districtName)
                const text = names.length ? `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2}` : ''}` : 'Assign'
                if (deleted) return names.length ? text : '—'
                return (
                  <button type="button" title={names.join(', ') || undefined}
                    onClick={() => setAssigning(u)} className="text-left underline decoration-dotted underline-offset-4 hover:text-brand">
                    <span className="sr-only">Change districts of {u.username}: </span>
                    {text}
                  </button>
                )
              },
              sortValue: (u) => u.districts?.[0]?.district ?? null,
            },
            {
              key: 'last_login',
              header: 'Last login',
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
            {
              key: 'active',
              header: 'Status',
              render: (u) => (
                <Badge tone={u.is_active ? 'ok' : 'critical'}>{u.is_active ? 'Active' : 'Disabled'}</Badge>
              ),
              sortValue: (u) => (u.is_active ? 1 : 0),
            },
            {
              key: 'edit',
              header: 'Actions',
              align: 'right',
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
                  <div className="flex justify-end gap-0.5">
                    <RowAction icon={Pencil} label="Edit" disabled={!manageable(u)} reason={cannotManage(u)} onClick={() => setEditing(u)} />
                    <RowAction
                      icon={KeyRound}
                      label="Reset password"
                      // A Google account has no password to reset, and giving
                      // it one would convert it into a password account.
                      disabled={!manageable(u) || u.auth_method === 'google'}
                      reason={u.auth_method === 'google' ? 'This account signs in with Google and has no password' : cannotManage(u)}
                      onClick={() => setResetting(u)}
                    />
                    <RowAction
                      icon={u.is_active ? UserX : UserCheck}
                      label={u.is_active ? 'Disable' : 'Enable'}
                      disabled={(u.id === me?.id && u.is_active) || !manageable(u)}
                      reason={u.id === me?.id && u.is_active ? 'You cannot disable your own account' : cannotManage(u)}
                      onClick={() => setToggling(u)}
                    />
                    <RowAction
                      icon={Trash2}
                      danger
                      label="Delete"
                      disabled={u.id === me?.id || !manageable(u)}
                      reason={u.id === me?.id ? 'You cannot delete your own account' : cannotManage(u)}
                      onClick={() => setRemoving(u)}
                    />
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

      <AssignDistrictsDialog officer={assigning && { ...assigning, districts: assigning.districts ?? [] }} onClose={() => setAssigning(null)} />

      <UserDetailDialog user={viewing} onClose={() => setViewing(null)} />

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
