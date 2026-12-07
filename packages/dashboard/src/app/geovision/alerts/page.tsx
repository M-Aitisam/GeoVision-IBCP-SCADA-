// packages/dashboard/src/app/geovision/alerts/page.tsx
'use client'

// F3 — Alert Center.
//
// Feed of alerts raised by the backend alert engine (GET /intelligence/alerts),
// with the filters that endpoint supports, "load more" via its `limit`
// parameter (max 500), acknowledgement, lifecycle transitions and history.
//
// Filters seed from the query string (?severity=, ?hazard=, ?status=) so another
// screen can link here already narrowed — the risk index links in by hazard, and
// a link pasted into a handover note reopens the same view. Only the initial
// state is read: after that the selects own it, so changing a filter does not
// fight the URL.
import { BellRing } from 'lucide-react'
import { Suspense, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useAlertList } from '@/hooks/useOperations'
import { canOperate } from '@/lib/roles'
import { ALERT_SEVERITIES } from '@/lib/severity'
import type { AlertRecord } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import HazardCoverage from '@/components/intelligence/HazardCoverage'
import AlertCard, { isExpired } from './components/AlertCard'
import AlertDetails from './components/AlertDetails'
import AlertFilters, { DEFAULT_ALERT_FILTERS, type AlertFilterState } from './components/AlertFilters'
import AlertSubscription from './components/AlertSubscription'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'

const PAGE = 50
const MAX = 500 // backend limit ceiling

function AlertCenter() {
  const { user } = useAuth()
  const params = useSearchParams()
  const [filters, setFilters] = useState<AlertFilterState>(() => ({
    status: params.get('status') ?? DEFAULT_ALERT_FILTERS.status,
    // Upper-cased because the engine's vocabulary is upper-case and a link
    // written as ?severity=critical should still work.
    severity: (params.get('severity') ?? '').toUpperCase(),
    hazard: params.get('hazard') ?? '',
  }))
  const [limit, setLimit] = useState(PAGE)
  const [openAlert, setOpenAlert] = useState<AlertRecord | null>(null)
  const operator = canOperate(user?.role)

  const alerts = useAlertList({
    status: filters.status,
    severity: filters.severity || null,
    hazard: filters.hazard || null,
    limit,
  })

  const list = alerts.data?.alerts ?? []

  // ?alert=<id> (from the intelligence drawer, search or a shared link) opens
  // that alert's details once it is in the loaded feed. Once only, so closing
  // the dialog is not undone by the next refetch.
  const requestedAlert = useRef(params.get('alert'))
  useEffect(() => {
    if (!requestedAlert.current || !alerts.data) return
    const match = alerts.data.alerts.find((a) => a.alert_id === requestedAlert.current)
    if (match) setOpenAlert(match)
    requestedAlert.current = null
  }, [alerts.data])
  // A full page means there may be more; fewer means we have them all.
  const mayHaveMore = list.length >= limit && limit < MAX

  return (
    <AppShell title="Alert Center">
      <PageBody>
        <OperatorScopeBanner what="alerts" />
        {alerts.data?.disclaimer && (
          <p role="note" className="rounded border border-line bg-surface-sunken px-3 py-2 text-caption text-content-muted">
            {alerts.data.disclaimer}
          </p>
        )}

        <Panel flush>
          <PanelHeader
            title="Alert coverage by hazard"
            subtitle="Alerts can only be raised for hazards the latest analytics cycle could score"
          />
          <PanelBody>
            <HazardCoverage compact />
          </PanelBody>
        </Panel>

        <Panel flush>
          <PanelHeader
            title="Active alerts by severity"
            subtitle="Counts across all active alerts, independent of the filters below"
          />
          <PanelBody className="flex flex-wrap gap-2">
            {ALERT_SEVERITIES.map((s) => (
              <span key={s} className="inline-flex items-center gap-1.5">
                <SeverityBadge level={s} />
                <span className="gv-numeric text-sm font-semibold text-content">
                  {alerts.data ? (alerts.data.active_by_severity[s] ?? 0) : '—'}
                </span>
              </span>
            ))}
          </PanelBody>
        </Panel>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="space-y-3">
            <Panel>
              <AlertFilters
                value={filters}
                onChange={(next) => {
                  setFilters(next)
                  setLimit(PAGE)
                }}
              />
              {!operator && (
                <p className="mt-3 text-caption text-content-subtle">
                  Acknowledging and changing alert status requires the operator or admin role. Your role is{' '}
                  {user?.role ?? 'unknown'}.
                </p>
              )}
            </Panel>

            {alerts.isLoading ? (
              <Panel flush>
                <PanelLoading rows={5} />
              </Panel>
            ) : alerts.isError ? (
              <Panel flush>
                <ErrorState
                  title="Unable to load alerts."
                  message={apiErrorMessage(alerts.error)}
                  onRetry={() => alerts.refetch()}
                />
              </Panel>
            ) : list.length === 0 ? (
              <Panel flush>
                <EmptyState
                  icon={<BellRing className="h-6 w-6" aria-hidden="true" />}
                  title="No alerts match these filters."
                  description={
                    filters.status === 'active'
                      ? 'The alert engine has raised no active alerts. Alerts are raised only when a hazard level persists across cycles, and districts with insufficient data never raise one.'
                      : 'Try a different status, severity or alert type.'
                  }
                />
              </Panel>
            ) : (
              <>
                <p className="text-caption text-content-subtle" aria-live="polite">
                  Showing {list.length} alert{list.length === 1 ? '' : 's'}
                  {alerts.isFetching ? ' · refreshing…' : ''}
                </p>
                {list.every((a) => isExpired(a) || a.status !== 'active') && (
                  <p role="note" className="rounded border border-line bg-surface-sunken px-3 py-2 text-caption text-content-muted">
                    None of these alerts is currently live. They are the most recent alerts the engine raised, shown
                    for reference; a new alert appears here once newer satellite data is processed.
                  </p>
                )}
                <ul className="space-y-2">
                  {list.map((alert) => (
                    <li key={alert.alert_id}>
                      <AlertCard alert={alert} canOperate={operator} onOpen={() => setOpenAlert(alert)} />
                    </li>
                  ))}
                </ul>
                {mayHaveMore && (
                  <div className="flex justify-center">
                    <Button
                      variant="secondary"
                      loading={alerts.isFetching}
                      onClick={() => setLimit((l) => Math.min(MAX, l + PAGE))}
                    >
                      Load more
                    </Button>
                  </div>
                )}
                {list.length >= MAX && (
                  <p className="text-center text-caption text-content-subtle">
                    Showing the newest {MAX}, the most the API returns in one request. Narrow the filters to see older alerts.
                  </p>
                )}
              </>
            )}
          </div>

          <AlertSubscription />
        </div>
      </PageBody>

      {openAlert && (
        <AlertDetails alert={openAlert} canOperate={operator} onClose={() => setOpenAlert(null)} />
      )}
    </AppShell>
  )
}

export default function AlertsPage() {
  return (
    <ProtectedRoute>
      {/* useSearchParams needs a Suspense boundary in a static export. */}
      <Suspense fallback={null}>
        <AlertCenter />
      </Suspense>
    </ProtectedRoute>
  )
}
