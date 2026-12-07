// packages/dashboard/src/components/forecast/DistrictPredictionsMap.tsx
'use client'

// District choropleth of the forecast class, on the shared map
// infrastructure (Leaflet, backend GAUL boundaries). Grey = no forecast stored
// for that district, never a guessed class.
import type { FeatureCollection } from 'geojson'
import { useMemo, useState } from 'react'

import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import { BasemapSwitch } from '@/components/fieldops/parts'
import { fillOpacityFor, type BasemapStyle } from '@/components/map/basemapUrls'
import { SeverityLegend } from '@/components/ui/SeverityBadge'
import { forecastStyleKey, horizonText, pct } from '@/lib/forecast'
import { severityColour, STEP_COLOURS } from '@/lib/severity'
import { DROUGHT_CLASSES, type ForecastSummary } from '@/services/api/forecastApi'

export default function DistrictPredictionsMap({
  geojson,
  forecasts,
  selectedId,
  onSelect,
}: {
  geojson: FeatureCollection
  forecasts: Map<string, ForecastSummary>
  selectedId: string | null
  onSelect: (id: string | null) => void
}) {
  // The layer restyles only when this key changes. It must change whenever any
  // district's class or forecast date does, not just when the district count
  // does: the daily run returns the same 119 districts with new classes.
  const styleKey = useMemo(() => forecastStyleKey(forecasts), [forecasts])
  const [basemap, setBasemap] = useState<BasemapStyle>('default')
  const horizon = horizonText(forecasts.values().next().value?.horizon_days)
  return (
    <div className="relative h-[clamp(22rem,58vh,40rem)] overflow-hidden rounded border border-line">
      <ChoroplethMapLazy
        geojson={geojson}
        colourFor={(id) => {
          const f = forecasts.get(id)
          return f ? severityColour(f.class_name) : null
        }}
        labelFor={(p) => {
          const f = forecasts.get(p.region_id)
          const name = p.name ?? p.region_id
          return f
            ? `${name}: ${f.class_name} in ${f.horizon_days} days (${pct(f.confidence)} confidence)`
            : `${name}: no forecast`
        }}
        selectedId={selectedId}
        onSelect={(id) => onSelect(id)}
        styleKey={styleKey}
        basemap={basemap}
        fillOpacity={fillOpacityFor(basemap)}
        ariaLabel={horizon ? `${horizon} drought forecast by district` : 'Drought forecast by district'}
      />
      <div className="absolute right-3 top-3 z-[400] rounded border border-line bg-surface/95 p-1 shadow-sm">
        <BasemapSwitch value={basemap} onChange={setBasemap} />
      </div>
      <div className="absolute bottom-3 left-3 z-[400] rounded border border-line bg-surface/95 p-2.5 shadow-sm">
        <SeverityLegend
          title={horizon ? `Forecast class (${horizon})` : 'Forecast class'}
          items={[
            ...DROUGHT_CLASSES.map((c) => ({ label: c, colour: severityColour(c) })),
            { label: 'No forecast', colour: STEP_COLOURS.unknown },
          ]}
        />
      </div>
    </div>
  )
}
