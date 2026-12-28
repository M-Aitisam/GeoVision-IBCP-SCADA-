'use client'

// The dashboards' own charts: which figures go into which shape. Each counts
// stored rows inside the chosen range.
import { useMemo, useState } from 'react'

import ChartCard, { type ChartData } from '@/components/charts/ChartCard'
import { Bars, ChartEmpty, DayLine, Donut, type Slice } from '@/components/charts/DashboardCharts'
import type { DatedList } from '@/hooks/useDashboardLists'
import { average, countByDay, inWindow, rangeWindow, toWeeks, type ChartRange } from '@/lib/chartRange'
import { formatDay } from '@/lib/dateRange'
import { normaliseState, REPORT_STATES, reportStateLabel } from '@/lib/reportWorkflow'
import { roleLabel } from '@/lib/roles'
import type { AdminOverview } from '@/services/api/adminOverviewApi'
import { CATEGORY_LABEL } from '@/services/api/officerApi'

/** Fixed order: a role keeps its colour whichever roles are present. */
const ROLES = ['super_admin', 'operator', 'field_officer', 'admin', 'user', 'viewer']
const CATEGORIES = Object.keys(CATEGORY_LABEL)

type Report = { reported_at: string; verification_status: string; category?: string | null }

/** Said when the range starts before the newest rows the server returned. */
const cutOff = (knownFrom: string | null, from: string) =>
  knownFrom && from < knownFrom ? `Counts only what is loaded, from ${formatDay(knownFrom)}.` : undefined

function useRange<T>(list: DatedList<T>, dateOf: (row: T) => string | null | undefined, initial: ChartRange) {
  const [range, setRange] = useState(initial)
  const window = useMemo(() => rangeWindow(range), [range])
  const rows = useMemo(() => list.rows.filter((r) => inWindow(dateOf(r), window)), [list.rows, dateOf, window])
  return { range, setRange, window, rows, footnote: cutOff(list.knownFrom, window.from) }
}

const donutData = (heading: string, slices: Slice[]): ChartData | null =>
  slices.length === 0 ? null : {
    headers: [heading, 'Count'],
    rows: slices.map((s) => [s.label, s.value]),
    legend: slices.map((s) => ({ colour: `var(--gv-chart-${s.colour})`, label: `${s.label}: ${s.value}` })),
  }

const reportedAt = (r: Report) => r.reported_at

export function ReportsByStatusCard({ reports, title = 'Reports by status', noneYet = 'No reports yet.', onSelect }: {
  reports: DatedList<Report>
  title?: string
  noneYet?: string
  /** Opens the reports in a state. */
  onSelect?: (state: string) => void
}) {
  const { range, setRange, rows, footnote } = useRange(reports, reportedAt, { kind: '1y' })
  const bars = REPORT_STATES.map((s) => ({ state: s, label: reportStateLabel(s), value: rows.filter((r) => normaliseState(r.verification_status) === s).length }))
  return (
    <ChartCard title={title} range={range} onRange={setRange} loading={reports.loading} error={reports.error} onRetry={reports.retry} footnote={footnote}
      data={rows.length ? { headers: ['Status', 'Reports'], rows: bars.map((b) => [b.label, b.value]) } : null}>
      {rows.length === 0 ? (
        <ChartEmpty>{reports.rows.length ? 'No reports in this period.' : noneYet}</ChartEmpty>
      ) : (
        <Bars title="Field reports by status" unit="Reports" rows={bars} onSelect={onSelect && ((b: (typeof bars)[number]) => onSelect(b.state))} />
      )}
    </ChartCard>
  )
}

export function ReportsByCategoryCard({ reports }: { reports: DatedList<Report> }) {
  const { range, setRange, rows, footnote } = useRange(reports, reportedAt, { kind: '1y' })
  const slices = CATEGORIES.map((c, i) => ({
    key: c, label: CATEGORY_LABEL[c], colour: i + 1,
    // Reports without a category are counted as the server counts them.
    value: rows.filter((r) => (r.category ?? 'other_environmental') === c).length,
  })).filter((s) => s.value > 0)
  const total = slices.reduce((sum, s) => sum + s.value, 0)
  return (
    <ChartCard title="Reports by category" range={range} onRange={setRange} loading={reports.loading} error={reports.error} onRetry={reports.retry} footnote={footnote} data={donutData('Category', slices)}>
      {total === 0 ? (
        <ChartEmpty>{reports.rows.length ? 'No reports in this period.' : 'No reports yet.'}</ChartEmpty>
      ) : (
        <Donut title="Field reports by category" total={String(total)} caption="reports" slices={slices} />
      )}
    </ChartCard>
  )
}

const firstDetected = (a: { first_detected: string }) => a.first_detected

export function AlertsRaisedCard({ alerts }: { alerts: DatedList<{ first_detected: string }> }) {
  const { range, setRange, window, rows } = useRange(alerts, firstDetected, { kind: '90d' })
  const { days, weekly } = useMemo(() => toWeeks(countByDay(rows.map(firstDetected), window, alerts.knownFrom)), [rows, window, alerts.knownFrom])
  const mean = average(days)
  const per = weekly ? 'week' : 'day'
  return (
    <ChartCard title="Alerts raised" subtitle={`Per ${per}`} range={range} onRange={setRange} loading={alerts.loading} error={alerts.error} onRetry={alerts.retry}
      footnote={cutOff(alerts.knownFrom, window.from)}
      data={rows.length ? { headers: [weekly ? 'Week from' : 'Date', 'Alerts raised'], rows: days.map((d) => [d.date, d.value]) } : null}>
      {rows.length === 0 ? (
        <ChartEmpty>No alerts were raised in this period.</ChartEmpty>
      ) : (
        <DayLine columns title={`Alerts raised per ${per}`} unit="Alerts raised" days={days}
          thresholds={mean ? [{ value: mean, label: `Average ${mean < 10 ? mean.toFixed(1) : Math.round(mean)} a ${per}` }] : []} />
      )}
    </ChartCard>
  )
}

export function UsersByRoleCard({ users }: { users: NonNullable<AdminOverview['users']> }) {
  const slices = ROLES.filter((r) => users.by_role[r]).map((r) => ({ key: r, label: roleLabel(r), value: users.by_role[r], colour: ROLES.indexOf(r) + 1 }))
  return (
    <ChartCard title="Users by role" subtitle="Accounts today" data={donutData('Role', slices)}>
      <Donut title="Users by role" total={String(users.total)} caption="users" slices={slices} />
    </ChartCard>
  )
}
