// packages/dashboard/src/app/admin/field-reports/page.tsx
'use client'

// Every field report the reviewer may see, in one filterable table.
//
// An administrator opens on all reports; an operator opens on the ones waiting
// for them. The filters live in the address (?status=&severity=...), and run in
// the browser over the newest 500 reports. A row opens
// the report, with the decisions the server allows (services/report_workflow.py).
import { useMemo, useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { Camera, Download, FileText } from 'lucide-react'

import AdminPage from '@/app/admin/components/AdminPage'
import { ReportStatus } from '@/components/officer/parts'
import OperatorScopeBanner from '@/components/shared/OperatorScopeBanner'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import { Modal } from '@/components/ui/Dialog'
import FilterBar from '@/components/ui/FilterBar'
import SortableTable, { type Column } from '@/components/ui/SortableTable'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useDebounce } from '@/hooks/useDebounce'
import { formatDate, levelTone } from '@/lib/officer'
import { downloadReportsCsv } from '@/lib/reportExport'
import { ALL_REPORTS, canDecide, filterReports, NEEDS_TRIAGE, REPORT_STATES, reportStateLabel, UNASSIGNED } from '@/lib/reportWorkflow'
import { isAdmin } from '@/lib/roles'
import { useUrlState } from '@/lib/urlState'
import { fieldApi } from '@/services/api/geovisionApi'
import { CATEGORY_LABEL, type OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import BulkDecision, { BULK_LIMIT } from './components/BulkDecision'
import ReportReview from './components/ReportReview'

const LIMIT = 500
const NO_FILTERS = { q: '', status: '', severity: '', category: '', district: '', assigned: '' }
const SEVERITIES = ['critical', 'high', 'moderate', 'low']

const districtOf = (r: OfficerReport) => r.district ?? r.region_id

const columnsFor = (
  open: (reportId: string) => void,
  picked: ReadonlySet<string>,
  toggle: (reportId: string) => void,
  admin: boolean
): Column<OfficerReport>[] => [
  {
    key: 'pick',
    header: '',
    className: 'w-10',
    render: (r) =>
      canDecide(r, admin) && (
        <input type="checkbox" className="h-4 w-4 accent-brand" aria-label={`Select ${r.report_id}`} checked={picked.has(r.report_id)} onChange={() => toggle(r.report_id)} />
      ),
  },
  { key: 'id', header: 'Report ID', render: (r) => <span className="gv-numeric whitespace-nowrap text-caption text-content-muted">{r.report_id}</span>, sortValue: (r) => r.report_id },
  {
    key: 'title',
    header: 'Title',
    render: (r) => (
      <button type="button" onClick={() => open(r.report_id)} className="text-left font-medium text-brand hover:underline">
        {r.title || r.observation.slice(0, 60)}
        {(r.photo_count ?? 0) > 0 && (
          <span className="ml-2 inline-flex items-center gap-1 align-middle text-caption font-normal text-content-subtle">
            <Camera className="h-3.5 w-3.5" aria-label="Photos" /> {r.photo_count}
          </span>
        )}
        {(r.document_count ?? 0) > 0 && (
          <span className="ml-2 inline-flex items-center gap-1 align-middle text-caption font-normal text-content-subtle">
            <FileText className="h-3.5 w-3.5" aria-label="Documents" /> {r.document_count}
          </span>
        )}
      </button>
    ),
    sortValue: (r) => r.title || r.observation,
  },
  { key: 'category', header: 'Category', render: (r) => CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? '—', sortValue: (r) => r.category ?? null },
  { key: 'district', header: 'District', render: districtOf, sortValue: districtOf },
  {
    key: 'severity',
    header: 'Severity',
    render: (r) => (r.severity ? <Badge tone={levelTone(r.severity)}>{r.severity}</Badge> : '—'),
    sortValue: (r) => (r.severity ? SEVERITIES.length - SEVERITIES.indexOf(r.severity) : null),
  },
  { key: 'status', header: 'Status', render: (r) => <ReportStatus status={r.verification_status} />, sortValue: (r) => reportStateLabel(r.verification_status) },
  { key: 'assigned', header: 'Assigned to', render: (r) => r.assigned_to ?? '—', sortValue: (r) => r.assigned_to ?? null },
  { key: 'by', header: 'Submitted by', render: (r) => r.reported_by, sortValue: (r) => r.reported_by },
  { key: 'at', header: 'Date', render: (r) => formatDate(r.reported_at, true), sortValue: (r) => r.reported_at },
]

function FieldReports() {
  const { user } = useAuth()
  const [filters, setFilters] = useUrlState(NO_FILTERS)
  const [openId, setOpenId] = useState<string | null>(null)
  const admin = isAdmin(user?.role)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const search = useDebounce(filters.q)
  const status = filters.status || (admin ? ALL_REPORTS : NEEDS_TRIAGE)

  const list = useQuery({
    queryKey: ['admin', 'field-reports', 'all'],
    queryFn: () => fieldApi.list({ limit: LIMIT }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
  const all = useMemo(() => (list.data?.reports ?? []) as OfficerReport[], [list.data])
  const rows = useMemo(
    () => filterReports(all, { search, status, severity: filters.severity, category: filters.category, district: filters.district, assigned: filters.assigned }),
    [all, search, status, filters.severity, filters.category, filters.district, filters.assigned]
  )
  // Only what is on screen can be decided: a report filtered away drops out.
  const decidable = useMemo(() => rows.filter((r) => canDecide(r, admin)).map((r) => r.report_id), [rows, admin])
  const chosen = decidable.filter((id) => picked.has(id)).slice(0, BULK_LIMIT)
  const columns = useMemo(
    () =>
      columnsFor(
        setOpenId,
        picked,
        (id) =>
          setPicked((old) => {
            const next = new Set(old)
            if (!next.delete(id)) next.add(id)
            return next
          }),
        admin
      ),
    [picked, admin]
  )
  const districts = useMemo(() => {
    const names = new Map(all.map((r) => [r.region_id, districtOf(r)]))
    return Array.from(names).sort((a, b) => a[1].localeCompare(b[1]))
  }, [all])

  const assignees = useMemo(() => Array.from(new Set(all.flatMap((r) => r.assigned_to ?? []))).sort(), [all])

  return (
    <AdminPage title="Field reports"
      description={list.data ? `${all.length} reports` : undefined}
      actions={
        <>
          <Button variant="secondary" size="sm" disabled={rows.length === 0} onClick={() => downloadReportsCsv(rows)}>
            <Download className="h-4 w-4" /> Export CSV
          </Button>
          {admin && <Link href="/admin/field-operations" className="text-label font-medium text-brand hover:underline">Inspections</Link>}
        </>
      }
    >
      <OperatorScopeBanner what="field reports" />
      <FilterBar
        actions={
          <Button variant="ghost" size="sm" disabled={Object.values(filters).every((v) => !v)} onClick={() => setFilters(NO_FILTERS)}>
            Clear filters
          </Button>
        }
        summary={
          list.data
            ? `${rows.length} of ${all.length} reports shown${all.length === LIMIT ? ` (the newest ${LIMIT})` : ''}`
            : undefined
        }
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          <Field label="Search">
            {({ id }) => <Input id={id} type="search" value={filters.q} placeholder="Title, ID or officer" onChange={(e) => setFilters({ q: e.target.value })} />}
          </Field>
          <Field label="Status">
            {({ id }) => (
              <Select id={id} value={status} onChange={(e) => setFilters({ status: e.target.value })}>
                <option value={ALL_REPORTS}>All statuses</option>
                <option value={NEEDS_TRIAGE}>Needs triage</option>
                {REPORT_STATES.map((s) => <option key={s} value={s}>{reportStateLabel(s)}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Severity">
            {({ id }) => (
              <Select id={id} value={filters.severity} onChange={(e) => setFilters({ severity: e.target.value })}>
                <option value="">Any severity</option>
                {SEVERITIES.map((s) => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}
              </Select>
            )}
          </Field>
          <Field label="District">
            {({ id }) => (
              <Select id={id} value={filters.district} onChange={(e) => setFilters({ district: e.target.value })}>
                <option value="">Any district</option>
                {districts.map(([region, name]) => <option key={region} value={region}>{name}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Category">
            {({ id }) => (
              <Select id={id} value={filters.category} onChange={(e) => setFilters({ category: e.target.value })}>
                <option value="">Any category</option>
                {Object.entries(CATEGORY_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Assigned to">
            {({ id }) => (
              <Select id={id} value={filters.assigned} onChange={(e) => setFilters({ assigned: e.target.value })}>
                <option value="">Anyone</option>
                {!admin && user && <option value={user.username}>Me</option>}
                <option value={UNASSIGNED}>Nobody</option>
                {assignees.filter((a) => admin || a !== user?.username).map((a) => <option key={a} value={a}>{a}</option>)}
              </Select>
            )}
          </Field>
        </div>
      </FilterBar>

      <Panel flush>
        <BulkDecision
          ids={chosen}
          admin={admin}
          selectable={decidable.length}
          onSelectAll={() => setPicked(new Set(decidable.slice(0, BULK_LIMIT)))}
          onClear={() => setPicked(new Set())}
        />
        {list.isLoading ? (
          <PanelLoading rows={6} />
        ) : list.isError ? (
          <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
        ) : (
          <SortableTable
            rows={rows}
            columns={columns}
            onRowClick={(r) => setOpenId(r.report_id)}
            rowKey={(r) => r.report_id}
            initialSort={{ key: 'at', direction: 'desc' }}
            caption="Field reports"
            empty={
              all.length === 0 ? (
                <EmptyState title="No field reports yet" description="Reports appear here when a field officer submits one." />
              ) : (
                <EmptyState
                  title="No report matches"
                  description={status === NEEDS_TRIAGE ? 'No report is waiting for triage.' : 'No report matches these filters.'}
                  action={{ label: 'Show all reports', onClick: () => setFilters({ ...NO_FILTERS, status: ALL_REPORTS }) }}
                />
              )
            }
          />
        )}
      </Panel>
      <Modal open={openId !== null} onOpenChange={(o) => !o && setOpenId(null)} title="Field report" size="lg">
        <ReportReview reportId={openId} />
      </Modal>
    </AdminPage>
  )
}

export default function FieldReportsPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <FieldReports />
    </ProtectedRoute>
  )
}
