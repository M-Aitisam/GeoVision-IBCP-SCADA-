// packages/dashboard/src/app/admin/districts/page.tsx
'use client'

// Every district's drought score, with one district in full beside the table.
//
// Score, class, confidence and date come from the stored daily forecasts
// (/ml/predict-all), the same rows the Forecast page reads, so the two pages
// cannot disagree. A value the server did not send is a dash.
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Suspense, useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'

import { ReportStatus } from '@/components/officer/parts'
import OperatorScopeBanner, { useOperatorDistricts } from '@/components/shared/OperatorScopeBanner'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Field, Input, Select } from '@/components/ui/Field'
import SeverityBadge from '@/components/ui/SeverityBadge'
import SortableTable, { type Column } from '@/components/ui/SortableTable'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useForecasts } from '@/hooks/useForecasts'
import { ALERT_FEED, useAlertList } from '@/hooks/useOperations'
import { useDebounce } from '@/hooks/useDebounce'
import { formatDay } from '@/lib/dateRange'
import { classIndex, districtName } from '@/lib/forecast'
import { links } from '@/lib/intelligence'
import { incidentReviewHref } from '@/lib/reportWorkflow'
import { canOperate } from '@/lib/roles'
import { hazardLabel } from '@/lib/severity'
import { useAuth } from '@/context/AuthContext'
import { DROUGHT_CLASSES, type ForecastSummary } from '@/services/api/forecastApi'
import { fieldApi } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'
import AdminPage from '../components/AdminPage'
import RecentActivity from '../components/RecentActivity'

const PAGE_SIZE = 5
const RECENT = 5
const DASH = '—'

const scoreText = (v: number | null) => (v === null ? DASH : Math.round(v))
const percent = (v: number | null) => (v === null ? DASH : `${Math.round(v * 100)}%`)
const classBadge = (level: string | null) => (level ? <SeverityBadge level={level} /> : DASH)

const COLUMNS: Column<ForecastSummary>[] = [
  { key: 'district', header: 'District', render: (r) => <span className="font-medium">{districtName(r)}</span>, sortValue: districtName },
  { key: 'province', header: 'Province', render: (r) => r.province ?? DASH, sortValue: (r) => r.province },
  { key: 'score', header: 'Score', align: 'right', render: (r) => scoreText(r.current_score), sortValue: (r) => r.current_score },
  { key: 'class', header: 'Class', render: (r) => classBadge(r.current_class_name), sortValue: (r) => classIndex(r.current_class_name) },
  { key: 'confidence', header: 'Confidence', align: 'right', render: (r) => percent(r.confidence), sortValue: (r) => r.confidence },
  { key: 'updated', header: 'Last updated', render: (r) => (r.data_as_of ? formatDay(r.data_as_of) : DASH), sortValue: (r) => r.data_as_of },
]

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line-subtle pt-4">
      <h3 className="mb-2 text-sm font-semibold text-content">{title}</h3>
      {children}
    </section>
  )
}

function DistrictPanel({ row }: { row: ForecastSummary }) {
  // The alert feed is one shared request; the API has no per-district filter.
  const alerts = useAlertList(ALERT_FEED)
  const reports = useQuery({
    queryKey: ['admin', 'field-reports', 'district', row.region_id],
    queryFn: () => fieldApi.list({ region_id: row.region_id, limit: RECENT }),
    staleTime: 60_000,
  })
  const { user } = useAuth()
  const reviewer = canOperate(user?.role)
  const recentAlerts = (alerts.data?.alerts ?? []).filter((a) => a.region_id === row.region_id).slice(0, RECENT)

  return (
    <Panel flush>
      <PanelHeader
        title={districtName(row)}
        subtitle={row.province ?? DASH}
        actions={<Link href={links.forecast(row.region_id)} className="text-label font-medium text-brand hover:underline">View full</Link>}
      />
      <PanelBody className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-caption text-content-muted">Drought score</p>
            <p className="gv-numeric mb-2 mt-1 text-[32px] font-bold leading-none text-content">{scoreText(row.current_score)}</p>
            {classBadge(row.current_class_name)}
          </div>
          <div>
            <p className="text-caption text-content-muted">{row.horizon_days}-day forecast</p>
            <p className="gv-numeric mb-2 mt-1 text-[32px] font-bold leading-none text-content">{percent(row.confidence)}</p>
            {classBadge(row.class_name)}
          </div>
        </div>
        <p className="text-caption text-content-subtle">
          Forecast for {formatDay(row.prediction_date)}, with its confidence. Score: 0 driest, 100 healthiest.
        </p>

        <Section title="Recent alerts">
          {alerts.isLoading ? (
            <PanelLoading rows={2} />
          ) : alerts.isError ? (
            <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
          ) : recentAlerts.length === 0 ? (
            <p className="text-sm text-content-muted">{DASH}</p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {recentAlerts.map((a) => (
                <li key={a.alert_id}>
                  <Link href={links.alerts({ alert: a.alert_id })} className="flex items-center justify-between gap-3 py-2 text-sm hover:text-brand">
                    <span>
                      {hazardLabel(a.hazard)}
                      <span className="block text-caption text-content-subtle">{formatDay(a.created_at)}</span>
                    </span>
                    <SeverityBadge level={a.severity} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Field reports">
          {reports.isLoading ? (
            <PanelLoading rows={2} />
          ) : reports.isError ? (
            <ErrorState message={apiErrorMessage(reports.error)} onRetry={() => reports.refetch()} />
          ) : (reports.data?.reports.length ?? 0) === 0 ? (
            <p className="text-sm text-content-muted">{DASH}</p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {reports.data!.reports.map((r) => {
                const title = r.title || r.observation.slice(0, 60)
                return (
                  <li key={r.report_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0">
                      {reviewer ? <Link href={incidentReviewHref(r.report_id)} className="hover:text-brand">{title}</Link> : title}
                      <span className="block text-caption text-content-subtle">{formatDay(r.reported_at)}</span>
                    </span>
                    <span className="shrink-0"><ReportStatus status={r.verification_status} /></span>
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
      </PanelBody>
    </Panel>
  )
}

function Districts() {
  const forecasts = useForecasts()
  const { isOperator, districts: own } = useOperatorDistricts()
  const [selectedId, setSelectedId] = useState(useSearchParams().get('region'))
  const [query, setQuery] = useState('')
  const [province, setProvince] = useState('')
  const [level, setLevel] = useState('')
  const search = useDebounce(query)

  // The driest district first. An operator works in their own district only.
  const all = useMemo(() => {
    const mine = isOperator ? new Set((own ?? []).map((d) => d.region_id)) : null
    return (forecasts.data?.predictions ?? [])
      .filter((r) => !mine || mine.has(r.region_id))
      .sort((a, b) => (a.current_score ?? Infinity) - (b.current_score ?? Infinity))
  }, [forecasts.data, isOperator, own])
  const provinces = useMemo(() => Array.from(new Set(all.flatMap((r) => r.province ?? []))).sort(), [all])
  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return all.filter(
      (r) =>
        (!province || r.province === province) &&
        (!level || r.current_class_name === level) &&
        (!needle || districtName(r).toLowerCase().includes(needle))
    )
  }, [all, province, level, search])
  // Something is always shown beside the table: the first row until one is chosen.
  const selected = all.find((r) => r.region_id === selectedId) ?? rows[0] ?? all[0]

  let body: ReactNode
  if (forecasts.isLoading) body = <Panel flush><PanelLoading rows={6} /></Panel>
  else if (forecasts.isError) {
    body = (
      <Panel flush>
        <ErrorState title="Unable to load districts." message={apiErrorMessage(forecasts.error)} onRetry={() => forecasts.refetch()} />
      </Panel>
    )
  } else if (all.length === 0) {
    body = <Panel flush><EmptyState title="No district data yet" description="Scores appear after the daily forecast job runs." /></Panel>
  } else {
    body = (
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Panel flush>
          <div className="grid gap-3 border-b border-line-subtle p-4 sm:grid-cols-3">
            <Field label="District">
              {({ id }) => <Input id={id} type="search" value={query} placeholder="Search by name" onChange={(e) => setQuery(e.target.value)} />}
            </Field>
            <Field label="Province">
              {({ id }) => (
                <Select id={id} value={province} onChange={(e) => setProvince(e.target.value)}>
                  <option value="">Any province</option>
                  {provinces.map((p) => <option key={p} value={p}>{p}</option>)}
                </Select>
              )}
            </Field>
            <Field label="Class">
              {({ id }) => (
                <Select id={id} value={level} onChange={(e) => setLevel(e.target.value)}>
                  <option value="">Any class</option>
                  {DROUGHT_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <SortableTable
            key={`${search}|${province}|${level}`}
            rows={rows}
            columns={COLUMNS}
            rowKey={(r) => r.region_id}
            pageSize={PAGE_SIZE}
            selectedKey={selected?.region_id}
            onRowClick={(r) => setSelectedId(r.region_id)}
            caption="Districts"
            empty={<EmptyState title="No district matches" description="Change or clear the filters above." />}
          />
        </Panel>
        {selected && <DistrictPanel key={selected.region_id} row={selected} />}
      </div>
    )
  }

  return (
    <AdminPage title="Districts" description={all.length ? `${all.length} districts, driest first` : undefined}>
      <OperatorScopeBanner what="districts" />
      {body}
      <RecentActivity />
    </AdminPage>
  )
}

export default function DistrictsPage() {
  return (
    <ProtectedRoute>
      <Suspense fallback={null}>
        <Districts />
      </Suspense>
    </ProtectedRoute>
  )
}
