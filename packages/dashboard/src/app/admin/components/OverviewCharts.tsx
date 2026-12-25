'use client'

// The dashboards' own charts: which figures go into which shape.
import { Bars, ChartEmpty, DayLine, Donut } from '@/components/charts/DashboardCharts'
import { REPORT_STATES, reportStateLabel } from '@/lib/reportWorkflow'
import { roleLabel } from '@/lib/roles'
import type { AdminOverview } from '@/services/api/adminOverviewApi'
import { CATEGORY_LABEL } from '@/services/api/officerApi'

/** Fixed order: a role keeps its colour whichever roles are present. */
const ROLES = ['super_admin', 'operator', 'field_officer', 'admin', 'user', 'viewer']
const CATEGORIES = Object.keys(CATEGORY_LABEL)

export function ReportsByStatusChart({ byStatus }: { byStatus: Record<string, number> }) {
  return <Bars title="Field reports by status" unit="Reports" rows={REPORT_STATES.map((s) => ({ label: reportStateLabel(s), value: byStatus[s] ?? 0 }))} />
}

export function AlertsTrendChart({ days }: { days: AdminOverview['alerts']['raised_by_day'] }) {
  return <DayLine title="Alerts raised per day" unit="Alerts raised" days={days.map((d) => ({ date: d.date, value: d.count }))} />
}

export function UsersByRoleChart({ users }: { users: NonNullable<AdminOverview['users']> }) {
  return (
    <Donut title="Users by role" total={String(users.total)} caption="users"
      slices={ROLES.filter((r) => users.by_role[r]).map((r) => ({ key: r, label: roleLabel(r), value: users.by_role[r], colour: ROLES.indexOf(r) + 1 }))} />
  )
}

export function ReportsByCategoryChart({ byCategory }: { byCategory: Record<string, number> }) {
  const slices = CATEGORIES.map((c, i) => ({ key: c, label: CATEGORY_LABEL[c], value: byCategory[c] ?? 0, colour: i + 1 })).filter((s) => s.value > 0)
  const total = slices.reduce((sum, s) => sum + s.value, 0)
  if (total === 0) return <ChartEmpty>No reports yet.</ChartEmpty>
  return <Donut title="Field reports by category" total={String(total)} caption="reports" slices={slices} />
}
