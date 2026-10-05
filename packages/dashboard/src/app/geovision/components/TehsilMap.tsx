// packages/dashboard/src/app/geovision/components/TehsilMap.tsx
'use client'

// F2 — district hazard map.
//
// Boundaries come from /geovision/regions/geometry. Values come from four
// independent sources (drought scores, latest observations, flood hazard,
// multi-hazard risk), joined client-side on region_id. The sources fail
// independently: a failed flood request greys out the flood layer with its
// error, while the other layers keep working.
//
// The spatial unit is the DISTRICT (FAO GAUL level 2). The project has no
// tehsil boundaries, so nothing here is labelled a tehsil.
import type { FeatureCollection } from 'geojson'
import type { LatLng } from 'leaflet'
import { AlertTriangle } from 'lucide-react'
import { useMemo, useState } from 'react'

import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import type { RegionProps } from '@/components/map/ChoroplethMap'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import {
  useBuildingDamageGeojson,
  useDamageAssessments,
  useFloodExtent,
  useHazards,
  useRegionGeometry,
} from '@/hooks/useGeovision'
import { useDroughtScores, useLatestRegions } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import {
  buildLayerView,
  firstAvailableLayer,
  HAZARD_LAYERS,
  type HazardLayerKey,
  type LayerData,
  type LayerView,
} from '@/lib/hazardLayers'
import {
  assessmentStatusText,
  BUILDING_CLASSES,
  CLASS_COLOUR,
  CLASS_LABEL,
  type BuildingClass,
} from '@/services/api/buildingDamageApi'
import type { HazardRegion, RegionSummary } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import { apiErrorMessage } from '@/utils/axios'
import BuildingDamagePanel from './BuildingDamagePanel'
import LayerSwitcher from './LayerSwitcher'
import SeverityLegend from './SeverityLegend'
import TehsilDetailsPanel from './TehsilDetailsPanel'
import TehsilPopup, { type DistrictIdentity } from './TehsilPopup'

// Module 9.3 flood extent overlay. A strong blue, distinct from every severity
// fill underneath, so new water reads as water and not as another tier.
const FLOOD_EXTENT_COLOUR = '#1d4ed8'

function byRegion<T extends { region_id: string }>(rows: T[] | undefined): Map<string, T> | undefined {
  if (!rows) return undefined
  return new Map(rows.map((r) => [r.region_id, r]))
}

export default function TehsilMap({
  initialRegionId = null,
  initialLayer = null,
}: {
  /** District to select on open (from ?region=). Ignored if unknown. */
  initialRegionId?: string | null
  /** Layer to open on (from ?layer=). Ignored if not a known layer key. */
  initialLayer?: string | null
} = {}) {
  const geometry = useRegionGeometry()
  const drought = useDroughtScores()
  const regions = useLatestRegions()
  const flood = useHazards('flood')
  const heat = useHazards('heat_stress')
  const damage = useHazards('building_damage')
  const risk = useHazards('multi_hazard')
  const extent = useFloodExtent()

  // null until the user picks one; until then the map shows the first layer
  // that actually has data (see below).
  const [chosenLayer, setLayer] = useState<HazardLayerKey | null>(() =>
    initialLayer && HAZARD_LAYERS.some((l) => l.key === initialLayer) ? (initialLayer as HazardLayerKey) : null
  )
  // Falls back to the district last selected anywhere in the app, so moving
  // between the risk index, the drawer and the map keeps the same district.
  const rememberedRegionId = useGeovisionFilters((s) => s.selectedRegionId)
  const selectRegionGlobally = useGeovisionFilters((s) => s.selectRegion)
  const [selectedId, setSelectedId] = useState<string | null>(initialRegionId ?? rememberedRegionId)
  const [popupAt, setPopupAt] = useState<LatLng | null>(null)
  // A district handed over by link opens straight into its details.
  const [detailsOpen, setDetailsOpen] = useState(Boolean(initialRegionId))

  // Module 9.5 — building damage layer state.
  const [damageClasses, setDamageClasses] = useState<BuildingClass[]>(BUILDING_CLASSES)
  const [assessmentId, setAssessmentId] = useState<string | null>(null)
  const [building, setBuilding] = useState<{ assessmentId: string; buildingId: string } | null>(null)
  const damageActive = chosenLayer === 'damage'
  // A district's own assessments (history / event picker) once one is selected.
  const damageHistory = useDamageAssessments(damageActive ? selectedId : null)
  const buildingDamage = useBuildingDamageGeojson(
    {
      region_id: assessmentId ? undefined : selectedId ?? undefined,
      assessment_id: assessmentId ?? undefined,
      // All four chosen = no filter, so one request serves the default view.
      classification: damageClasses.length === BUILDING_CLASSES.length ? undefined : damageClasses,
    },
    damageActive
  )

  const data: LayerData = useMemo(
    () => ({
      drought: byRegion<DroughtScoreItem>(drought.data?.items),
      regions: byRegion<RegionSummary>(regions.data?.regions),
      ndviBands: regions.data?.classification?.ndvi,
      flood: byRegion<HazardRegion>(flood.data?.regions),
      heat: byRegion<HazardRegion>(heat.data?.regions),
      damage: byRegion<HazardRegion>(damage.data?.regions),
      risk: byRegion<HazardRegion>(risk.data?.regions),
    }),
    [drought.data, regions.data, flood.data, heat.data, damage.data, risk.data]
  )

  // A source that failed marks its layers unavailable with the real error.
  const views = useMemo(() => {
    const failures: Partial<Record<HazardLayerKey, string>> = {}
    if (drought.isError) failures.drought = failures.spi = apiErrorMessage(drought.error)
    if (regions.isError) failures.ndvi = failures.lst = failures.rain = apiErrorMessage(regions.error)
    if (flood.isError) failures.flood = apiErrorMessage(flood.error)
    if (heat.isError) failures.heat = apiErrorMessage(heat.error)
    if (damage.isError) failures.damage = apiErrorMessage(damage.error)
    if (risk.isError) failures.risk = apiErrorMessage(risk.error)
    return Object.fromEntries(
      HAZARD_LAYERS.map(({ key }) => {
        const view = buildLayerView(key, data)
        const failure = failures[key]
        return [
          key,
          failure
            ? { ...view, available: false, unavailableReason: `Could not load this layer: ${failure}` }
            : view,
        ]
      })
    ) as Record<HazardLayerKey, LayerView>
  }, [data, drought, regions, flood, heat, damage, risk])

  // Wait for the drought scores before choosing, so the map does not jump
  // from NDVI to Drought once they arrive.
  const layer: HazardLayerKey = chosenLayer ?? (drought.isLoading || regions.isLoading ? 'drought' : firstAvailableLayer(views))
  const view = views[layer]
  const layerLoading =
    ((layer === 'drought' || layer === 'spi') && drought.isLoading) ||
    ((layer === 'ndvi' || layer === 'lst' || layer === 'rain') && regions.isLoading) ||
    (layer === 'flood' && flood.isLoading) ||
    (layer === 'heat' && heat.isLoading) ||
    (layer === 'risk' && risk.isLoading)

  const features = useMemo(
    () => (geometry.data?.features ?? []) as FeatureCollection['features'],
    [geometry.data]
  )
  const identities = useMemo(() => {
    const map = new Map<string, DistrictIdentity>()
    for (const f of features) {
      const p = f.properties as unknown as RegionProps
      map.set(p.region_id, {
        regionId: p.region_id,
        name: p.name ?? p.district ?? p.region_id,
        province: p.province ?? null,
        district: p.district ?? null,
      })
    }
    return map
  }, [features])

  const selected = selectedId ? identities.get(selectedId) : undefined

  // Only on the flood layer, where new water is the question being asked.
  const extentGeojson = extent.data?.geojson as FeatureCollection | undefined
  const extentCount = extentGeojson?.features.length ?? 0
  const overlay =
    layer === 'flood' && extentGeojson && extentCount > 0
      ? { geojson: extentGeojson, key: String(extent.dataUpdatedAt), colour: FLOOD_EXTENT_COLOUR }
      : null
  const damageFeatures = (buildingDamage.data?.geojson?.features ?? []) as FeatureCollection['features']
  const damageOverlay =
    layer === 'damage' && damageFeatures.length > 0
      ? {
          geojson: { type: 'FeatureCollection', features: damageFeatures } as FeatureCollection,
          key: `${buildingDamage.dataUpdatedAt}:${damageClasses.join(',')}`,
          // Footprints are metres across: zoom in so they can be seen and selected.
          fitToOverlay: { maxZoom: 17 },
          styleFor: (props: Record<string, unknown>) => {
            const colour = CLASS_COLOUR[(props.classification as BuildingClass) ?? 'INSUFFICIENT_DATA']
            return { color: colour, weight: 0.8, fillColor: colour, fillOpacity: 0.85 }
          },
          onFeatureClick: (props: Record<string, unknown>) => {
            setBuilding({ assessmentId: String(props.assessment_id), buildingId: String(props.building_id) })
            setSelectedId(String(props.region_id))
            setPopupAt(null)
            setDetailsOpen(true)
          },
        }
      : null
  // The district's latest run explains an empty layer (insufficient SAR, failure...).
  const latestRun = damageHistory.data?.assessments?.[0]
  const damageNote =
    layer !== 'damage'
      ? null
      : buildingDamage.isLoading
        ? 'Processing building damage assessment...'
        : buildingDamage.isError
          ? `Damage assessment could not be completed: ${apiErrorMessage(buildingDamage.error)}`
          : damageFeatures.length > 0
            ? `${damageFeatures.length.toLocaleString()} buildings${selected ? ` in ${selected.name}` : ''} · Sentinel-1 pre/post-flood backscatter change`
            : latestRun && latestRun.status !== 'ok' && latestRun.status !== 'partial'
              ? assessmentStatusText(latestRun.status, latestRun.status_detail)
              : 'No building damage assessment is available for this event.'
  const extentDates = (extent.data?.regions ?? []).map((r) => r.observation_date).sort()
  const extentNote =
    layer !== 'flood'
      ? null
      : extent.isError
        ? `Flood extent could not be loaded: ${apiErrorMessage(extent.error)}`
        : extentCount > 0
          ? `Blue: newly inundated area (Sentinel-1, pre-flood vs during-flood), ${
              extentDates[0] === extentDates[extentDates.length - 1]
                ? extentDates[0]
                : `${extentDates[0]} to ${extentDates[extentDates.length - 1]}`
            }`
          : extent.isLoading
            ? null
            : 'No flood extent has been computed yet; district colours show flood severity only.'

  if (geometry.isLoading) {
    return (
      <div className="rounded border border-line bg-surface">
        <p className="px-4 pt-4 text-sm text-content-muted">Loading district data…</p>
        <PanelLoading rows={6} />
      </div>
    )
  }
  if (geometry.isError) {
    return (
      <div className="rounded border border-line bg-surface">
        <ErrorState
          title="Unable to load district data."
          message={apiErrorMessage(geometry.error)}
          onRetry={() => geometry.refetch()}
        />
      </div>
    )
  }
  if (features.length === 0) {
    return (
      <div className="rounded border border-line bg-surface">
        <EmptyState
          title="No district data available."
          description="The backend returned no district boundaries. Boundaries are exported from the same FAO GAUL source the ingestion pipeline uses."
        />
      </div>
    )
  }

  const select = (id: string | null, at: LatLng | null) => {
    setBuilding(null)
    setAssessmentId(null)
    setSelectedId(id)
    selectRegionGlobally(id)
    setPopupAt(id ? at : null)
    if (!id) setDetailsOpen(false)
  }

  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <LayerSwitcher active={layer} onChange={setLayer} views={views} />
          <p className="text-caption text-content-subtle">
            {features.length} districts · click a district for details
          </p>
        </div>
        {damageNote && (
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label="Building damage classes" className="flex flex-wrap gap-1">
              {BUILDING_CLASSES.map((c) => {
                const on = damageClasses.includes(c)
                return (
                  <button
                    key={c}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setDamageClasses((prev) =>
                        on ? (prev.length > 1 ? prev.filter((x) => x !== c) : prev) : [...prev, c]
                      )
                    }
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-caption transition-colors',
                      on ? 'border-line-strong bg-surface text-content' : 'border-line text-content-subtle opacity-60'
                    )}
                  >
                    <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm" style={{ background: CLASS_COLOUR[c] }} />
                    {CLASS_LABEL[c]}
                  </button>
                )
              })}
            </div>
            {selected && (damageHistory.data?.assessments?.length ?? 0) > 1 && (
              <select
                aria-label="Damage assessment"
                value={assessmentId ?? ''}
                onChange={(e) => setAssessmentId(e.target.value || null)}
                className="h-7 rounded border border-line-strong bg-surface px-2 text-caption text-content"
              >
                <option value="">Latest assessment</option>
                {damageHistory.data!.assessments.map((a) => (
                  <option key={a.assessment_id} value={a.assessment_id}>
                    {(a.flood_extent_date ?? a.started_at.slice(0, 10))}
                    {a.event_id ? ` · ${a.event_id}` : ''} · {a.status}
                  </option>
                ))}
              </select>
            )}
            <p role="status" className="text-caption text-content-muted">{damageNote}</p>
          </div>
        )}
        {extentNote && (
          <p className="flex items-center gap-2 text-caption text-content-muted">
            {overlay && (
              <span
                aria-hidden="true"
                className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
                style={{ background: FLOOD_EXTENT_COLOUR }}
              />
            )}
            {extentNote}
          </p>
        )}

        <div className="relative h-[60vh] min-h-[22rem] overflow-hidden rounded border border-line lg:h-[calc(100vh-25.5rem)]">
          <ChoroplethMapLazy
            geojson={geometry.data as unknown as FeatureCollection}
            colourFor={view.colourFor}
            labelFor={(p) => `${p.name ?? p.region_id}: ${view.valueText(p.region_id)}`}
            selectedId={selectedId}
            onSelect={select}
            styleKey={`${layer}:${view.valueCount}:${layerLoading}`}
            ariaLabel={`District map, ${view.label} layer`}
            overlay={damageOverlay ?? overlay}
            popup={
              selected && popupAt
                ? {
                    at: popupAt,
                    content: (
                      <TehsilPopup
                        identity={selected}
                        layerLabel={view.label}
                        layerValue={view.valueText(selected.regionId)}
                        drought={data.drought?.get(selected.regionId)}
                        flood={data.flood?.get(selected.regionId)}
                        heat={data.heat?.get(selected.regionId)}
                        risk={data.risk?.get(selected.regionId)}
                        onOpenDetails={() => setDetailsOpen(true)}
                      />
                    ),
                  }
                : null
            }
            onPopupClose={() => setPopupAt(null)}
          />

          {/* The area-level district colouring may be empty while building-level
              results exist; then the buildings are the answer, not an error. */}
          {(layerLoading || (!view.available && !(layer === 'damage' && damageFeatures.length > 0))) && (
            <div
              role="status"
              className="pointer-events-none absolute inset-x-3 top-3 z-[400] flex items-start gap-2 rounded border border-line bg-surface/95 p-2.5 text-caption text-content-muted shadow-sm"
            >
              {layerLoading ? (
                <span>Loading {view.label} layer…</span>
              ) : (
                <>
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sev-watch" />
                  <span>
                    <strong className="text-content">{view.label} layer unavailable.</strong> {view.unavailableReason}
                  </span>
                </>
              )}
            </div>
          )}

          <div className="absolute bottom-3 left-3 z-[400] max-w-[calc(100%-1.5rem)] sm:max-w-md">
            <SeverityLegend view={view} />
          </div>
        </div>
      </div>

      {(selected || building) && (
        <aside
          className={cn(
            'rounded border border-line bg-surface',
            // Desktop: a column beside the map. Phones: a bottom sheet, shown
            // once the user asks for details from the popup.
            'lg:static lg:block lg:h-[calc(100vh-23.5rem)] lg:w-[22rem] lg:shrink-0',
            detailsOpen
              ? 'fixed inset-x-0 bottom-0 z-drawer block max-h-[75vh] rounded-b-none shadow-xl lg:max-h-none lg:rounded-b lg:shadow-none'
              : 'hidden'
          )}
        >
          {building ? (
            <BuildingDamagePanel
              assessmentId={building.assessmentId}
              buildingId={building.buildingId}
              onBack={() => setBuilding(null)}
              onClose={() => {
                setBuilding(null)
                select(null, null)
              }}
            />
          ) : selected ? (
            <TehsilDetailsPanel
              identity={selected}
              flood={data.flood?.get(selected.regionId)}
              heat={data.heat?.get(selected.regionId)}
              risk={data.risk?.get(selected.regionId)}
              onClose={() => select(null, null)}
            />
          ) : null}
        </aside>
      )}
    </div>
  )
}
