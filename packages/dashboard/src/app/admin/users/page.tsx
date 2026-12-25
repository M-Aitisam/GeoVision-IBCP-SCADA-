// packages/dashboard/src/app/admin/users/page.tsx
'use client'

// F7 — user administration.
//
// Admin only, matching the server: GET /auth/users, POST /auth/users,
// PUT /auth/users/{id}/role and PUT /auth/users/{id}/status are all
// require_admin. The role gate here only decides what to render.
//
// Search, role/status filtering and CSV export are done in the browser
// deliberately: /auth/users returns every account in one response (a handful of
// rows, not a paged resource), so filtering a complete set cannot hide matches.
// The moment that endpoint becomes paged, this has to move server-side.
//
// Filters live in the query string (?q=&role=&status=), so a link to
// "every disabled account" is shareable.
import { useMemo, useState } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import FilterBar from '@/components/ui/FilterBar'
import Metric from '@/components/ui/Metric'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useDebounce } from '@/hooks/useDebounce'
import { useAdminUsers } from '@/hooks/useOperations'
import { countByRole, filterUsers } from '@/lib/adminUsers'
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'
import { useUrlState } from '@/lib/urlState'
import AdminNav from '../components/AdminNav'
import CreateUserDialog from '../components/CreateUserDialog'
import UserRoles from '../components/UserRoles'
import OfficerAssignments from '../components/OfficerAssignments'

const ACTIVE_OPTIONS = [
  { value: '', label: 'Any status' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Disabled' },
]

const DEFAULT_FILTERS = { q: '', role: '', status: '' }

function Users() {
  const { user } = useAuth()
  const toast = useToast()

  const [filters, setFilters] = useUrlState(DEFAULT_FILTERS)
  const search = useDebounce(filters.q)
  const [creating, setCreating] = useState(false)
  // Two distinct result sets, not a filter over one: the server only returns
  // deleted accounts when asked, so this drives the request.
  const [view, setView] = useState<'live' | 'deleted'>('live')
  const users = useAdminUsers(true, view === 'deleted')

  // Memoised, not `users.data?.users ?? []` inline: the fallback array would be
  // a new reference on every render and defeat the useMemo below.
  const all = useMemo(() => {
    const rows = users.data?.users ?? []
    // include_deleted widens the server's result rather than replacing it,
    // so the deleted view narrows back down here.
    return view === 'deleted' ? rows.filter((u) => u.deleted_at !== null) : rows
  }, [users.data, view])
  const filtered = useMemo(
    () => filterUsers(all, { search, role: filters.role, status: filters.status }),
    [all, search, filters.role, filters.status]
  )

  // Filter options come from the roles that actually EXIST on the listed
  // accounts, not from users.data.roles — that list is what this admin may
  // *grant*, so filtering by it made existing admins and the super_admin
  // unfindable for a plain admin.
  const roleOptions = useMemo(
    () => Array.from(new Set(all.map((u) => u.role))).sort(),
    [all]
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
      { header: 'auth_method', value: (u) => u.auth_method },
      { header: 'last_login_at', value: (u) => u.last_login_at },
      { header: 'created_at', value: (u) => u.created_at },
    ])
    downloadCsv(csvFileName('users'), csv)
    toast.success(`Exported ${filtered.length} account(s).`)
  }

  const byRole = countByRole(all)
  const filtersApplied = Boolean(filters.q || filters.role || filters.status)

  return (
    <AppShell title="Users">
      <PageBody>
        <AdminNav role={user?.role} />

        <Panel flush>
          <PanelHeader
            title="Accounts"
            subtitle="GET /auth/users"
            actions={
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant={view === 'live' ? 'primary' : 'secondary'}
                  aria-pressed={view === 'live'}
                  onClick={() => setView('live')}
                >
                  Accounts
                </Button>
                <Button
                  size="sm"
                  variant={view === 'deleted' ? 'primary' : 'secondary'}
                  aria-pressed={view === 'deleted'}
                  onClick={() => setView('deleted')}
                >
                  Deleted accounts
                </Button>
                <Button size="sm" onClick={() => setCreating(true)}>
                  New account
                </Button>
              </div>
            }
          />
          <PanelBody>
            <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
              <Metric label="Total" value={users.data?.count ?? null} />
              <Metric
                label="Active"
                value={users.data ? all.filter((u) => u.is_active).length : null}
              />
              <Metric label="Admins" value={users.data ? byRole.admin ?? 0 : null} />
              <Metric
                label="Never signed in"
                value={users.data ? all.filter((u) => !u.last_login_at).length : null}
              />
            </div>
          </PanelBody>
        </Panel>

        <FilterBar
          actions={
            <>
              <Button
                variant="ghost"
                size="sm"
                disabled={!filtersApplied}
                onClick={() => setFilters(DEFAULT_FILTERS)}
              >
                Clear filters
              </Button>
              <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!users.data}>
                Export CSV
              </Button>
            </>
          }
          summary={
            users.data
              ? `${filtered.length} of ${all.length} account(s) shown`
              : 'Loading accounts…'
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <Field label="Search" className="sm:col-span-2">
              {({ id }) => (
                <Input
                  id={id}
                  type="search"
                  value={filters.q}
                  placeholder="Username, name, email or team"
                  onChange={(e) => setFilters({ q: e.target.value })}
                />
              )}
            </Field>
            <Field label="Role">
              {({ id }) => (
                <Select
                  id={id}
                  value={filters.role}
                  onChange={(e) => setFilters({ role: e.target.value })}
                >
                  <option value="">Any role</option>
                  {roleOptions.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Status">
              {({ id }) => (
                <Select
                  id={id}
                  value={filters.status}
                  onChange={(e) => setFilters({ status: e.target.value })}
                >
                  {ACTIVE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        </FilterBar>

        <UserRoles rows={filtered} deleted={view === 'deleted'} />

        {view === 'deleted' && (
          <p className="text-caption text-content-subtle">
            These accounts were deleted before deletion became permanent and
            still hold their username and email. Restore brings one back
            disabled; Delete permanently removes it and frees the username.
            Accounts deleted now are removed at once and appear only in the
            audit log, as USER DELETED.
          </p>
        )}

        <OfficerAssignments />
      </PageBody>

      <CreateUserDialog
        open={creating}
        onOpenChange={setCreating}
        roles={users.data?.create_roles ?? ['user']}
      />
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
