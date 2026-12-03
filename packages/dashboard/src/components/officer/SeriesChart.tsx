// packages/dashboard/src/components/officer/SeriesChart.tsx
'use client'

// One time series as a line. Gaps stay gaps (connectNulls off): a missing
// observation is not interpolated into one that never happened. Recharts'
// entry animation is kept short and is disabled under reduced motion.
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { motionAllowed } from '@/components/motion/CountUp'

export interface SeriesPoint {
  date: string
  value: number | null
}

export default function SeriesChart({
  points,
  unit,
  colour = 'hsl(var(--gv-primary))',
  domain,
  height = 220,
}: {
  points: SeriesPoint[]
  unit?: string
  colour?: string
  domain?: [number, number]
  height?: number
}) {
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--gv-text-subtle))' }} minTickGap={36} tickLine={false} />
          <YAxis domain={domain ?? ['auto', 'auto']} tick={{ fontSize: 11, fill: 'hsl(var(--gv-text-subtle))' }} tickLine={false} axisLine={false} width={48} />
          <Tooltip
            contentStyle={{ background: 'hsl(var(--gv-surface-raised))', border: '1px solid hsl(var(--gv-border))', fontSize: 12 }}
            formatter={(v: number) => [`${typeof v === 'number' ? v.toFixed(2) : v}${unit ? ` ${unit}` : ''}`, '']}
          />
          <Line
            type="monotone"
            dataKey="value"
            stroke={colour}
            strokeWidth={1.75}
            dot={points.length < 40}
            connectNulls={false}
            isAnimationActive={motionAllowed()}
            animationDuration={500}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
