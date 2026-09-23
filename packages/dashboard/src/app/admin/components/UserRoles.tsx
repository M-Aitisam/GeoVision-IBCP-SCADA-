// packages/dashboard/src/app/admin/components/UserRoles.tsx
'use client'

// User list and role assignment. Admin only (GET /auth/users and
// PUT /auth/users/{id}/role both require_admin on the server).
//
// `rows` lets the caller supply an already-filtered list (the /admin/users page
// does the searching and filtering). Omitted, the component shows every account
// it loaded, so it still works standalone.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import SortableTable from '@/components/ui/SortableTable'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAdminUsers, useSetRole } from '@/hooks/useOperations'
import { formatDay } from '@/lib/dateRange'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'

export default function UserRoles({ rows }: { rows?: AdminUser[] } = {}) {
  const { user: me } = useAuth()
  const users = useAdminUsers(true)
  const setRole = useSetRole()
  const toast = useToast()
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [role, setRoleValue] = useState('user')
  const [team, setTeam] = useState('')

  function open(u: AdminUser) {
    setEditing(u)
    setRoleValue(u.role)
    setTeam(u.team ?? '')
  }

  async function save() {
    if (!editing) return
    try {
      await setRole.mutateAsync({ userId: editing.id, role, team: team.trim() || null })
      toast.success('Role updated', `${editing.username} is now ${role}.`)
      setEditing(null)
    } catch (error) {
      toast.error('Role change failed', apiErrorMessage(error))
    }
  }

  const demotingSelf = editing?.id === me?.id && role !== 'admin'

  return (
    <Panel flush>
      <PanelHeader title="Users and roles" subtitle="Roles take effect at the user's next sign-in (they are carried in the token)." />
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
            { key: 'username', header: 'Username', render: (u) => <span className="font-medium">{u.username}</span>, sortValue: (u) => u.username },
            { key: 'name', header: 'Name', render: (u) => u.full_name ?? '—', sortValue: (u) => u.full_name },
            { key: 'email', header: 'Email', render: (u) => u.email, sortValue: (u) => u.email },
            { key: 'role', header: 'Role', render: (u) => u.role, sortValue: (u) => u.role },
            { key: 'team', header: 'Team', render: (u) => u.team ?? '—', sortValue: (u) => u.team },
            { key: 'active', header: 'Active', render: (u) => (u.is_active ? 'Yes' : 'No') },
            { key: 'created', header: 'Created', render: (u) => formatDay(u.created_at), sortValue: (u) => u.created_at },
            {
              key: 'edit',
              header: '',
              render: (u) => (
                <Button size="sm" variant="secondary" onClick={() => open(u)}>
                  Change role
                </Button>
              ),
            },
          ]}
        />
      )}

      {editing && (
        <Modal
          open
          onOpenChange={(o) => !o && setEditing(null)}
          title={`Change role: ${editing.username}`}
          size="sm"
          footer={
            <>
              <Button variant="secondary" onClick={() => setEditing(null)} disabled={setRole.isPending}>
                Cancel
              </Button>
              <Button variant={demotingSelf ? 'danger' : 'primary'} onClick={save} loading={setRole.isPending}>
                Save
              </Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Role">
              {({ id }) => (
                <Select id={id} value={role} onChange={(e) => setRoleValue(e.target.value)}>
                  {(users.data?.roles ?? ['admin', 'operator', 'user', 'viewer']).map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Team (optional)">
              {({ id }) => <Input id={id} value={team} maxLength={50} onChange={(e) => setTeam(e.target.value)} />}
            </Field>
            {demotingSelf && (
              <p role="alert" className="text-caption text-sev-critical">
                You are removing your own admin role. After your next sign-in you will lose access to this page.
              </p>
            )}
          </div>
        </Modal>
      )}
    </Panel>
  )
}
