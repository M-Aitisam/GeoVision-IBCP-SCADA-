// packages/dashboard/src/app/geovision/trends/components/LSTChart.tsx
'use client'

import type { DateRange } from '@/lib/dateRange'
import ObservationChart from './ObservationChart'

/**
 * Daytime land surface temperature, in °C, as MEASURED (MOD11A2 8-day).
 * This is raw temperature, not an anomaly. The anomaly the drought score uses
 * is shown in the drought score details, where its baseline is stated.
 */
export default function LSTChart(props: { regionId: string | null; province?: string | null; placeName: string; range: DateRange }) {
  return (
    <ObservationChart
      {...props}
      metric="lst_day_c"
      title="Land surface temperature (day)"
      axisLabel="LST, °C (raw)"
      decimals={1}
      colour="#c2410c"
      note="raw temperature, not an anomaly"
    />
  )
}
