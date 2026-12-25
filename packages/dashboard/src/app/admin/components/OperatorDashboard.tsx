'use client'

// The operator's side of /admin: their district's review work and nothing about
// accounts. Counts come from GET /admin/overview, the queue from GET /field;
// both are limited to the operator's district by the server.
import { useMemo } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Bell, CheckCircle2, ClipboardCheck } from 'lucide-react'

import { ReportStatus } from '@/components/officer/parts'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import StatCard from '@/components/ui/StatCard'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { formatDate } from '@/lib/officer'
import { incidentReviewHref, reviewQueue } from '@/lib/reportWorkflow'
import type { AdminOverview } from '@/services/api/adminOverviewApi'
import { fieldApi } from '@/services/api/geovisionApi'
import { CATEGORY_LABEL, type OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import ActivityTable from './ActivityTable'
import OperatorPerformance from './OperatorPerformance'
import { AlertsTrendChart, ReportsByCategoryChart, ReportsByStatusChart } from './OverviewCharts'

const QUEUE_SIZE = 10

function ReviewQueue() {
  const q = useQuery({
    queryKey: ['admin', 'field-reports', 'queue'],
    queryFn: () => fieldApi.list({ status: 'pending_operator,in_review', limit: 500 }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  const all = useMemo(() => reviewQueue((q.data?.reports ?? []) as OfficerReport[]), [q.data])
  return (
    <Panel flush>
      <PanelHeader
        title="Review queue"
        subtitle={all.length > QUEUE_SIZE ? `The ${QUEUE_SIZE} most urgent of ${all.length}` : 'Most severe first, then longest waiting'}
        actions={<Link href="/admin/field-reports" className="text-label font-medium text-brand hover:underline">View all</Link>}
      />
      {q.isLoading ? (
        <PanelLoading rows={4} />
      ) : q.isError ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : all.length === 0 ? (
        <p className="px-5 py-6 text-sm text-content-muted">No report is waiting for you.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <caption className="sr-only">Reports waiting for review</caption>
            <thead className="border-b border-line text-caption text-content-subtle">
              <tr>
                <th scope="col" className="px-5 py-2.5 font-medium">Report</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Category</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Severity</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                <th scope="col" className="px-3 py-2.5 font-medium">Assigned to</th>
                <th scope="col" className="px-5 py-2.5 text-right font-medium">Submitted</th>
              </tr>
            </thead>
            <tbody>
              {all.slice(0, QUEUE_SIZE).map((r) => (
                <tr key={r.report_id} className="border-b border-line-subtle last:border-0">
                  <td className="px-5 py-2.5">
                    <Link href={incidentReviewHref(r.report_id)} className="font-medium text-brand hover:underline">{r.title || r.observation.slice(0, 60)}</Link>
                    <span className="block text-caption text-content-subtle">by {r.reported_by}</span>
                  </td>
                  <td className="px-3 py-2.5 text-content-muted">{CATEGORY_LABEL[r.category ?? ''] ?? '—'}</td>
                  <td className="px-3 py-2.5">{r.severity ? <SeverityBadge level={r.severity} /> : '—'}</td>
                  <td className="px-3 py-2.5"><ReportStatus status={r.verification_status} /></td>
                  <td className="px-3 py-2.5 text-content-muted">{r.assigned_to ?? '—'}</td>
                  <td className="gv-numeric whitespace-nowrap px-5 py-2.5 text-right text-content-muted">{formatDate(r.reported_at, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

export default function OperatorDashboard({ data }: { data: AdminOverview }) {
  const { reports, alerts, activity } = data
  const by = reports.by_status
  return (
    <>
      <OperatorScopeBanner what="reports and alerts" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={ClipboardCheck} tone={by.pending_operator ? 'critical' : 'ok'} value={String(by.pending_operator ?? 0)} label="Pending"
          href="/admin/field-reports?status=pending_operator" hint={`${by.in_review ?? 0} more under review`} />
        <StatCard icon={ArrowUpRight} tone="watch" value={String(by.escalated_to_admin ?? 0)} label="Escalated"
          href="/admin/field-reports?status=escalated_to_admin" hint="Waiting for an administrator" />
        <StatCard icon={CheckCircle2} tone="ok" value={String(reports.confirmed_today)} label="Confirmed today"
          href="/admin/field-reports?status=confirmed" hint={`${by.confirmed ?? 0} in total`} />
        <StatCard icon={Bell} tone={alerts.active > 0 ? 'critical' : 'ok'} value={String(alerts.active)} label="Active alerts"
          href="/admin/alerts" hint={`${alerts.past} past`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel flush>
          <PanelHeader title="Reports by status" />
          <PanelBody><ReportsByStatusChart byStatus={by} /></PanelBody>
        </Panel>
        <Panel flush>
          <PanelHeader title="Alerts raised, last 7 days" />
          <PanelBody><AlertsTrendChart days={alerts.raised_by_day} /></PanelBody>
        </Panel>
        <Panel flush>
          <PanelHeader title="Reports by category" />
          <PanelBody><ReportsByCategoryChart byCategory={reports.by_category} /></PanelBody>
        </Panel>
      </div>
      <ReviewQueue />
      <ActivityTable entries={activity} />
      <OperatorPerformance own />
    </>
  )
}
