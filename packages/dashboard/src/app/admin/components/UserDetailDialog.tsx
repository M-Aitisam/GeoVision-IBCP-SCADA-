// packages/dashboard/src/app/admin/components/UserDetailDialog.tsx
'use client'

// One account in full: who it is, where it works, what it reported, what it did.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'

import PhotoAnalysisBadge from '@/components/officer/PhotoAnalysisBadge'
import { ReportStatus } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Dialog'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { formatDateTime } from '@/lib/dateRange'
import { districtName } from '@/lib/officer'
import { incidentReviewHref } from '@/lib/reportWorkflow'
import { roleLabel } from '@/lib/roles'
import { adminOverviewApi, type UserDetail } from '@/services/api/adminOverviewApi'
import { CATEGORY_LABEL } from '@/services/api/officerApi'
import type { AdminUser } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import ActivityList from './ActivityList'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-content">{title}</h3>
      {children}
    </section>
  )
}

function Detail({ data }: { data: UserDetail }) {
  const { user, districts, reports, activity } = data
  const facts: [string, ReactNode][] = [
    ['Username', user.username],
    ['Full name', user.full_name ?? '—'],
    ['Email', user.email],
    ['Role', roleLabel(user.role)],
    ['Team', user.team ?? '—'],
    ['Status', user.deleted_at ? 'Deleted' : user.is_active ? 'Active' : 'Disabled'],
    ['Created', formatDateTime(user.created_at)],
    ['Last sign-in', user.last_login_at ? formatDateTime(user.last_login_at) : 'Never'],
    ['Signs in with', user.auth_method === 'google' ? 'Google' : 'Password'],
  ]
  return (
    <div className="space-y-6">
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-content-subtle">{label}</dt>
            <dd className="break-words font-medium text-content">{value}</dd>
          </div>
        ))}
      </dl>

      <Section title="Assigned districts">
        {districts.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {districts.map((d) => <Badge key={d.region_id}>{districtName(d)}</Badge>)}
          </div>
        ) : (
          <p className="text-sm text-content-muted">
            {user.role === 'field_officer' || user.role === 'operator' ? 'No district assigned.' : 'This role covers every district.'}
          </p>
        )}
      </Section>

      <Section title={`Field reports (${reports.length})`}>
        {reports.length === 0 ? (
          <p className="text-sm text-content-muted">This account has not submitted a field report.</p>
        ) : (
          <ul className="divide-y divide-line-subtle rounded border border-line">
            {reports.map((r) => (
              <li key={r.report_id} className="space-y-2 p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={incidentReviewHref(r.report_id)} className="font-medium text-brand hover:underline">
                      {r.title || r.observation.slice(0, 60)}
                    </Link>
                    <p className="text-caption text-content-muted">
                      {CATEGORY_LABEL[r.category ?? ''] ?? 'Report'} · {r.district ?? r.region_id} · {formatDateTime(r.reported_at)}
                    </p>
                  </div>
                  <ReportStatus status={r.verification_status} />
                </div>
                {(r.photos ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-3">
                    {r.photos!.map((p) => (
                      <div key={p.id} className="space-y-1">
                        {p.signed_url && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.signed_url} alt={`Photo ${p.id} of ${r.report_id}`} loading="lazy" decoding="async"
                            className="h-20 w-28 rounded border border-line object-cover" />
                        )}
                        {p.analysis ? <PhotoAnalysisBadge analysis={p.analysis} /> : <Badge tone="unknown">Not analysed</Badge>}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Activity">
        <ActivityList entries={activity} />
      </Section>
    </div>
  )
}

export default function UserDetailDialog({ user, onClose }: { user: AdminUser | null; onClose: () => void }) {
  const detail = useQuery({
    queryKey: ['admin', 'user-detail', user?.id],
    queryFn: () => adminOverviewApi.user(user!.id),
    enabled: user !== null,
  })
  return (
    <Modal open={user !== null} onOpenChange={(open) => !open && onClose()} title={user?.username ?? ''} description="Account, districts, reports and activity" size="lg">
      {detail.isLoading ? (
        <PanelLoading rows={6} />
      ) : detail.isError ? (
        <ErrorState title="Unable to load this account." message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
      ) : detail.data ? (
        <Detail data={detail.data} />
      ) : null}
    </Modal>
  )
}
