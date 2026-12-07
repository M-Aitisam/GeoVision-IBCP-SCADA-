// packages/dashboard/src/components/geovision/TrendPanel.tsx
'use client'

import { useMemo } from 'react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

import { useHistoryCoverage, useTrends } from '@/hooks/useGeovision'
import { useTheme } from '@/context/ThemeContext'
import type { HistoryCoverageLayer, MetricKey, SeriesResponse } from '@/services/api/geovisionApi'
import {
  formatDate,
  formatValue,
  NO_VALUE,
  Panel,
  QueryBoundary,
  ScrollX,
  TrendIndicator,
} from './primitives'

const CHART_METRICS: Array<{ metric: MetricKey; label: string; colour: string; decimals: number }> = [
  { metric: 'ndvi', label: 'NDVI', colour: '#16a34a', decimals: 3 },
  { metric: 'evi', label: 'EVI', colour: '#0d9488', decimals: 3 },
  { metric: 'rainfall_mm', label: 'Rainfall', colour: '#2563eb', decimals: 1 },
  { metric: 'lst_day_c', label: 'LST (day)', colour: '#ea580c', decimals: 1 },
]

function bucketLabel(bucket: string): string {
  return bucket === 'day' ? 'daily' : bucket === 'week' ? 'weekly' : 'monthly'
}

/**
 * What part of the selected window is genuinely stored, in one line. Only
 * shown when the window is not fully covered: a 10-year view over a record
 * that starts in 2016, or a layer with missing years, says so with the real
 * dates instead of drawing a shorter line without comment. Never estimated.
 */
export function coverageNote(layer: HistoryCoverageLayer | undefined): string | null {
  if (!layer || layer.status === 'complete') return null
  if (layer.status === 'no_data') {
    return layer.stored_earliest
      ? `No ${layer.label} stored in this window. Stored record: ${layer.stored_earliest} to ${layer.stored_latest}.`
      : `No ${layer.label} observations are stored.`
  }
  const years = `${layer.years_available.length} of ${layer.years_requested.length} years`
  const missing = layer.missing_years.length ? ` Missing: ${layer.missing_years.join(', ')}.` : ''
  return (
    `Partial coverage: stored ${layer.first_observation} to ${layer.last_observation} ` +
    `(${years}, ${layer.months_covered} of ${layer.months_in_window} months).${missing}`
  )
}

function TrendChart({
  metric,
  label,
  colour,
  decimals,
  coverage,
}: {
  metric: MetricKey
  label: string
  colour: string
  decimals: number
  coverage?: HistoryCoverageLayer
}) {
  const query = useTrends(metric)
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'

  const data = query.data as SeriesResponse | undefined
  const points = useMemo(
    () =>
      (data?.series ?? []).map((p) => ({
        ...p,
        // Recharts needs a primitive for the axis; the ISO date sorts
        // correctly as a string so no parsing is needed.
        label: p.bucket_start,
      })),
    [data]
  )

  const axisColour = isDark ? '#64748b' : '#94a3b8'
  const gridColour = isDark ? '#1e293b' : '#e2e8f0'

  return (
    <Panel
      title={label}
      subtitle={
        data
          ? `${data.dataset} · ${bucketLabel(data.bucket)} · native cadence ${data.native_cadence ?? 'n/a'}`
          : undefined
      }
      actions={
        data?.trend && (
          <TrendIndicator
            changePct={data.trend.change_pct}
            direction={data.trend.direction}
            interpretation={data.trend.interpretation}
            status={data.trend.status}
          />
        )
      }
    >
      <QueryBoundary
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        isEmpty={points.length === 0}
        loadingLabel={`Loading ${label}`}
        emptyTitle={`No ${label} observations`}
        emptyDetail="Nothing has been ingested for this metric in the selected period and area."
        onRetry={() => query.refetch()}
      >
        <>
          <div className="h-40">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 4, right: 4, left: -18, bottom: 0 }}>
                <defs>
                  <linearGradient id={`fill-${metric}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={colour} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={colour} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke={gridColour} strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: axisColour }}
                  tickLine={false}
                  axisLine={{ stroke: gridColour }}
                  minTickGap={24}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: axisColour }}
                  tickLine={false}
                  axisLine={false}
                  width={44}
                />
                <Tooltip
                  contentStyle={{
                    fontSize: 11,
                    borderRadius: 6,
                    border: `1px solid ${gridColour}`,
                    background: isDark ? '#0f172a' : '#ffffff',
                    color: isDark ? '#e2e8f0' : '#0f172a',
                  }}
                  labelFormatter={(v) => formatDate(String(v))}
                  formatter={(value: number | string, _name, item) => {
                    const p = item?.payload as { observations?: number; regions?: number }
                    return [
                      `${formatValue(Number(value), data?.unit ?? '', decimals)} (${p?.observations ?? 0} obs, ${p?.regions ?? 0} regions)`,
                      label,
                    ]
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke={colour}
                  strokeWidth={1.8}
                  fill={`url(#fill-${metric})`}
                  // Gaps stay gaps. A satellite record with no observation in a
                  // bucket must not be bridged by a straight line, which would
                  // imply a measurement that was never made.
                  connectNulls={false}
                  dot={points.length <= 40 ? { r: 1.8, fill: colour } : false}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>

          {/* Explicit current-vs-previous comparison (§42). */}
          {data?.trend && (
            <dl className="mt-3 grid grid-cols-3 gap-2 text-[11px] border-t border-line-subtle pt-2">
              <div>
                <dt className="text-content-subtle">
                  {data.trend.comparison === 'halves' ? 'Later half' : 'Current'}
                </dt>
                <dd className="font-medium tabular-nums text-content">
                  {data.trend.current
                    ? formatValue(data.trend.current.value, data.unit, decimals)
                    : NO_VALUE}
                </dd>
              </div>
              <div>
                <dt className="text-content-subtle">
                  {data.trend.comparison === 'halves' ? 'Earlier half' : 'Previous'}
                </dt>
                <dd className="font-medium tabular-nums text-content">
                  {data.trend.previous
                    ? formatValue(data.trend.previous.value, data.unit, decimals)
                    : NO_VALUE}
                </dd>
              </div>
              <div>
                <dt className="text-content-subtle">Change</dt>
                <dd>
                  {data.trend.status === 'insufficient_data' ? (
                    <span
                      className="text-content-subtle"
                      title={data.trend.reason}
                    >
                      Insufficient data
                    </span>
                  ) : (
                    <span className="font-medium tabular-nums text-content">
                      {data.trend.change_pct === null
                        ? NO_VALUE
                        : `${data.trend.change_pct > 0 ? '+' : ''}${data.trend.change_pct}%`}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          )}
          {/* Why there is no change figure, in words rather than a tooltip:
              for 5-/10-year windows the comparison period often reaches back
              before the first stored observation, and the reader should see
              that, not guess at it. */}
          {coverageNote(coverage) && (
            <p className="mt-1.5 text-[11px] leading-snug text-sev-watch" data-testid="coverage-note">
              {coverageNote(coverage)}
            </p>
          )}
          {data?.trend?.status === 'ok' && data.trend.comparison === 'halves' && (
            <p className="mt-1.5 text-[11px] leading-snug text-content-subtle" data-testid="trend-halves-note">
              Change compares {data.trend.period.start}–{data.trend.period.end} with{' '}
              {data.trend.previous_period.start}–{data.trend.previous_period.end}: the period before this
              window is not stored.
            </p>
          )}
          {data?.trend?.status === 'insufficient_data' && data.trend.reason && (
            <p className="mt-1.5 text-[11px] leading-snug text-content-subtle" data-testid="trend-reason">
              {data.trend.reason.charAt(0).toUpperCase() + data.trend.reason.slice(1)}.
            </p>
          )}
        </>
      </QueryBoundary>
    </Panel>
  )
}

export default function TrendPanel() {
  // One request for every chart's coverage. A failure only means no coverage
  // line: the charts themselves do not depend on it.
  const coverage = useHistoryCoverage()
  const byMetric = new Map((coverage.data?.layers ?? []).map((l) => [l.metric, l]))
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {CHART_METRICS.map((c) => (
        <TrendChart key={c.metric} {...c} coverage={byMetric.get(c.metric)} />
      ))}
    </div>
  )
}
