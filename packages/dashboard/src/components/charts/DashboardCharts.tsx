// packages/dashboard/src/components/charts/DashboardCharts.tsx
'use client'

// The chart shapes the three dashboards share: bars, one line, a ring. All are
// h-64, without gridlines, and carry their numbers as visible text so colour is
// never the only way to read them. Colours are the --gv-chart-* tokens (checked
// for colour blindness in both themes); text stays in the text colours.
import type { ReactNode } from 'react'
import { Bar, BarChart, Cell, LabelList, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import { formatDay } from '@/lib/dateRange'

const TICK = { fontSize: 12, fill: 'hsl(var(--gv-text-muted))' }
const LABEL = { fontSize: 12, fontWeight: 600, fill: 'hsl(var(--gv-text))' }
const TOOLTIP = {
  contentStyle: {
    background: 'hsl(var(--gv-surface-raised))',
    border: '1px solid hsl(var(--gv-border))',
    borderRadius: 8,
    fontSize: 12,
    color: 'hsl(var(--gv-text))',
  },
  itemStyle: { color: 'hsl(var(--gv-text))' },
  labelStyle: { color: 'hsl(var(--gv-text-muted))' },
}
const BRAND = 'hsl(var(--gv-primary))'

const describe = (rows: { label: string; value: number | null }[]) =>
  rows.map((r) => `${r.label}: ${r.value ?? 'no data'}`).join(', ')

/** In place of a chart that has nothing to draw, at the same height. */
export function ChartEmpty({ children }: { children: ReactNode }) {
  return <p className="flex h-64 items-center justify-center px-4 text-center text-sm text-content-muted">{children}</p>
}

export function Bars({ rows, title, unit }: { rows: { label: string; value: number }[]; title: string; unit: string }) {
  return (
    <div className="h-64" role="img" aria-label={`${title}. ${describe(rows)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="label" width={140} tick={TICK} axisLine={false} tickLine={false} />
          <Tooltip {...TOOLTIP} cursor={{ fill: 'hsl(var(--gv-surface-sunken))' }} formatter={(v) => [v, unit]} />
          <Bar dataKey="value" fill={BRAND} barSize={16} radius={[0, 4, 4, 0]} isAnimationActive={false}>
            <LabelList dataKey="value" position="right" style={LABEL} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One value per day. A day without a value is a gap, never joined across. */
export function DayLine({ days, title, unit, max }: {
  days: { date: string; value: number | null }[]
  title: string
  unit: string
  /** Fixed top of the axis; otherwise it follows the data. */
  max?: number
}) {
  const rows = days.map((d) => ({ label: formatDay(d.date).replace(/ \d{4}$/, ''), value: d.value }))
  return (
    <div className="h-64" role="img" aria-label={`${title}. ${describe(rows.filter((r) => r.value !== null))}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={rows} margin={{ top: 12, right: 20, bottom: 0, left: 0 }}>
          <XAxis dataKey="label" tick={TICK} axisLine={{ stroke: 'hsl(var(--gv-border))' }} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
          <YAxis allowDecimals={false} width={32} tick={TICK} axisLine={false} tickLine={false} domain={[0, max ?? ((top: number) => Math.max(top, 4))]} />
          <Tooltip {...TOOLTIP} cursor={{ stroke: 'hsl(var(--gv-border-strong))' }} formatter={(v) => [v, unit]} />
          <Line dataKey="value" stroke={BRAND} strokeWidth={2} connectNulls={false} dot={{ r: 4, fill: BRAND, stroke: 'hsl(var(--gv-surface))', strokeWidth: 2 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

export interface Slice {
  key: string
  label: string
  value: number
  /** 1 to 6, fixed per entity so a slice keeps its colour whatever else is shown. */
  colour: number
}

export function Donut({ slices, title, total, caption }: { slices: Slice[]; title: string; total: string; caption: string }) {
  return (
    <div className="flex h-64 flex-col">
      <div className="relative min-h-0 flex-1" role="img" aria-label={`${title}. ${describe(slices)}`}>
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip {...TOOLTIP} />
            <Pie data={slices} dataKey="value" nameKey="label" innerRadius="66%" outerRadius="95%" stroke="hsl(var(--gv-surface))" strokeWidth={2} isAnimationActive={false}>
              {slices.map((s) => <Cell key={s.key} fill={`var(--gv-chart-${s.colour})`} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="gv-numeric text-3xl font-bold leading-none text-content">{total}</span>
          <span className="mt-1 text-caption text-content-muted">{caption}</span>
        </div>
      </div>
      <ul className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-caption text-content-muted">
        {slices.map((s) => (
          <li key={s.key} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: `var(--gv-chart-${s.colour})` }} />
            {s.label} <span className="gv-numeric font-semibold text-content">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
