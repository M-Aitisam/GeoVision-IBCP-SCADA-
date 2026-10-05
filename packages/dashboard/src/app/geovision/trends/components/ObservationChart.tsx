// packages/dashboard/src/app/geovision/trends/components/ObservationChart.tsx
'use client'

// One stored metric over time, from GET /geovision/trends. The server buckets
// the series (day / week / month by span) and omits empty buckets, so a gap in
// the line is a real gap in coverage, never a zero.
import { format, parseISO } from 'date-fns'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { useMetricSeries } from '@/hooks/useOperations'
import { rangeLabel, rangeParams, type DateRange } from '@/lib/dateRange'
import { seriesStats } from '@/lib/series'
import type { MetricKey } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'
import ChartFrame from './ChartFrame'

export function tickFormatter(bucket: string | undefined) {
  return (iso: string) => {
    try {
      return format(parseISO(iso), bucket === 'month' ? 'MMM yy' : 'd MMM')
    } catch {
      return iso
    }
  }
}

export default function ObservationChart({
  metric,
  title,
  axisLabel,
  decimals,
  regionId,
  province = null,
  placeName,
  range,
  note,
  colour,
}: {
  metric: MetricKey
  title: string
  /** Y-axis label, including the unit. */
  axisLabel: string
  decimals: number
  regionId: string | null
  /** Aggregate over a province when no district is selected. */
  province?: string | null
  placeName: string
  range: DateRange
  note?: string
  colour: string
}) {
  const query = useMetricSeries(metric, regionId, rangeParams(range), province)
  const data = query.data
  const points = (data?.series ?? []).map((p) => ({ date: p.bucket_start, value: p.value, observations: p.observations }))
  const stats = seriesStats(points)

  return (
    <ChartFrame
      title={title}
      subtitle={
        data
          ? `${placeName} · ${rangeLabel(range)} · ${data.dataset}, ${data.bucket}ly ${data.aggregation}`
          : `${placeName} · ${rangeLabel(range)}`
      }
      exportCaption={`${placeName} · ${rangeLabel(range)}${data ? ` · source ${data.dataset}` : ''}`}
      state={{
        isLoading: query.isLoading,
        error: query.isError ? apiErrorMessage(query.error) : null,
        onRetry: () => query.refetch(),
        emptyReason: stats.count === 0 ? `No ${title} observations for ${placeName} in this period.` : null,
      }}
      footer={
        <p className="gv-numeric text-caption text-content-subtle">
          {stats.count} points · mean {stats.mean?.toFixed(decimals)} · min {stats.min?.value.toFixed(decimals)} ·
          max {stats.max?.value.toFixed(decimals)}
          {note ? ` · ${note}` : ''}
        </p>
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
          <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" />
          <XAxis dataKey="date" tickFormatter={tickFormatter(data?.bucket)} tick={{ fontSize: 11 }} minTickGap={24} />
          <YAxis
            tick={{ fontSize: 11 }}
            width={52}
            domain={['auto', 'auto']}
            label={{ value: axisLabel, angle: -90, position: 'insideLeft', fontSize: 11 }}
          />
          <Tooltip
            formatter={(value) => [Number(value).toFixed(decimals), title]}
            labelFormatter={(iso: string) => tickFormatter('day')(iso)}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line
            type="monotone"
            dataKey="value"
            name={title}
            stroke={colour}
            strokeWidth={2}
            dot={points.length < 40}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}
