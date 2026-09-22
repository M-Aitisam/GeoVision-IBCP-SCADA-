// packages/dashboard/src/app/admin/page.tsx
'use client'

// F7 — admin panel.
//
// Visible to operators and admins; user management additionally needs admin.
// The backend enforces both on every request. The role checks here only
// decide what to show.
//
// Not included, because the backend has no endpoint for them yet:
//   - audit log viewer          (gv_audit_logs is written but never served)
//   - alert threshold settings  (thresholds are code constants in alerts.py)
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { useAuth } from '@/context/AuthContext'
import { isAdmin } from '@/lib/roles'
import OperationsPanel from './components/OperationsPanel'
import UserRoles from './components/UserRoles'

function Admin() {
  const { user } = useAuth()
  const admin = isAdmin(user?.role)

  return (
    <AppShell title="Administration">
      <div className="mx-auto max-w-shell space-y-4 px-4 py-4">
        {admin ? (
          <UserRoles />
        ) : (
          <Panel flush>
            <PanelHeader title="Users and roles" />
            <PanelBody>
              <p className="text-caption text-content-subtle">User management requires the admin role. Your role is {user?.role}.</p>
            </PanelBody>
          </Panel>
        )}
        <OperationsPanel admin={admin} />
        <p className="text-caption text-content-subtle">
          Not available yet (no backend endpoint): audit log viewer, alert threshold configuration.
        </p>
      </div>
    </AppShell>
  )
}

export default function AdminPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <Admin />
    </ProtectedRoute>
  )
}
