// packages/dashboard/src/components/officer/charts.tsx
'use client'

// Chart panels for the officer pages, each loading its own series and saying
// plainly when none is stored. The chart bundle is loaded lazily.
import dynamic from 'next/dynamic'
import { Panel } from '@/components/ui/Card'
import { PanelLoading } from '@/components/ui/States'
import { useDistrictTimeseries, useHazardHistory } from '@/hooks/useOfficer'
import { formatDate } from '@/lib/officer'
import { SectionTitle } from './parts'

const SeriesChart = dynamic(() => import('./SeriesChart'), { ssr: false, loading: () => <PanelLoading rows={4} /> })

export function MetricChart({
  regionId,
  metric,
  title,
  unit,
  days = 365,
  colour,
  dataset,
}: {
  regionId: string
  metric: string
  title: string
  unit?: string
  days?: number
  colour?: string
  /** One sensor only: NDVI is stored from both MODIS and Sentinel-2. */
  dataset?: string
}) {
  const q = useDistrictTimeseries(regionId, metric, days)
  const series = (q.data?.series ?? []).filter((p) => !dataset || p.dataset === dataset)
  const last = series[series.length - 1]
  return (
    <Panel>
      <SectionTitle>{title}</SectionTitle>
      {q.isLoading ? (
        <PanelLoading rows={4} />
      ) : series.length === 0 ? (
        <p className="py-8 text-center text-caption text-content-subtle">
          No {title.toLowerCase()} observations stored for this district in the last {days} days.
        </p>
      ) : (
        <>
          <SeriesChart points={series.map((p) => ({ date: p.observation_date, value: p.value }))} unit={unit ?? series[0].unit ?? undefined} colour={colour} />
          <p className="mt-2 text-caption text-content-subtle">
            {series.length} observations · latest {formatDate(last.observation_date)}
          </p>
        </>
      )}
    </Panel>
  )
}

export function HazardHistoryChart({ regionId, hazard, title }: { regionId: string; hazard: string; title: string }) {
  const q = useHazardHistory(regionId, hazard, 52)
  const points = q.data?.points ?? []
  return (
    <Panel>
      <SectionTitle>{title}</SectionTitle>
      {q.isLoading ? (
        <PanelLoading rows={4} />
      ) : (q.data?.scored_count ?? 0) === 0 ? (
        <p className="py-8 text-center text-caption text-content-subtle">
          {q.data?.detail ?? 'No scored analytics cycle for this district yet.'}
        </p>
      ) : (
        <>
          <SeriesChart points={points.map((p) => ({ date: p.reference_date, value: p.score }))} domain={[0, 100]} unit="/ 100" />
          <p className="mt-2 text-caption text-content-subtle">
            {q.data?.scored_count} scored cycles
            {q.data?.direction ? ` · trend ${q.data.direction}${q.data.delta != null ? ` (${q.data.delta > 0 ? '+' : ''}${q.data.delta})` : ''}` : ''}
            {' · '}gaps are cycles that could not be scored, not zero risk
          </p>
        </>
      )}
    </Panel>
  )
}
