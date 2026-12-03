// packages/dashboard/src/app/admin/page.tsx
'use client'

// F7 — administration overview.
//
// Every figure here is read from an endpoint and shown only if that endpoint
// returned it. Nothing is a placeholder, and a metric the caller's role cannot
// read says so rather than showing a zero.
//
// Operators and admins both reach this page. User counts and audit activity need
// admin (the server requires it on /auth/users and /intelligence/audit-logs), so
// those cards are role-aware rather than hidden — an operator seeing "requires
// the admin role" learns more than an operator seeing nothing.
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import {
  useAdminUsers,
  useAlertList,
  useAuditLogs,
  useDatasetRegistry,
  useModelInfo,
  usePipelineRuns,
} from '@/hooks/useOperations'
import { formatDay, formatDateTime } from '@/lib/dateRange'
import { isAdmin } from '@/lib/roles'
import { ALERT_SEVERITIES, severityLabel } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'
import AdminNav from './components/AdminNav'
import OperationsPanel from './components/OperationsPanel'

function AdminOverview() {
  const { user } = useAuth()
  const admin = isAdmin(user?.role)

  const users = useAdminUsers(admin)
  const alerts = useAlertList({ status: 'active', limit: 1 })
  const registry = useDatasetRegistry()
  const model = useModelInfo(true)
  const pipeline = usePipelineRuns(1)
  const audit = useAuditLogs({ limit: 6 }, admin)

  const datasets = registry.data?.datasets ?? []
  const degraded = datasets.filter(
    (d) => d.freshness_state && d.freshness_state.toUpperCase() !== 'FRESH'
  )
  const failing = datasets.filter((d) => (d.failure_count ?? 0) > 0)
  const lastRun = pipeline.data?.runs?.[0]

  const activeAlerts = alerts.data
    ? Object.values(alerts.data.active_by_severity).reduce((sum, n) => sum + n, 0)
    : null

  return (
    <AppShell title="Administration">
      <PageBody>
        <AdminNav role={user?.role} />

        <Panel flush>
          <PanelHeader
            title="System at a glance"
            subtitle="Live counts from the accounts, alert, registry and pipeline endpoints"
          />
          <PanelBody>
            <div className="gv-stagger grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-6">
              <Metric
                label="Accounts"
                value={admin ? users.data?.count ?? null : null}
                hint={admin ? undefined : 'Requires the admin role'}
              />
              <Metric
                label="Active accounts"
                value={
                  admin && users.data
                    ? users.data.users.filter((u) => u.is_active).length
                    : null
                }
                hint={admin ? undefined : 'Requires the admin role'}
              />
              <Metric label="Active alerts" value={activeAlerts} />
              <Metric label="Datasets" value={datasets.length || null} />
              {/* More degraded datasets is worse, so the delta arrow must not
                  read a rise as an improvement. */}
              <Metric
                label="Degraded datasets"
                value={registry.data ? degraded.length : null}
                higherIsBetter={false}
                hint={
                  registry.data && degraded.length > 0
                    ? degraded.map((d) => d.dataset_id).join(', ')
                    : undefined
                }
              />
              <Metric
                label="Ingestion failures"
                value={
                  registry.data
                    ? failing.reduce((sum, d) => sum + (d.failure_count ?? 0), 0)
                    : null
                }
                higherIsBetter={false}
              />
            </div>
            {registry.isError && (
              <p className="mt-3 text-caption text-sev-critical">
                Dataset registry unavailable: {apiErrorMessage(registry.error)}
              </p>
            )}
          </PanelBody>
        </Panel>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel flush>
            <PanelHeader title="Active alerts by severity" subtitle="GET /intelligence/alerts" />
            <PanelBody>
              {alerts.isLoading ? (
                <PanelLoading rows={2} />
              ) : alerts.isError ? (
                <ErrorState
                  message={apiErrorMessage(alerts.error)}
                  onRetry={() => alerts.refetch()}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  {ALERT_SEVERITIES.map((s) => (
                    <span key={s} className="inline-flex items-center gap-1.5">
                      <SeverityBadge level={s} />
                      <span className="gv-numeric text-sm font-semibold text-content">
                        {alerts.data?.active_by_severity[s] ?? 0}
                      </span>
                    </span>
                  ))}
                  <Link
                    href="/geovision/alerts"
                    className="ml-auto inline-flex items-center gap-1 text-caption text-brand hover:underline"
                  >
                    Alert Center <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              )}
            </PanelBody>
          </Panel>

          <Panel flush>
            <PanelHeader title="Last analytics cycle" subtitle="GET /intelligence/pipeline" />
            <PanelBody>
              {pipeline.isLoading ? (
                <PanelLoading rows={2} />
              ) : pipeline.isError ? (
                <ErrorState
                  message={apiErrorMessage(pipeline.error)}
                  onRetry={() => pipeline.refetch()}
                />
              ) : !lastRun ? (
                <p className="text-caption text-content-muted">
                  No analytics cycle has been recorded yet. Run one from Operations below.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-sm text-content">
                    <span className="font-semibold">{lastRun.status}</span> ·{' '}
                    <span className="gv-numeric text-caption text-content-muted">
                      {lastRun.run_id}
                    </span>
                  </p>
                  <p className="text-caption text-content-muted">
                    {lastRun.stages.filter((s) => s.status === 'success').length} of{' '}
                    {lastRun.stages.length} stages succeeded
                    {lastRun.stages.some((s) => s.status === 'failed')
                      ? `; failed: ${lastRun.stages
                          .filter((s) => s.status === 'failed')
                          .map((s) => s.stage)
                          .join(', ')}`
                      : ''}
                    .
                  </p>
                  <Link
                    href="/admin/data-quality"
                    className="inline-flex items-center gap-1 text-caption text-brand hover:underline"
                  >
                    Data quality <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              )}
            </PanelBody>
          </Panel>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Panel flush>
            <PanelHeader title="Drought prediction model" subtitle="GET /ml/model/info" />
            <PanelBody>
              {model.isLoading ? (
                <PanelLoading rows={2} />
              ) : model.data?.model ? (
                <div className="space-y-2">
                  <dl className="grid grid-cols-3 gap-2 text-caption">
                    <div>
                      <dt className="text-micro uppercase tracking-wider text-content-subtle">
                        Version
                      </dt>
                      <dd className="gv-numeric text-sm font-semibold text-content">
                        {model.data.model.version ?? '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-micro uppercase tracking-wider text-content-subtle">
                        Trained
                      </dt>
                      <dd className="text-sm font-semibold text-content">
                        {formatDay(model.data.model.trained_at)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-micro uppercase tracking-wider text-content-subtle">
                        F1 (macro)
                      </dt>
                      <dd className="gv-numeric text-sm font-semibold text-content">
                        {model.data.model.f1_score?.toFixed(3) ?? '—'}
                      </dd>
                    </div>
                  </dl>
                  <Link
                    href="/admin/model-performance"
                    className="inline-flex items-center gap-1 text-caption text-brand hover:underline"
                  >
                    Model performance <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              ) : (
                <p className="flex items-center gap-2 text-caption text-content-muted">
                  <SeverityBadge level={null} label="No model" />{' '}
                  {model.data?.detail ?? 'No trained model is available.'}
                </p>
              )}
            </PanelBody>
          </Panel>

          <Panel flush>
            <PanelHeader title="Recent activity" subtitle="GET /intelligence/audit-logs" />
            <PanelBody>
              {!admin ? (
                <p className="text-caption text-content-subtle">
                  The audit log requires the admin role. Your role is {user?.role}.
                </p>
              ) : audit.isLoading ? (
                <PanelLoading rows={3} />
              ) : audit.isError ? (
                <ErrorState
                  message={apiErrorMessage(audit.error)}
                  onRetry={() => audit.refetch()}
                />
              ) : (audit.data?.entries.length ?? 0) === 0 ? (
                <p className="text-caption text-content-muted">
                  No actions recorded yet. Entries appear here when an operator acknowledges an
                  alert, runs a cycle, reviews a field report or changes a role.
                </p>
              ) : (
                <div className="space-y-2">
                  <ul className="space-y-1.5">
                    {audit.data!.entries.map((e) => (
                      <li key={e.id} className="text-caption">
                        <span className="font-medium text-content">{e.action}</span>{' '}
                        <span className="text-content-muted">
                          by {e.actor ?? 'system'} · {formatDateTime(e.occurred_at)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <Link
                    href="/admin/audit-logs"
                    className="inline-flex items-center gap-1 text-caption text-brand hover:underline"
                  >
                    All audit logs <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                </div>
              )}
            </PanelBody>
          </Panel>
        </div>

        <OperationsPanel admin={admin} />

        <p className="text-caption text-content-subtle">
          Alert thresholds are code constants in the backend and cannot be edited here. See{' '}
          <Link href="/admin/alerts" className="text-brand hover:underline">
            Alert config
          </Link>
          .
        </p>
      </PageBody>
    </AppShell>
  )
}

export default function AdminPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <AdminOverview />
    </ProtectedRoute>
  )
}
