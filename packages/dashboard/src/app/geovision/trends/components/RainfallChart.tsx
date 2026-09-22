// packages/dashboard/src/app/geovision/trends/components/RainfallChart.tsx
'use client'

import type { DateRange } from '@/lib/dateRange'
import ObservationChart from './ObservationChart'

/**
 * CHIRPS rainfall, summed per bucket by the backend. The stored CHIRPS record
 * is still being backfilled, so a range can hold long gaps; the chart shows
 * only the buckets that exist and never fills a gap with zero rain.
 */
export default function RainfallChart(props: { regionId: string | null; province?: string | null; placeName: string; range: DateRange }) {
  return (
    <ObservationChart
      {...props}
      metric="rainfall_mm"
      title="Rainfall"
      axisLabel="Rainfall, mm"
      decimals={1}
      colour="#2563eb"
      note="stored CHIRPS days only; gaps are missing data, not dry spells"
    />
  )
}
