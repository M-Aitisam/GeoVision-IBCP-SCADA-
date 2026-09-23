// packages/dashboard/src/app/admin/users/page.tsx
'use client'

// F7 — user administration.
//
// Admin only, matching the server: both GET /auth/users and
// PUT /auth/users/{id}/role are require_admin. The role gate here only decides
// what to render.
//
// Search, role/status filtering and CSV export are done in the browser
// deliberately: /auth/users returns every account in one response (a handful of
// rows, not a paged resource), so filtering a complete set cannot hide matches.
// The moment that endpoint becomes paged, this has to move server-side.
//
// Not offered, because the backend has no endpoint for it — see
// docs/backend-api-gaps.md:
//   - creating an account as an admin (registration is public self-signup)
//   - disabling/enabling an account (`is_active` is readable, not writable)
//   - last sign-in time (the users table has no such column)
import { useMemo, useState } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import Metric from '@/components/ui/Metric'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAdminUsers } from '@/hooks/useOperations'
import { countByRole, filterUsers } from '@/lib/adminUsers'
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'
import AdminNav from '../components/AdminNav'
import UserRoles from '../components/UserRoles'

const ACTIVE_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
]

function Users() {
  const { user } = useAuth()
  const users = useAdminUsers(true)
  const toast = useToast()

  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const [status, setStatus] = useState('')

  // Memoised, not `users.data?.users ?? []` inline: the fallback array would be
  // a new reference on every render and defeat the useMemo below.
  const all = useMemo(() => users.data?.users ?? [], [users.data])
  const filtered = useMemo(
    () => filterUsers(all, { search, role, status }),
    [all, search, role, status]
  )

  function exportCsv() {
    if (filtered.length === 0) {
      toast.info('Nothing to export.', 'No account matches the current filters.')
      return
    }
    // Exactly the fields the API returns. No password hash, no Google subject
    // id — the endpoint does not return them and this must not appear to.
    const csv = toCsv(filtered, [
      { header: 'username', value: (u) => u.username },
      { header: 'full_name', value: (u) => u.full_name },
      { header: 'email', value: (u) => u.email },
      { header: 'role', value: (u) => u.role },
      { header: 'team', value: (u) => u.team },
      { header: 'is_active', value: (u) => (u.is_active ? 'yes' : 'no') },
      { header: 'created_at', value: (u) => u.created_at },
    ])
    downloadCsv(csvFileName('users'), csv)
    toast.success(`Exported ${filtered.length} account(s).`)
  }

  const byRole = countByRole(all)

  return (
    <AppShell title="Users">
      <div className="mx-auto max-w-shell space-y-4 px-4 py-4">
        <AdminNav role={user?.role} />

        <Panel flush>
          <PanelHeader title="Accounts" subtitle="GET /auth/users" />
          <PanelBody>
            <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
              <Metric label="Total" value={users.data?.count ?? null} />
              <Metric
                label="Active"
                value={users.data ? all.filter((u) => u.is_active).length : null}
              />
              <Metric label="Admins" value={users.data ? byRole.admin ?? 0 : null} />
              <Metric label="Operators" value={users.data ? byRole.operator ?? 0 : null} />
            </div>
          </PanelBody>
        </Panel>

        <Panel>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <Field label="Search" className="sm:col-span-2">
              {({ id }) => (
                <Input
                  id={id}
                  type="search"
                  value={search}
                  placeholder="Username, name, email or team"
                  onChange={(e) => setSearch(e.target.value)}
                />
              )}
            </Field>
            <Field label="Role">
              {({ id }) => (
                <Select id={id} value={role} onChange={(e) => setRole(e.target.value)}>
                  <option value="">Any role</option>
                  {(users.data?.roles ?? []).map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Status">
              {({ id }) => (
                <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
                  {ACTIVE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!users.data}>
              Export CSV
            </Button>
            <p className="text-caption text-content-subtle" aria-live="polite">
              {users.data
                ? `${filtered.length} of ${all.length} account(s) shown`
                : 'Loading accounts…'}
            </p>
          </div>
        </Panel>

        <UserRoles rows={filtered} />

        <p className="text-caption text-content-subtle">
          Creating an account, disabling one, and last sign-in time are not available: the backend
          has no endpoint or column for them. See docs/backend-api-gaps.md.
        </p>
      </div>
    </AppShell>
  )
}

export default function UsersPage() {
  return (
    <ProtectedRoute roles={['admin']}>
      <Users />
    </ProtectedRoute>
  )
}
