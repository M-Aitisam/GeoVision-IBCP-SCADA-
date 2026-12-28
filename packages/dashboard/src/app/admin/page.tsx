// packages/dashboard/src/app/admin/page.tsx
'use client'

// The admin dashboard: four figures, the charts, what needs attention, what
// just happened and how old the data is. Everything comes from GET
// /admin/overview, counted from stored rows. An operator, for whom the
// server leaves the accounts out, gets OperatorDashboard instead. What changed
// when is counted from the report, alert and account lists.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bell, ClipboardCheck, MapPinned, Users } from 'lucide-react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import DashboardSkeleton from '@/components/ui/DashboardSkeleton'
import SeverityBadge from '@/components/ui/SeverityBadge'
import StatCard from '@/components/ui/StatCard'
import { ErrorState } from '@/components/ui/States'
import { useAlertHistoryList, useReportHistory } from '@/hooks/useDashboardLists'
import { useAdminUsers } from '@/hooks/useOperations'
import { countByDay, rangeWindow, weekTrend } from '@/lib/chartRange'
import { formatDay } from '@/lib/dateRange'
import { roleLabel } from '@/lib/roles'
import { reportStateLabel, REPORT_STATES } from '@/lib/reportWorkflow'
import { daysSince } from '@/lib/staleWindow'
import { ALERT_SEVERITIES, hazardLabel, severityLabel } from '@/lib/severity'
import { adminOverviewApi, type AdminOverview } from '@/services/api/adminOverviewApi'
import { apiErrorMessage } from '@/utils/axios'
import ActivityTable from './components/ActivityTable'
import AdminPage from './components/AdminPage'
import OperatorDashboard from './components/OperatorDashboard'
import OperatorPerformance from './components/OperatorPerformance'
import { AlertsRaisedCard, ReportsByStatusCard, UsersByRoleCard } from './components/OverviewCharts'

function ViewAll({ href }: { href: string }) {
  return <Link href={href} className="text-label font-medium text-brand hover:underline">View all</Link>
}

/** Satellite products lag by up to two weeks; older than that, something has stopped. */
const STALE_DAYS = 14

function DataFreshness({ freshness }: { freshness: AdminOverview['freshness'] }) {
  const { latest_observation: latest, last_ingestion: ingested, latest_forecast_for: forecast } = freshness
  const age = latest ? daysSince(latest) : null
  const facts: [string, string][] = [
    ['Newest satellite data', latest ? formatDay(latest) : '—'],
    ['Last ingestion', ingested ? formatDay(ingested) : '—'],
    ['Newest forecast is for', forecast ? formatDay(forecast) : '—'],
  ]
  return (
    <Panel flush>
      <PanelHeader title="Data freshness" actions={<ViewAll href="/admin/data-quality" />} />
      <PanelBody>
        <p className="flex items-baseline gap-2">
          <span className="gv-numeric text-3xl font-bold leading-none text-content">{age ?? '—'}</span>
          <span className="text-sm text-content-muted">{age === 1 ? 'day' : 'days'} since the newest data</span>
        </p>
        {(age === null || age > STALE_DAYS) && (
          <p role="alert" className="mt-3 rounded border border-sev-high/30 bg-sev-high-soft px-3 py-2 text-caption font-medium text-sev-high">
            {age === null ? 'No satellite data is stored.' : 'The data is out of date. Scores and forecasts describe that day, not today.'}
          </p>
        )}
        <dl className="mt-4 space-y-2 text-sm">
          {facts.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-content-muted">{label}</dt>
              <dd className="gv-numeric text-content">{value}</dd>
            </div>
          ))}
        </dl>
      </PanelBody>
    </Panel>
  )
}

/** Trends wait for their list: counting an empty one would say nothing happened. */
const ready = (list: { loading: boolean; error: string | null }) => !list.loading && !list.error

function AdminDashboard({ data, users }: { data: AdminOverview; users: NonNullable<AdminOverview['users']> }) {
  const { reports, alerts, activity } = data
  const by = reports.by_status
  const router = useRouter()
  const reportList = useReportHistory()
  const alertList = useAlertHistoryList()
  const userList = useAdminUsers(true)
  const accounts = userList.data?.users
  const month = rangeWindow({ kind: '30d' })
  const reported = reportList.rows.map((r) => r.reported_at)
  const raised = alertList.rows.map((a) => a.first_detected)
  const joined = accounts?.map((u) => u.created_at)
  const roles = Object.entries(users.by_role).sort((a, b) => b[1] - a[1]).map(([role, n]) => `${n} ${roleLabel(role).toLowerCase()}`)
  const states = REPORT_STATES.filter((s) => by[s]).map((s) => `${by[s]} ${reportStateLabel(s).toLowerCase()}`)
  const severities = ALERT_SEVERITIES.filter((s) => alerts.by_severity[s]).map((s) => `${alerts.by_severity[s]} ${severityLabel(s).toLowerCase()}`)

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={Users} tone="brand" value={users.total} label="Users" href="/admin/users" hint={roles.join(' · ')}
          trend={joined && weekTrend(joined)} series={joined && countByDay(joined, month)} loading={userList.isLoading} />
        <StatCard icon={ClipboardCheck} tone="watch" value={reports.total} label="Field reports" href="/admin/field-reports" hint={states.join(' · ') || '—'}
          trend={ready(reportList) ? weekTrend(reported, { knownFrom: reportList.knownFrom }) : null}
          series={ready(reportList) ? countByDay(reported, month, reportList.knownFrom) : undefined} loading={reportList.loading} />
        <StatCard icon={Bell} tone={alerts.active > 0 ? 'critical' : 'ok'} value={alerts.active} label="Active alerts" href="/admin/alerts"
          hint={severities.length ? severities.join(' · ') : `None active, ${alerts.past} past`}
          trend={ready(alertList) ? weekTrend(raised, { moreIs: 'bad', knownFrom: alertList.knownFrom }) : null}
          series={ready(alertList) ? countByDay(raised, month, alertList.knownFrom) : undefined} loading={alertList.loading} />
        <StatCard icon={MapPinned} tone="ok" value={data.districts} label="Districts" href="/admin/districts" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <ReportsByStatusCard reports={reportList} onSelect={(state) => router.push(`/admin/field-reports/?status=${state}`)} />
        <AlertsRaisedCard alerts={alertList} />
        <UsersByRoleCard users={users} />
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2"><ActivityTable entries={activity} viewAll /></div>
        <div className="min-w-0 space-y-4">
          <DataFreshness freshness={data.freshness} />
          <Panel flush>
            <PanelHeader title="Needs attention" actions={<ViewAll href="/admin/alerts" />} />
            {alerts.top.length === 0 ? (
              <p className="px-5 py-4 text-sm text-content-muted">No active alerts.</p>
            ) : (
              <ul className="divide-y divide-line-subtle">
                {alerts.top.map((a) => (
                  <li key={a.alert_id}>
                    <Link href={`/admin/alerts?alert=${encodeURIComponent(a.alert_id)}`} className="flex items-center justify-between gap-3 px-5 py-3 text-sm hover:bg-surface-sunken">
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-content">{a.district}</span>
                        <span className="block text-caption text-content-subtle">{hazardLabel(a.hazard)} · {formatDay(a.first_detected)}</span>
                      </span>
                      <SeverityBadge level={a.severity} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
      <OperatorPerformance own={false} />
    </>
  )
}

function AdminHome() {
  const query = useQuery({ queryKey: ['admin', 'overview'], queryFn: adminOverviewApi.overview, staleTime: 30_000 })

  let body: ReactNode
  if (query.isLoading) body = <DashboardSkeleton />
  else if (query.data) body = query.data.users ? <AdminDashboard data={query.data} users={query.data.users} /> : <OperatorDashboard data={query.data} />
  else {
    body = (
      <Panel flush>
        <ErrorState title="Unable to load the dashboard." message={apiErrorMessage(query.error)} onRetry={() => query.refetch()} />
      </Panel>
    )
  }
  return (
    <AdminPage title="Dashboard">
      {body}
    </AdminPage>
  )
}

export default function AdminDashboardPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <AdminHome />
    </ProtectedRoute>
  )
}
