// packages/dashboard/src/app/geovision/trends/components/DroughtScoreChart.tsx
'use client'

// Weekly Module 9.2 drought score for one district, with the five tier bands
// shaded behind the line and average / min / max for the period.
//
// Actual vs predicted: the backend stores no prediction series (gv_predictions
// is empty and /ml/predict is an on-demand single inference), so there is no
// predicted line. The chart says so rather than drawing one.
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { useDroughtHistory } from '@/hooks/useOperations'
import { formatDay, rangeLabel, resolveRange, type DateRange } from '@/lib/dateRange'
import { seriesStats } from '@/lib/series'
import { DROUGHT_TIER_BANDS, droughtTier, severityColour } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'
import ChartFrame from './ChartFrame'
import { tickFormatter } from './ObservationChart'

export default function DroughtScoreChart({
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
  const items = history.data?.items ?? []
  const points = items.map((i) => ({ date: i.score_date, value: i.drought_score, severity: i.severity }))
  const stats = seriesStats(points)

  const emptyReason = !regionId
    ? 'Select a district. Drought scores are computed per district, so there is no national series.'
    : items.length === 0
      ? `No drought scores stored for ${placeName} between ${formatDay(start)} and ${formatDay(end)}. The weekly drought job has not produced a score for this district in this window.`
      : null

  return (
    <ChartFrame
      title="Drought score"
      subtitle={`${placeName} · ${rangeLabel(range)} · weekly, 0–100, higher = healthier`}
      exportCaption={`${placeName} · ${rangeLabel(range)} · Module 9.2 weekly score`}
      state={{
        isLoading: Boolean(regionId) && history.isLoading,
        error: history.isError ? apiErrorMessage(history.error) : null,
        onRetry: () => history.refetch(),
        emptyReason,
      }}
      footer={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-content-subtle">
          <span className="gv-numeric">Average {stats.mean?.toFixed(1)}</span>
          <span className="gv-numeric">
            Min {stats.min?.value} ({formatDay(stats.min?.date)})
          </span>
          <span className="gv-numeric">
            Max {stats.max?.value} ({formatDay(stats.max?.date)})
          </span>
          {stats.latest && (
            <span className="inline-flex items-center gap-1.5">
              Latest {stats.latest.value} <SeverityBadge level={droughtTier(stats.latest.value)} />
            </span>
          )}
          <span>Predicted series: none stored by the backend, so it is not shown.</span>
        </div>
      }
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
          {DROUGHT_TIER_BANDS.map((b) => (
            <ReferenceArea
              key={b.tier}
              y1={b.min}
              y2={b.max + 1}
              fill={severityColour(b.tier)}
              fillOpacity={0.08}
              ifOverflow="hidden"
              label={{ value: b.tier, position: 'insideRight', fontSize: 10, fill: severityColour(b.tier) }}
            />
          ))}
          <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" />
          <XAxis dataKey="date" tickFormatter={tickFormatter('week')} tick={{ fontSize: 11 }} minTickGap={24} />
          <YAxis domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} tick={{ fontSize: 11 }} width={36} />
          <Tooltip labelFormatter={(iso) => `Week ending ${formatDay(String(iso))}`} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line
            type="monotone"
            dataKey="value"
            name="Actual drought score"
            stroke="hsl(var(--gv-text))"
            strokeWidth={2}
            dot={{ r: 2.5 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </ChartFrame>
  )
}
