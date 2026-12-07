// packages/dashboard/src/app/admin/field-reports/page.tsx
'use client'

// The field report queue, by role.
//
//   operator             Needs triage (awaiting / reviewing), Escalated, Closed
//   admin, super_admin   Escalated to admin only
//
// Every row opens the Incident Review page, where the moves are made. The
// server owns the workflow (app/services/report_workflow.py); this page only
// chooses which states to list.
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, ClipboardCheck } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { ReportStatus } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { cn } from '@/lib/cn'
import { formatDate, levelTone } from '@/lib/officer'
import { incidentReviewHref, queuesFor } from '@/lib/reportWorkflow'
import { fieldApi } from '@/services/api/geovisionApi'
import { CATEGORY_LABEL, type OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'

function FieldReports() {
  const { user } = useAuth()
  const queues = useMemo(() => queuesFor(user?.role), [user?.role])
  const [queueKey, setQueueKey] = useState(queues[0].key)
  // A role change (or the session arriving) can change the available queues.
  useEffect(() => {
    if (!queues.some((q) => q.key === queueKey)) setQueueKey(queues[0].key)
  }, [queues, queueKey])
  const queue = queues.find((q) => q.key === queueKey) ?? queues[0]
  const admin = queues.length === 1

  const list = useQuery({
    queryKey: ['admin', 'field-reports', queue.states.join(',')],
    queryFn: () => fieldApi.list({ status: queue.states.join(','), limit: 200 }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  const rows = (list.data?.reports ?? []) as OfficerReport[]

  return (
    <AppShell title={admin ? 'Escalated reports' : 'Field reports'}>
      <PageBody>
        <OperatorScopeBanner what="field reports" />
        <Panel flush>
          <PanelHeader
            title={
              <span className="inline-flex items-center gap-2">
                <ClipboardCheck className="h-4 w-4" />
                {admin ? 'Reports escalated for your decision' : 'Field reports and incidents'}
              </span>
            }
            subtitle={
              list.data
                ? `${rows.length} ${admin ? 'escalated' : queue.label.toLowerCase()} · open one to review it`
                : undefined
            }
            actions={
              queues.length > 1 && (
                <div role="tablist" aria-label="Report queue" className="inline-flex overflow-hidden rounded border border-line-strong">
                  {queues.map((q) => (
                    <button
                      key={q.key}
                      role="tab"
                      type="button"
                      aria-selected={q.key === queue.key}
                      onClick={() => setQueueKey(q.key)}
                      className={cn(
                        'border-r border-line-strong px-2.5 py-1 text-caption font-medium last:border-r-0',
                        q.key === queue.key ? 'bg-content text-content-inverse' : 'bg-surface text-content-muted hover:bg-surface-sunken'
                      )}
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              )
            }
          />
          {list.isLoading ? (
            <PanelLoading rows={6} />
          ) : list.isError ? (
            <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState
              title={admin ? 'Nothing escalated' : 'No reports here'}
              description={
                admin
                  ? 'Operators have not escalated any report for an administrator decision.'
                  : queue.key === 'triage'
                    ? 'No field report is waiting for an operator.'
                    : 'No report is in this queue.'
              }
            />
          ) : (
            <div key={queue.key} className="gv-swap overflow-x-auto">
              <table className="w-full min-w-[52rem] text-caption">
                <thead className="border-b border-line text-left text-content-subtle">
                  <tr>
                    <th className="px-4 py-2 font-medium">Report</th>
                    <th className="font-medium">Type</th>
                    <th className="font-medium">District</th>
                    <th className="font-medium">Officer</th>
                    <th className="font-medium">Submitted</th>
                    <th className="font-medium">Severity</th>
                    <th className="font-medium">Status</th>
                    <th className="pr-4"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.report_id} className="border-b border-line-subtle transition-colors duration-gv hover:bg-surface-sunken">
                      <td className="px-4 py-2.5">
                        <Link href={incidentReviewHref(r.report_id)} className="block font-medium text-content hover:underline">
                          {r.title || r.observation.slice(0, 60)}
                        </Link>
                        <span className="text-content-subtle">{r.report_id}</span>
                      </td>
                      <td>
                        {r.report_kind === 'incident' ? 'Incident' : r.report_kind === 'field_report' ? 'Field report' : 'Verification'}
                        <br />
                        <span className="text-content-subtle">{CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? ''}</span>
                      </td>
                      <td>{r.region_id}</td>
                      <td>{r.reported_by}</td>
                      <td>{formatDate(r.reported_at, true)}</td>
                      <td>{r.severity ? <Badge tone={levelTone(r.severity)}>{r.severity}</Badge> : '—'}</td>
                      <td><ReportStatus status={r.verification_status} /></td>
                      <td className="pr-4 text-right">
                        <Link
                          href={incidentReviewHref(r.report_id)}
                          aria-label={`Review ${r.report_id}`}
                          className="inline-flex items-center gap-0.5 font-medium text-brand hover:underline"
                        >
                          Review <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </PageBody>
    </AppShell>
  )
}

export default function FieldReportsPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <FieldReports />
    </ProtectedRoute>
  )
}
