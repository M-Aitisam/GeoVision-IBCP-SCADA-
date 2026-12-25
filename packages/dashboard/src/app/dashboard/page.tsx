'use client'

// Home: the first screen after sign-in.
//
// Answers three questions and nothing more: how many districts are in
// trouble, where they are, and what needs a decision. Every figure is counted
// from rows the API returned (drought levels, active alerts, field reports);
// nothing is shown that the backend did not send.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, type ReactNode } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  Map as MapIcon,
} from 'lucide-react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import Button from '@/components/ui/Button'
import StatCard from '@/components/ui/StatCard'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useHazards } from '@/hooks/useGeovision'
import { useAlertList } from '@/hooks/useOperations'
import { useMyPages } from '@/hooks/usePagePermissions'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { formatDate } from '@/lib/officer'
import { pageAllowed } from '@/lib/pagePermissions'
import { canOperate } from '@/lib/roles'
import { hasReportQueue, incidentReviewHref, queuesFor } from '@/lib/reportWorkflow'
import {
  ALERT_SEVERITIES,
  hazardLabel,
  severityColour,
} from '@/lib/severity'
import { fieldApi, type HazardRegion } from '@/services/api/geovisionApi'
import type { OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const URGENT = new Set(['SEVERE', 'EXTREME'])
const WATCH = new Set(['WATCH', 'MODERATE'])
const SEVERITY_RANK: Record<string, number> = Object.fromEntries(
  ALERT_SEVERITIES.map((s, i) => [s, ALERT_SEVERITIES.length - i])
)

function districtName(r: HazardRegion): string {
  return r.name || r.district || r.region_id
}

/** A white rounded card with an optional header row. */
function Card({
  title,
  action,
  children,
  className,
}: {
  title?: string
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn('overflow-hidden rounded-lg border border-line bg-surface shadow-sm', className)}>
      {title && (
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-4">
          <h2 className="text-base font-semibold text-content">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

function ViewAll({ href, children = 'View all' }: { href: string; children?: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-1 text-label font-medium text-brand hover:underline"
    >
      {children}
      <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  )
}

function HomeContent() {
  const { user } = useAuth()
  const drought = useHazards('drought')
  const alerts = useAlertList({ status: 'active', limit: 500 })

  const showReports = hasReportQueue(user?.role)
  const queue = queuesFor(user?.role)[0]
  const reports = useQuery({
    queryKey: ['admin', 'field-reports', queue.states.join(',')],
    queryFn: () => fieldApi.list({ status: queue.states.join(','), limit: 200 }),
    staleTime: 30_000,
    enabled: showReports,
  })

  const rows = useMemo(() => drought.data?.regions ?? [], [drought.data])
  const scored = rows.filter((r) => r.score !== null)
  const urgent = scored.filter((r) => URGENT.has(String(r.level)))
  const watch = scored.filter((r) => WATCH.has(String(r.level)))
  const normal = scored.filter((r) => String(r.level) === 'NORMAL')
  const attention = [...urgent, ...watch]
    .sort((a, b) => (b.score as number) - (a.score as number))
    .slice(0, 6)

  const activeAlerts = alerts.data?.alerts ?? []
  const latestAlerts = [...activeAlerts]
    .sort(
      (a, b) =>
        (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
        (b.first_detected ?? '').localeCompare(a.first_detected ?? '')
    )
    .slice(0, 4)
  const reportRows = ((reports.data?.reports ?? []) as OfficerReport[]).slice(0, 4)

  const loadingCounts = drought.isLoading
  const n = (list: unknown[]) => (loadingCounts ? '…' : list.length.toLocaleString('en-US'))

  return (
    <AppShell title="Home">
      <PageBody className="space-y-6">
        <OperatorScopeBanner what="drought levels and alerts" />

        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-display-sm font-bold tracking-tight text-content">Home</h2>
            {drought.data?.reference_date && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-caption font-medium text-brand">
                <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                Latest data: {formatDay(drought.data.reference_date)}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/geovision">
              <Button>
                <MapIcon className="h-4 w-4" aria-hidden="true" />
                Open map
              </Button>
            </Link>
            <Link href="/admin/alerts">
              <Button variant="secondary">
                <Bell className="h-4 w-4" aria-hidden="true" />
                Alerts
              </Button>
            </Link>
          </div>
        </div>

        {/* Summary */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            icon={AlertTriangle}
            tone="critical"
            value={n(urgent)}
            label="Need urgent attention"
            hint="Severe or extreme drought"
            href="/admin/districts"
          />
          <StatCard
            icon={Eye}
            tone="watch"
            value={n(watch)}
            label="Keep an eye on"
            hint="Early signs or moderate drought"
            href="/admin/districts"
          />
          <StatCard
            icon={CheckCircle2}
            tone="ok"
            value={n(normal)}
            label="Normal"
            hint="No drought"
            href="/geovision"
          />
          <StatCard
            icon={Bell}
            tone="brand"
            value={alerts.isLoading ? '…' : activeAlerts.length.toLocaleString('en-US')}
            label="Open alerts"
            hint="Waiting for action"
            href="/admin/alerts"
          />
        </div>

        {/* The districts needing attention */}
        <div>
          <Card
            title="Needs attention"
            action={<ViewAll href="/admin/districts">All districts</ViewAll>}
          >
            {drought.isLoading ? (
              <PanelLoading rows={6} />
            ) : drought.isError ? (
              <ErrorState message={apiErrorMessage(drought.error)} onRetry={() => drought.refetch()} />
            ) : attention.length === 0 ? (
              <EmptyState title="All clear" description="No district shows signs of drought in the latest data." />
            ) : (
              <ul className="px-3 pb-3">
                {attention.map((r) => (
                  <li key={r.region_id}>
                    <Link
                      href={`/geovision?region=${encodeURIComponent(r.region_id)}`}
                      className="flex items-center gap-3 rounded px-2 py-2.5 transition-colors hover:bg-surface-sunken"
                    >
                      <span
                        aria-hidden="true"
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: severityColour(String(r.level)) }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-content">{districtName(r)}</span>
                        {r.province && <span className="block truncate text-caption text-content-subtle">{r.province}</span>}
                      </span>
                      <SeverityBadge level={String(r.level)} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* Alerts and field reports */}
        <div className={cn('grid grid-cols-1 gap-6', showReports && 'lg:grid-cols-2')}>
          <Card title="Latest alerts" action={<ViewAll href="/admin/alerts" />}>
            {alerts.isLoading ? (
              <PanelLoading rows={4} />
            ) : alerts.isError ? (
              <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
            ) : latestAlerts.length === 0 ? (
              <EmptyState title="No open alerts" description="Nothing is waiting for a decision." />
            ) : (
              <ul className="divide-y divide-line-subtle px-5 pb-2">
                {latestAlerts.map((a) => (
                  <li key={a.alert_id} className="flex items-center gap-3 py-3">
                    <Bell className="h-4 w-4 shrink-0 text-content-subtle" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-content">
                        {a.region_name || a.district || a.region_id}
                      </span>
                      <span className="block truncate text-caption text-content-subtle">
                        {hazardLabel(a.hazard)} · since {formatDay(a.first_detected)}
                      </span>
                    </span>
                    <SeverityBadge level={a.severity} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {showReports && (
            <Card title="Reports waiting for review" action={<ViewAll href="/admin/field-reports">Review</ViewAll>}>
              {reports.isLoading ? (
                <PanelLoading rows={4} />
              ) : reports.isError ? (
                <ErrorState message={apiErrorMessage(reports.error)} onRetry={() => reports.refetch()} />
              ) : reportRows.length === 0 ? (
                <EmptyState title="Nothing to review" description="No field report is waiting for you." />
              ) : (
                <ul className="divide-y divide-line-subtle px-5 pb-2">
                  {reportRows.map((r) => (
                    <li key={r.report_id}>
                      <Link
                        href={incidentReviewHref(r.report_id)}
                        className="flex items-center gap-3 py-3 hover:opacity-80"
                      >
                        <ClipboardCheck className="h-4 w-4 shrink-0 text-content-subtle" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-content">
                            {r.title || r.observation.slice(0, 60)}
                          </span>
                          <span className="block truncate text-caption text-content-subtle">
                            {r.reported_by} · {formatDate(r.reported_at, true)}
                          </span>
                        </span>
                        <ArrowRight className="h-4 w-4 shrink-0 text-content-subtle" aria-hidden="true" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </div>
      </PageBody>
    </AppShell>
  )
}

/** Administrators and operators have one dashboard, /admin; this one is for read-only roles. */
function HomeOrAdmin() {
  const { user } = useAuth()
  const { keys } = useMyPages()
  const router = useRouter()
  const toAdmin = canOperate(user?.role) && pageAllowed(user?.role, 'admin.overview', keys)
  useEffect(() => {
    if (toAdmin) router.replace('/admin')
  }, [toAdmin, router])
  return toAdmin ? null : <HomeContent />
}

export default function DashboardPage() {
  return (
    <ProtectedRoute>
      <HomeOrAdmin />
    </ProtectedRoute>
  )
}
