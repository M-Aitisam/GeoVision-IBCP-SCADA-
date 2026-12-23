// packages/dashboard/src/components/officer/DistrictGlance3D.tsx
'use client'

// The officer's assigned districts as a small tilted 3D map: real terrain,
// one column per district whose height is its combined risk score (0–100)
// and whose colour is its risk level. Same data as the Risk map page
// (/officer/map); without WebGL it falls back to the flat map.
import type { FeatureCollection } from 'geojson'
import { Mountain } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import DistrictMap3DLazy from '@/components/map/DistrictMap3DLazy'
import { BasemapSwitch } from '@/components/fieldops/parts'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import { cn } from '@/lib/cn'
import { Panel } from '@/components/ui/Card'
import { PanelLoading } from '@/components/ui/States'
import { useOfficerMap } from '@/hooks/useOfficer'
import type { LayerHeight } from '@/lib/hazardLayers'
import type { ReportPin } from '@/lib/reportLocation'
import { levelLabel } from '@/lib/officer'
import { STEP_COLOURS, severityColour } from '@/lib/severity'
import { QuickLink, SectionTitle } from './parts'

const LEGEND = [
  { label: 'Low', colour: STEP_COLOURS[1] },
  { label: 'Moderate', colour: STEP_COLOURS[2] },
  { label: 'High', colour: STEP_COLOURS[3] },
  { label: 'Critical', colour: STEP_COLOURS[4] },
  { label: 'Not assessed', colour: STEP_COLOURS.unknown },
]

export default function DistrictGlance3D({
  regionId,
  onSelect,
  mapHref,
  pin = null,
  pinLabel,
  onPick,
}: {
  regionId: string
  onSelect: (regionId: string) => void
  mapHref: string
  /** Report location to mark on the map. */
  pin?: ReportPin | null
  pinLabel?: string
  /** Given on report pages: a click inside a district sets the report location. */
  onPick?: (lat: number, lng: number) => void
}) {
  const map = useOfficerMap()
  // Flat by default: districts drawn as coloured borders over the basemap.
  // The 3D view (filled columns) is one click away.
  const [flat, setFlat] = useState(true)
  const [basemap, setBasemap] = useState<BasemapStyle>('default')
  // Only the flat map can show and pick a point: a GPS fix or typed
  // coordinates bring it back so the pin is visible.
  useEffect(() => {
    if (pin && pin.source !== 'map') setFlat(true)
  }, [pin])

  const hazards = map.data?.hazards
  const height = useMemo<LayerHeight>(
    () => ({
      valueFor: (id) => hazards?.[id]?.by_hazard.multi_hazard?.score ?? null,
      domain: [0, 100],
      label: 'Height: combined risk score 0–100 (taller = higher risk)',
    }),
    [hazards]
  )
  const levelOf = (id: string) => hazards?.[id]?.by_hazard.multi_hazard?.level ?? null
  const features = map.data?.boundaries.features ?? []

  return (
    <Panel flush className="overflow-hidden">
      <div className="px-4 pt-4">
        <SectionTitle action={<QuickLink href={mapHref}>Full risk map</QuickLink>}>
          <span className="inline-flex items-center gap-2">
            <Mountain className="h-4 w-4" aria-hidden="true" /> {flat ? 'District map' : 'District in 3D'}
          </span>
        </SectionTitle>
        <div className="flex flex-wrap items-center gap-2 pb-2">
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <button
            type="button"
            aria-pressed={!flat}
            onClick={() => setFlat((v) => !v)}
            className={cn(
              'gv-press ml-auto rounded-sm px-2 py-1 text-caption font-medium',
              !flat ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content'
            )}
          >
            3D view
          </button>
        </div>
      </div>
      <div className="relative isolate h-[300px] sm:h-[340px]">
        {map.isLoading ? (
          <PanelLoading rows={6} />
        ) : features.length === 0 ? (
          <p className="flex h-full items-center justify-center p-6 text-center text-caption text-content-subtle">
            {map.isError ? 'The map could not be loaded.' : 'District boundaries are not available yet.'}
          </p>
        ) : flat ? (
          <ChoroplethMapLazy
            geojson={map.data!.boundaries as unknown as FeatureCollection}
            colourFor={(id) => severityColour(levelOf(id))}
            labelFor={(p) => `${p.name ?? p.region_id}: ${levelLabel(levelOf(p.region_id))}`}
            selectedId={regionId}
            onSelect={(id, at) => {
              if (id) onSelect(id)
              if (at && onPick) onPick(at.lat, at.lng)
            }}
            styleKey="glance-2d"
            basemap={basemap}
            outline
            focusPoint={
              pin
                ? {
                    lat: pin.lat,
                    lng: pin.lng,
                    label: pinLabel ?? 'Report location',
                    zoom: 15,
                    keepView: pin.source === 'map',
                  }
                : null
            }
            ariaLabel="Map of your assigned districts"
          />
        ) : (
          <DistrictMap3DLazy
            geojson={map.data!.boundaries as unknown as FeatureCollection}
            colourFor={(id) => severityColour(levelOf(id))}
            height={height}
            terrain
            basemap={basemap}
            labelFor={(p) => `${p.name ?? p.region_id}: ${levelLabel(levelOf(p.region_id))}`}
            selectedId={regionId}
            onSelect={(id) => id && onSelect(id)}
            styleKey={`glance:${Object.keys(hazards ?? {}).length}`}
            ariaLabel="3D map of your assigned districts, column height is combined risk"
            onUnavailable={() => setFlat(true)}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line-subtle px-4 py-2" aria-label="Legend">
        {LEGEND.map((item) => (
          <span key={item.label} className="inline-flex items-center gap-1.5 text-micro text-content-muted">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.colour }} aria-hidden="true" />
            {item.label}
          </span>
        ))}
        {!flat && <span className="ml-auto text-micro text-content-subtle">Column height = combined risk score</span>}
        {flat && onPick && (
          <span className="ml-auto text-micro text-content-subtle">Click inside your district to set the report location</span>
        )}
      </div>
    </Panel>
  )
}
