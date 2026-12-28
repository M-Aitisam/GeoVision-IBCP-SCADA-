// packages/dashboard/src/app/admin/alerts/page.tsx
'use client'

// Every alert, with one alert in full beside the table.
//
// The newest 500 alerts are loaded once and filtered here. Filters and
// ?alert=<id> can come from the address, so the bell, search and the district
// panel can link to exactly what they mean. An alert past its validity is
// shown as Expired whatever its stored status says.
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Suspense, useMemo, useState, type ReactNode } from 'react'

import AlertDetails from '@/app/geovision/alerts/components/AlertDetails'
import AlertSubscription from '@/app/geovision/alerts/components/AlertSubscription'
import { isExpired } from '@/app/geovision/alerts/components/AlertCard'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Modal } from '@/components/ui/Dialog'
import { Field, Input, Select } from '@/components/ui/Field'
import SeverityBadge from '@/components/ui/SeverityBadge'
import SortableTable, { TableSkeleton, type Column } from '@/components/ui/SortableTable'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { ALERT_FEED, useAlertHistory, useAlertList, useTransitionAlert } from '@/hooks/useOperations'
import { formatDateTime } from '@/lib/dateRange'
import { canOperate, isSuperAdmin } from '@/lib/roles'
import { ALERT_SEVERITIES, hazardLabel, severityLabel, severityStep } from '@/lib/severity'
import { ALERT_TRANSITIONS, type AlertRecord } from '@/services/api/operationsApi'
import { apiErrorMessage } from '@/utils/axios'
import AdminPage from '../components/AdminPage'
import RecentActivity from '../components/RecentActivity'

const DASH = '—'

const placeOf = (a: AlertRecord) => a.region_name ?? a.district ?? a.region_id
const statusOf = (a: AlertRecord) => (isExpired(a) ? 'expired' : a.status)

/** The three moves offered here, and the workflow state each one leads to. */
const ACTIONS = [
  { label: 'Acknowledge', to: 'ACKNOWLEDGED' },
  { label: 'Escalate', to: 'INVESTIGATING' },
  { label: 'Resolve', to: 'RESOLVED' },
] as const
const canMove = (a: AlertRecord, to: string) => !isExpired(a) && (ALERT_TRANSITIONS[a.status] ?? []).includes(to)

function StatusBadge({ alert }: { alert: AlertRecord }) {
  const status = statusOf(alert)
  const closed = status === 'expired' || status === 'RESOLVED' || status === 'DISMISSED'
  return <Badge tone={closed ? 'neutral' : status === 'active' || status === 'OPEN' ? 'high' : 'watch'}>{severityLabel(status)}</Badge>
}

function useMoveAlert() {
  const transition = useTransitionAlert()
  const toast = useToast()
  const move = async (alert: AlertRecord, to: string) => {
    try {
      await transition.mutateAsync({ alertId: alert.alert_id, toStatus: to })
      toast.success(`Alert is now ${severityLabel(to).toLowerCase()}`, placeOf(alert))
    } catch (error) {
      toast.error('Status change failed', apiErrorMessage(error))
    }
  }
  /** One request each: the server checks every alert's own state. */
  const moveAll = async (alerts: AlertRecord[], to: string) => {
    const failed: string[] = []
    for (const alert of alerts) {
      try {
        await transition.mutateAsync({ alertId: alert.alert_id, toStatus: to })
      } catch (error) {
        failed.push(`${placeOf(alert)}: ${apiErrorMessage(error)}`)
      }
    }
    const n = alerts.length - failed.length
    const done = `${n} alert${n === 1 ? '' : 's'} ${severityLabel(to).toLowerCase()}`
    if (failed.length) toast.error(`${done}, ${failed.length} not changed`, failed.slice(0, 3).join('; '))
    else toast.success(done)
  }
  return { move, moveAll, pending: transition.isPending ? transition.variables : null }
}

function AlertPanel({ alert, operator, canResolve, onFull }: { alert: AlertRecord; operator: boolean; canResolve: boolean; onFull: () => void }) {
  const history = useAlertHistory(alert.alert_id)
  const { move, pending } = useMoveAlert()
  const facts: [string, ReactNode][] = [
    ['District', <Link key="d" href={`/admin/districts?region=${encodeURIComponent(alert.region_id)}`} className="text-brand hover:underline">{placeOf(alert)}</Link>],
    ['Province', alert.province ?? DASH],
    ['Hazard', hazardLabel(alert.hazard)],
    ['Status', <StatusBadge key="s" alert={alert} />],
    ['Score', alert.score !== null ? Math.round(alert.score) : DASH],
    ['Confidence', alert.confidence !== null ? `${Math.round(alert.confidence * 100)}%` : DASH],
    ['Created', formatDateTime(alert.created_at)],
    ['Expires', alert.expires_at ? formatDateTime(alert.expires_at) : DASH],
  ]
  const open = ACTIONS.some((a) => canMove(alert, a.to))
  return (
    <Panel flush>
      <PanelHeader
        title={placeOf(alert)}
        subtitle={alert.alert_id}
        actions={<button type="button" onClick={onFull} className="text-label font-medium text-brand hover:underline">View full</button>}
      />
      <PanelBody className="space-y-4 text-sm">
        <SeverityBadge level={alert.severity} />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
          {facts.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-caption text-content-subtle">{label}</dt>
              <dd className="break-words text-content">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-content-muted">{alert.reason ?? DASH}</p>

        {operator && (
          <div className="border-t border-line-subtle pt-4">
            <div className="flex flex-wrap gap-2">
              {ACTIONS.filter((a) => a.to !== 'RESOLVED' || canResolve).map((a) => (
                <Button
                  key={a.to}
                  size="sm"
                  variant={a.to === 'ACKNOWLEDGED' ? 'primary' : 'secondary'}
                  disabled={!canMove(alert, a.to) || pending !== null}
                  loading={pending?.toStatus === a.to}
                  onClick={() => void move(alert, a.to)}
                >
                  {a.label}
                </Button>
              ))}
            </div>
            {!open && <p className="mt-2 text-caption text-content-subtle">This alert is {severityLabel(statusOf(alert)).toLowerCase()}, so it cannot be changed.</p>}
            {open && !canResolve && <p className="mt-2 text-caption text-content-subtle">A super admin resolves it.</p>}
            {canResolve && canMove(alert, 'ACKNOWLEDGED') && <p className="mt-2 text-caption text-content-subtle">Acknowledge or escalate before resolving.</p>}
          </div>
        )}

        <section className="border-t border-line-subtle pt-4">
          <h3 className="mb-2 text-sm font-semibold text-content">Audit trail</h3>
          {history.isLoading ? (
            <PanelLoading rows={2} />
          ) : history.isError ? (
            <ErrorState message={apiErrorMessage(history.error)} onRetry={() => history.refetch()} />
          ) : (history.data?.history.length ?? 0) === 0 ? (
            <p className="text-content-muted">{DASH}</p>
          ) : (
            <ol className="max-h-56 space-y-2 overflow-y-auto">
              {history.data!.history.map((h, i) => (
                <li key={`${h.occurred_at}-${i}`}>
                  <span className="text-content">
                    {h.from_status ? `${severityLabel(h.from_status)} → ` : ''}{severityLabel(h.to_status)}
                  </span>
                  <span className="block text-caption text-content-subtle">
                    {formatDateTime(h.occurred_at)} · {h.actor ?? 'system'}{h.note ? ` · ${h.note}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </PanelBody>
    </Panel>
  )
}

function Alerts() {
  const { user } = useAuth()
  const operator = canOperate(user?.role)
  const params = useSearchParams()
  const alerts = useAlertList(ALERT_FEED)
  const { move, moveAll, pending } = useMoveAlert()
  const [selectedId, setSelectedId] = useState(params.get('alert'))
  const [full, setFull] = useState<AlertRecord | null>(null)
  const [notify, setNotify] = useState(false)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [bulk, setBulk] = useState(false)
  const [filters, setFilters] = useState({
    severity: (params.get('severity') ?? '').toUpperCase(),
    status: params.get('status') ?? '',
    hazard: params.get('hazard') ?? '',
    district: '',
  })
  const set = (patch: Partial<typeof filters>) => setFilters((f) => ({ ...f, ...patch }))

  const all = useMemo(() => alerts.data?.alerts ?? [], [alerts.data])
  const statuses = useMemo(() => Array.from(new Set([...all.map(statusOf), filters.status].filter(Boolean))).sort(), [all, filters.status])
  const hazards = useMemo(() => Array.from(new Set([...all.map((a) => a.hazard), filters.hazard].filter(Boolean))).sort(), [all, filters.hazard])
  const rows = useMemo(() => {
    const needle = filters.district.trim().toLowerCase()
    return all.filter(
      (a) =>
        (!filters.severity || a.severity === filters.severity) &&
        (!filters.status || filters.status === 'all' || statusOf(a) === filters.status) &&
        (!filters.hazard || a.hazard === filters.hazard) &&
        (!needle || placeOf(a).toLowerCase().includes(needle))
    )
  }, [all, filters])
  async function acknowledgeAll(chosen: AlertRecord[]) {
    setBulk(true)
    await moveAll(chosen, 'ACKNOWLEDGED')
    setBulk(false)
    setPicked(new Set())
  }
  const selected = all.find((a) => a.alert_id === selectedId) ?? rows[0]

  const columns: Column<AlertRecord>[] = [
    { key: 'district', header: 'District', sortValue: placeOf, render: (a) => (
      <>
        <button type="button" onClick={() => setSelectedId(a.alert_id)} className="text-left font-medium hover:text-brand hover:underline">{placeOf(a)}</button>
        <span title={a.alert_id} className="block max-w-[11rem] truncate text-caption text-content-muted">{a.alert_id}</span>
      </>
    ) },
    { key: 'id', header: 'Alert ID', csvOnly: true, render: () => null, sortValue: (a) => a.alert_id },
    { key: 'hazard', header: 'Hazard', className: 'whitespace-nowrap', render: (a) => hazardLabel(a.hazard), sortValue: (a) => a.hazard },
    { key: 'severity', header: 'Severity', render: (a) => <SeverityBadge level={a.severity} />, sortValue: (a) => severityStep(a.severity), csv: (a) => severityLabel(a.severity) },
    { key: 'status', header: 'Status', render: (a) => <StatusBadge alert={a} />, sortValue: statusOf },
    { key: 'created', header: 'Created', className: 'whitespace-nowrap', render: (a) => (a.created_at ? formatDateTime(a.created_at) : DASH), sortValue: (a) => a.created_at },
    {
      key: 'actions',
      header: 'Actions',
      render: (a) =>
        operator && canMove(a, 'ACKNOWLEDGED') ? (
          <Button size="sm" variant="secondary" disabled={pending !== null} loading={pending?.alertId === a.alert_id} onClick={() => void move(a, 'ACKNOWLEDGED')}>
            Acknowledge
          </Button>
        ) : (
          <Button size="sm" variant="secondary" onClick={() => setSelectedId(a.alert_id)}>View</Button>
        ),
    },
  ]

  let body: ReactNode
  if (alerts.isLoading) body = <Panel flush><TableSkeleton columns={6} /></Panel>
  else if (alerts.isError) {
    body = <Panel flush><ErrorState title="Unable to load alerts." message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} /></Panel>
  } else if (all.length === 0) {
    body = <Panel flush><EmptyState title="No alerts yet" description="Alerts appear here when the system raises one." /></Panel>
  } else {
    body = (
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Panel flush>
          <div className="grid gap-3 border-b border-line-subtle px-5 py-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Severity">
              {({ id }) => (
                <Select id={id} value={filters.severity} onChange={(e) => set({ severity: e.target.value })}>
                  <option value="">Any severity</option>
                  {ALERT_SEVERITIES.map((s) => <option key={s} value={s}>{severityLabel(s)}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Status">
              {({ id }) => (
                <Select id={id} value={filters.status === 'all' ? '' : filters.status} onChange={(e) => set({ status: e.target.value })}>
                  <option value="">Any status</option>
                  {statuses.filter((s) => s !== 'all').map((s) => <option key={s} value={s}>{severityLabel(s)}</option>)}
                </Select>
              )}
            </Field>
            <Field label="District">
              {({ id }) => <Input id={id} type="search" value={filters.district} placeholder="Search by name" onChange={(e) => set({ district: e.target.value })} />}
            </Field>
            <Field label="Hazard">
              {({ id }) => (
                <Select id={id} value={filters.hazard} onChange={(e) => set({ hazard: e.target.value })}>
                  <option value="">Any hazard</option>
                  {hazards.map((h) => <option key={h} value={h}>{hazardLabel(h)}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <SortableTable
            key={JSON.stringify(filters)}
            rows={rows}
            columns={columns}
            rowKey={(a) => a.alert_id}
            selectedKey={selected?.alert_id}
            onRowClick={(a) => setSelectedId(a.alert_id)}
            csvName="alerts"
            selection={operator ? { selected: picked, onChange: setPicked, labelFor: (a) => `alert ${a.alert_id}`, canSelect: (a) => canMove(a, 'ACKNOWLEDGED') } : undefined}
            bulkActions={(chosen) => (
              <Button size="sm" loading={bulk} onClick={() => void acknowledgeAll(chosen)}>Acknowledge {chosen.length}</Button>
            )}
            caption="Alerts"
            empty={<EmptyState title="No alert matches" description="Change or clear the filters above." />}
          />
        </Panel>
        {selected && <AlertPanel key={selected.alert_id} alert={selected} operator={operator} canResolve={isSuperAdmin(user?.role)} onFull={() => setFull(selected)} />}
      </div>
    )
  }

  const live = all.filter((a) => a.status === 'active' && !isExpired(a)).length
  return (
    <AdminPage
      title="Alerts"
      description={alerts.data ? `${live} active of ${all.length}` : undefined}
      actions={
        <>
          <Button variant="secondary" onClick={() => setNotify(true)}>Notify me</Button>
          {operator && <Link href="/admin/alerts/settings" className="text-label font-medium text-brand hover:underline">Alert settings</Link>}
        </>
      }
    >
      <OperatorScopeBanner what="alerts" />
      {body}
      <RecentActivity />
      <Modal open={notify} onOpenChange={setNotify} title="Alert notifications">
        <AlertSubscription />
      </Modal>
      {full && <AlertDetails alert={full} canOperate={operator} onClose={() => setFull(null)} />}
    </AdminPage>
  )
}

export default function AlertsPage() {
  return (
    <ProtectedRoute>
      <Suspense fallback={null}>
        <Alerts />
      </Suspense>
    </ProtectedRoute>
  )
}
