// packages/dashboard/src/app/officer/profile/page.tsx
'use client'

// The officer's own account, read-only. Name, role and districts are managed
// by an administrator in the existing user management.
import { UserRound } from 'lucide-react'
import OfficerShell from '@/components/officer/OfficerShell'
import { SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useOfficerProfile } from '@/hooks/useOfficer'
import { districtName, formatDate } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[12rem_1fr]">
      <dt className="text-caption text-content-subtle">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

function Profile() {
  const q = useOfficerProfile()
  if (q.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
  const { user, districts } = q.data!
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Panel className="gv-enter">
        <div className="mb-4 flex items-center gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-brand/10 text-lg font-semibold uppercase text-brand">
            {(user.full_name || user.username).slice(0, 2)}
          </span>
          <div>
            <p className="text-lg font-semibold">{user.full_name || user.username}</p>
            <Badge tone="brand">Field officer</Badge>
          </div>
        </div>
        <dl className="divide-y divide-line-subtle">
          <Row label="Name">{user.full_name || '—'}</Row>
          <Row label="Username">{user.username}</Row>
          <Row label="Email">{user.email}</Row>
          <Row label="Role">{user.role}</Row>
          <Row label="Account status">{user.is_active ? 'Active' : 'Disabled'}</Row>
          <Row label="Account created">{formatDate(user.created_at, true)}</Row>
          <Row label="Last sign-in">{formatDate(user.last_login_at, true)}</Row>
        </dl>
      </Panel>
      <Panel>
        <SectionTitle>
          <span className="inline-flex items-center gap-2"><UserRound className="h-4 w-4" /> Assigned districts</span>
        </SectionTitle>
        {districts.length === 0 ? (
          <p className="text-caption text-content-subtle">No district is assigned yet. Ask an administrator to assign one.</p>
        ) : (
          <ul className="divide-y divide-line-subtle">
            {districts.map((d) => (
              <li key={d.region_id} className="flex items-center justify-between py-2.5">
                <span className="text-label font-medium">{districtName(d)}</span>
                <span className="text-caption text-content-subtle">{d.province} · {d.region_id}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-caption text-content-subtle">
          To change your name, email or districts, contact your administrator. Passwords are managed at sign-in.
        </p>
      </Panel>
    </div>
  )
}

export default function OfficerProfilePage() {
  return (
    <OfficerShell title="My Profile">
      <Profile />
    </OfficerShell>
  )
}
