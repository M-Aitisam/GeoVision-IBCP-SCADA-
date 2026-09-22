// packages/dashboard/src/app/geovision/trends/components/NDVIChart.tsx
'use client'

import type { DateRange } from '@/lib/dateRange'
import ObservationChart from './ObservationChart'

/** NDVI over time. MOD13Q1 16-day composites (the backend's default source). */
export default function NDVIChart(props: { regionId: string | null; province?: string | null; placeName: string; range: DateRange }) {
  return (
    <ObservationChart
      {...props}
      metric="ndvi"
      title="NDVI"
      axisLabel="NDVI (index)"
      decimals={3}
      colour="#15803d"
    />
  )
}
