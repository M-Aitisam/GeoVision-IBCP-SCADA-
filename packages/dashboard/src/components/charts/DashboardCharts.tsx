// packages/dashboard/src/components/charts/DashboardCharts.tsx
'use client'

// The chart shapes the three dashboards share: bars, one line, a ring. All are
// h-64, without gridlines, and carry their numbers as visible text so colour is
// never the only way to read them. They sit in a ChartCard. Colours are the --gv-chart-* tokens (checked
// for colour blindness in both themes); text stays in the text colours.
import { useEffect, useState, type ReactNode } from 'react'
import { Bar, BarChart, Cell, ComposedChart, LabelList, Line, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import { motionAllowed } from '@/components/motion/CountUp'
import { cn } from '@/lib/cn'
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

/**
 * Marks grow in once, when the chart appears. Recharts would otherwise replay
 * it on every re-render and resize, blanking the labels each time. A chart
 * showing a new range is a new chart: give it a key.
 */
function useEntrance() {
  const [active, setActive] = useState(motionAllowed)
  useEffect(() => {
    const timer = setTimeout(() => setActive(false), 400)
    return () => clearTimeout(timer)
  }, [])
  return { isAnimationActive: active, animationDuration: 300, animationEasing: 'ease-out' as const }
}

const describe = (rows: { label: string; value: number | null }[]) =>
  rows.map((r) => `${r.label}: ${r.value ?? 'no data'}`).join(', ')

/** Every value of a short series; of a long one its size and peak, which can be listened to. */
function describeDays(rows: { label: string; value: number | null }[]): string {
  const known = rows.filter((r): r is { label: string; value: number } => r.value !== null)
  if (known.length <= 31) return describe(known)
  const peak = known.reduce((max, r) => (r.value > max.value ? r : max))
  return `${known.length} values, highest ${peak.value} on ${peak.label}`
}

/** In place of a chart that has nothing to draw, at the same height. */
export function ChartEmpty({ children }: { children: ReactNode }) {
  return <p className="flex h-64 items-center justify-center px-4 text-center text-sm text-content-muted">{children}</p>
}

export function Bars<T extends { label: string; value: number }>({ rows, title, unit, onSelect }: {
  rows: T[]
  title: string
  unit: string
  /** Opens what a bar counts. The page must offer the same by keyboard elsewhere. */
  onSelect?: (row: T) => void
}) {
  const entrance = useEntrance()
  return (
    <div className="h-64" role="img" aria-label={`${title}. ${describe(rows)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
          <XAxis type="number" hide allowDecimals={false} />
          <YAxis type="category" dataKey="label" width={140} tick={TICK} axisLine={false} tickLine={false} />
          <Tooltip {...TOOLTIP} cursor={{ fill: 'hsl(var(--gv-surface-sunken))' }} formatter={(v) => [v, unit]} />
          <Bar
            dataKey="value"
            fill={BRAND}
            barSize={16}
            radius={[0, 4, 4, 0]}
            activeBar={{ fill: 'hsl(var(--gv-primary-hover))' }}
            className={cn(onSelect && 'cursor-pointer')}
            onClick={onSelect && ((_, index) => onSelect(rows[index]))}
            {...entrance}
          >
            <LabelList dataKey="value" position="right" style={LABEL} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** One value per day: a line for a measurement, columns for a count. A day without a value is a gap, never joined across. */
export function DayLine({ days, title, unit, max, thresholds = [], columns = false }: {
  days: { date: string; value: number | null }[]
  title: string
  unit: string
  /** Fixed top of the axis; otherwise it follows the data. */
  max?: number
  /** Dashed lines to read the values against, such as the average. */
  thresholds?: { value: number; label: string }[]
  columns?: boolean
}) {
  const entrance = useEntrance()
  // Dots on a long line would touch; a lone day needs one to be seen at all.
  const dots = days.length <= 31 || days.filter((d) => d.value !== null).length < 3
  const rows = days.map((d) => ({ label: formatDay(d.date).replace(/ \d{4}$/, ''), value: d.value }))
  return (
    <div className="flex h-64 flex-col">
      <div className="min-h-0 flex-1" role="img" aria-label={`${title}. ${describeDays(rows)}`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={rows} margin={{ top: 12, right: 20, bottom: 0, left: 0 }}>
          <XAxis dataKey="label" tick={TICK} axisLine={{ stroke: 'hsl(var(--gv-border))' }} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
          <YAxis allowDecimals={false} width={32} tick={TICK} axisLine={false} tickLine={false} domain={[0, max ?? ((top: number) => Math.max(top, 4))]} />
          <Tooltip {...TOOLTIP} cursor={columns ? { fill: 'hsl(var(--gv-surface-sunken))' } : { stroke: 'hsl(var(--gv-border-strong))' }} formatter={(v) => [v, unit]} />
          {columns ? (
            <Bar dataKey="value" fill={BRAND} maxBarSize={24} minPointSize={0} radius={[3, 3, 0, 0]} {...entrance} />
          ) : (
            <Line dataKey="value" stroke={BRAND} strokeWidth={2} connectNulls={false} activeDot={{ r: 5 }}
              dot={dots ? { r: 4, fill: BRAND, stroke: 'hsl(var(--gv-surface))', strokeWidth: 2 } : false} {...entrance} />
          )}
          {thresholds.map((t) => (
            <ReferenceLine key={t.label} y={t.value} stroke="hsl(var(--gv-text-muted))" strokeDasharray="4 4" ifOverflow="extendDomain" />
          ))}
        </ComposedChart>
      </ResponsiveContainer>
      </div>
      {/* Named here rather than on the line, where the data runs through the words. */}
      {thresholds.map((t) => (
        <p key={t.label} className="mt-1 flex items-center justify-end gap-2 text-caption text-content-muted">
          <span aria-hidden="true" className="w-5 border-t border-dashed border-content-muted" /> {t.label}
        </p>
      ))}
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

/** A ring whose legend switches slices off and on. */
export function Donut({ slices, title, total, caption }: { slices: Slice[]; title: string; total: string; caption: string }) {
  const entrance = useEntrance()
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const shown = slices.filter((s) => !hidden.has(s.key))
  const toggle = (key: string) =>
    setHidden((old) => {
      const next = new Set(old)
      if (!next.delete(key)) next.add(key)
      return next
    })
  return (
    <div className="flex h-64 flex-col">
      <div className="relative min-h-0 flex-1" role="img" aria-label={`${title}. ${describe(shown)}`}>
        {/* The slices are images without a name of their own; the ring is described above. */}
        <div aria-hidden="true" className="h-full">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Tooltip {...TOOLTIP} />
            <Pie rootTabIndex={-1} data={shown} dataKey="value" nameKey="label" innerRadius="66%" outerRadius="95%" stroke="hsl(var(--gv-surface))" strokeWidth={2} {...entrance}>
              {shown.map((s) => <Cell key={s.key} fill={`var(--gv-chart-${s.colour})`} />)}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
        </div>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="gv-numeric text-3xl font-bold leading-none text-content">
            {hidden.size ? Math.round(shown.reduce((sum, s) => sum + s.value, 0)) : total}
          </span>
          <span className="mt-1 text-caption text-content-muted">{caption}</span>
        </div>
      </div>
      <ul className="mt-3 flex flex-wrap justify-center gap-x-1 gap-y-0.5 text-caption text-content-muted">
        {slices.map((s) => {
          const off = hidden.has(s.key)
          return (
            <li key={s.key}>
              <button
                type="button"
                aria-pressed={!off}
                title={off ? `Show ${s.label}` : `Hide ${s.label}`}
                onClick={() => toggle(s.key)}
                className={cn('inline-flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-surface-sunken', off && 'line-through')}
              >
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: off ? 'hsl(var(--gv-border-strong))' : `var(--gv-chart-${s.colour})` }} />
                {s.label} <span className="gv-numeric font-semibold text-content">{s.value}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
