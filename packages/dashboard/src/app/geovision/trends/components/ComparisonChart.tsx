// packages/dashboard/src/app/geovision/trends/components/ComparisonChart.tsx
'use client'

// Several districts on one chart, for one metric.
//
// At most MAX_COMPARE lines: beyond about five, lines become indistinguishable
// and the chart stops answering "which district is worse". The limit is a
// constant here, not a hidden magic number in the markup.
import { useMemo, useState } from 'react'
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

import Button from '@/components/ui/Button'
import { Field, Select } from '@/components/ui/Field'
import { useDroughtHistories, useMetricSeriesMany } from '@/hooks/useOperations'
import { formatDay, rangeLabel, rangeParams, resolveRange, type DateRange } from '@/lib/dateRange'
import { COMPARISON_COLOURS, mergeSeries, type Point } from '@/lib/series'
import { apiErrorMessage } from '@/utils/axios'
import ChartFrame from './ChartFrame'
import { tickFormatter } from './ObservationChart'

export const MAX_COMPARE = 5

export type CompareMetric = 'drought_score' | 'ndvi' | 'spi' | 'lst_day_c'

const METRICS: Record<CompareMetric, { label: string; axis: string; decimals: number }> = {
  drought_score: { label: 'Drought score', axis: 'Score (0–100, higher = healthier)', decimals: 0 },
  ndvi: { label: 'NDVI', axis: 'NDVI (index)', decimals: 3 },
  spi: { label: 'SPI (30-day)', axis: 'SPI', decimals: 2 },
  lst_day_c: { label: 'LST (day, raw °C)', axis: 'LST, °C', decimals: 1 },
}

export interface DistrictOption {
  regionId: string
  label: string
}

export default function ComparisonChart({
  options,
  range,
  initial = [],
}: {
  options: DistrictOption[]
  range: DateRange
  initial?: string[]
}) {
  const [selected, setSelected] = useState<string[]>(initial.slice(0, MAX_COMPARE))
  const [metric, setMetric] = useState<CompareMetric>('drought_score')
  const [candidate, setCandidate] = useState('')

  const { start, end } = resolveRange(range)
  const fromHistory = metric === 'drought_score' || metric === 'spi'
  const histories = useDroughtHistories(fromHistory ? selected : [], start, end)
  const series = useMetricSeriesMany(
    metric === 'ndvi' ? 'ndvi' : 'lst_day_c',
    fromHistory ? [] : selected,
    rangeParams(range)
  )
  const queries = fromHistory ? histories : series

  const labelOf = (id: string) => options.find((o) => o.regionId === id)?.label ?? id

  const rows = useMemo(() => {
    const byRegion: Record<string, Point[]> = {}
    selected.forEach((id, i) => {
      if (fromHistory) {
        const items = histories[i]?.data?.items ?? []
        byRegion[id] = items.map((it) => ({
          date: it.score_date,
          value: metric === 'spi' ? it.spi_value : it.drought_score,
        }))
      } else {
        byRegion[id] = (series[i]?.data?.series ?? []).map((p) => ({ date: p.bucket_start, value: p.value }))
      }
    })
    return mergeSeries(byRegion)
  }, [selected, fromHistory, histories, series, metric])

  const firstError = queries.find((q) => q.isError)?.error
  const loading = queries.some((q) => q.isLoading)
  const spec = METRICS[metric]

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Metric" className="w-48">
          {({ id }) => (
            <Select id={id} value={metric} onChange={(e) => setMetric(e.target.value as CompareMetric)}>
              {Object.entries(METRICS).map(([key, m]) => (
                <option key={key} value={key}>
                  {m.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={`Add district (${selected.length}/${MAX_COMPARE})`} className="w-64">
          {({ id }) => (
            <Select id={id} value={candidate} onChange={(e) => setCandidate(e.target.value)} disabled={selected.length >= MAX_COMPARE}>
              <option value="">Choose a district…</option>
              {options
                .filter((o) => !selected.includes(o.regionId))
                .map((o) => (
                  <option key={o.regionId} value={o.regionId}>
                    {o.label}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Button
          variant="secondary"
          disabled={!candidate || selected.length >= MAX_COMPARE}
          onClick={() => {
            setSelected((s) => [...s, candidate].slice(0, MAX_COMPARE))
            setCandidate('')
          }}
        >
          Add
        </Button>
      </div>

      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Compared districts">
          {selected.map((id, i) => (
            <li key={id} className="inline-flex items-center gap-1.5 rounded-sm border border-line px-2 py-0.5 text-caption">
              <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: COMPARISON_COLOURS[i] }} />
              {labelOf(id)}
              <button
                type="button"
                onClick={() => setSelected((s) => s.filter((x) => x !== id))}
                className="text-content-subtle hover:text-content"
                aria-label={`Remove ${labelOf(id)}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <ChartFrame
        title={`Compare: ${spec.label}`}
        subtitle={`${selected.length} district${selected.length === 1 ? '' : 's'} · ${rangeLabel(range)}`}
        exportCaption={`${selected.map(labelOf).join(', ')} · ${rangeLabel(range)}`}
        state={{
          isLoading: selected.length > 0 && loading,
          error: firstError ? apiErrorMessage(firstError) : null,
          onRetry: () => queries.forEach((q) => q.refetch()),
          emptyReason:
            selected.length === 0
              ? `Add up to ${MAX_COMPARE} districts to compare.`
              : rows.length === 0
                ? `None of the selected districts has ${spec.label} data between ${formatDay(start)} and ${formatDay(end)}.`
                : null,
        }}
      >
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 16, bottom: 4, left: 4 }}>
            <CartesianGrid stroke="hsl(var(--gv-border))" strokeDasharray="3 3" />
            <XAxis dataKey="date" tickFormatter={tickFormatter(fromHistory ? 'week' : undefined)} tick={{ fontSize: 11 }} minTickGap={24} />
            <YAxis
              tick={{ fontSize: 11 }}
              width={52}
              domain={metric === 'drought_score' ? [0, 100] : ['auto', 'auto']}
              label={{ value: spec.axis, angle: -90, position: 'insideLeft', fontSize: 11 }}
            />
            <Tooltip
              labelFormatter={(iso) => formatDay(String(iso))}
              formatter={(value, name) => [Number(value).toFixed(spec.decimals), labelOf(String(name))]}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} formatter={(value) => labelOf(String(value))} />
            {selected.map((id, i) => (
              <Line
                key={id}
                type="monotone"
                dataKey={id}
                name={id}
                stroke={COMPARISON_COLOURS[i]}
                strokeWidth={2}
                dot={false}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </ChartFrame>
    </div>
  )
}
