// packages/dashboard/src/app/geovision/trends/components/SPIChart.tsx
'use client'

// SPI over time for one district.
//
// The only SPI the system has is the one Module 9.2 computes from CHIRPS for
// each weekly drought score, so the series is read from the drought-score
// history. Bars are coloured by McKee class; the dry side (≤ −1.0, the
// drought-relevant range) is marked with reference lines at −1, −1.5 and −2.
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { useDroughtHistory } from '@/hooks/useOperations'
import { formatDay, rangeLabel, resolveRange, type DateRange } from '@/lib/dateRange'
import { seriesStats } from '@/lib/series'
import { spiClass, STEP_COLOURS } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'
import ChartFrame from './ChartFrame'
import { tickFormatter } from './ObservationChart'

export default function SPIChart({
  regionId,
  placeName,
  range,
}: {
  regionId: string | null
  placeName: string
  range: DateRange
}) {
  const { start, end } = resolveRange(range)
  const history = useDroughtHistory(regionId, start, end)
  const points = (history.data?.items ?? [])
    .filter((i) => i.spi_value !== null)
    .map((i) => ({ date: i.score_date, value: i.spi_value as number }))
  const stats = seriesStats(points)
  const dryWeeks = points.filter((p) => p.value <= -1).length

  const emptyReason = !regionId
    ? 'Select a district. SPI is computed per district.'
    : points.length === 0
      ? `No SPI values for ${placeName} in this period. SPI is computed with each weekly drought score and needs a complete 30-day CHIRPS window plus at least 10 prior years of the same window.`
      : null

  return (
    <ChartFrame
      title="Standardized Precipitation Index (30-day)"
      subtitle={`${placeName} · ${rangeLabel(range)} · negative = drier than normal`}
      exportCaption={`${placeName} · ${rangeLabel(range)} · SPI-30d from CHIRPS`}
      state={{
        isLoading: Boolean(regionId) && history.isLoading,
        error: history.isError ? apiErrorMessage(history.error) : null,
        onRetry: () => history.refetch(),
        emptyReason,
      }}
      footer={
        <p className="gv-numeric text-caption text-content-subtle">
          {points.length} weeks · mean {stats.mean?.toFixed(2)} · driest {stats.min?.value.toFixed(2)} (
          {formatDay(stats.min?.date)}) · {dryWeeks} week{dryWeeks === 1 ? '' : 's'} at or below −1.0 (moderately dry or worse)
        </p>
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={points} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
          <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" />
          <XAxis dataKey="date" tickFormatter={tickFormatter('week')} tick={{ fontSize: 11 }} minTickGap={24} />
          <YAxis domain={[-3, 3]} ticks={[-3, -2, -1, 0, 1, 2, 3]} tick={{ fontSize: 11 }} width={32} />
          <ReferenceLine y={0} stroke="hsl(var(--gv-text-subtle))" />
          <ReferenceLine y={-1} stroke={STEP_COLOURS[2]} strokeDasharray="4 3" label={{ value: 'moderately dry', fontSize: 10, position: 'insideBottomRight' }} />
          <ReferenceLine y={-1.5} stroke={STEP_COLOURS[3]} strokeDasharray="4 3" />
          <ReferenceLine y={-2} stroke={STEP_COLOURS[4]} strokeDasharray="4 3" label={{ value: 'extremely dry', fontSize: 10, position: 'insideBottomRight' }} />
          <Tooltip
            labelFormatter={(iso) => `Week ending ${formatDay(String(iso))}`}
            formatter={(value) => {
              const v = Number(value)
              return [`${v.toFixed(2)} (${spiClass(v)?.label ?? 'unclassified'})`, 'SPI']
            }}
          />
          <Bar dataKey="value" name="SPI" isAnimationActive={false}>
            {points.map((p) => (
              <Cell key={p.date} fill={spiClass(p.value)?.colour ?? STEP_COLOURS.unknown} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}
