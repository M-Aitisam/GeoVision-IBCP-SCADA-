// packages/dashboard/src/app/geovision/risk-index/components/RiskDistributionChart.tsx
'use client'

// Districts per risk level, counted from the loaded rows. "Not scored" is a
// bar of its own: hiding it would make the scored minority look like the
// whole country.
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import type { DistributionBucket } from '@/lib/riskIndex'
import { severityColour, severityLabel } from '@/lib/severity'

export default function RiskDistributionChart({ buckets }: { buckets: DistributionBucket[] }) {
  const data = buckets.map((b) => ({
    ...b,
    label: b.level === 'INSUFFICIENT_DATA' ? 'Not scored' : severityLabel(b.level),
  }))

  return (
    <div className="h-64" role="img" aria-label={data.map((d) => `${d.label}: ${d.count}`).join(', ')}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 20, right: 12, bottom: 4, left: 0 }}>
          <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" vertical={false} />
          {/* Every level is labelled; angled so six labels fit a narrow panel. */}
          <XAxis dataKey="label" tick={{ fontSize: 10 }} interval={0} angle={-30} textAnchor="end" height={44} />
          <YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
          <Tooltip formatter={(value, _name, item) => [`${value} districts (${(item.payload as DistributionBucket).pct.toFixed(0)}%)`, 'Count']} />
          <Bar dataKey="count" isAnimationActive={false}>
            {data.map((d) => (
              <Cell key={d.level} fill={severityColour(d.level)} />
            ))}
            <LabelList dataKey="count" position="top" style={{ fontSize: 11 }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}
