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
//
// The same layers draw on a flat Leaflet map (2D) or a tiltable MapLibre map
// (3D) over the same boundaries; the legend in the top-right corner is built
// from the same LayerView the map colours with, so it always describes the
// layer on screen.
import type { FeatureCollection } from 'geojson'
import type { LatLng } from 'leaflet'
import { ArrowLeft, Footprints, LocateFixed, MapPin, Maximize, Minimize, RotateCcw, Search } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'

import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import type { RegionProps } from '@/components/map/ChoroplethMap'
import DistrictMap3DLazy from '@/components/map/DistrictMap3DLazy'
import {
  BASEMAP_STYLES,
  fillOpacityFor,
  isBasemapStyle,
  type BasemapStyle,
} from '@/components/map/basemapUrls'
import MapLegendStack from '@/components/map/MapLegend'
import StreetViewPanel, { type StreetViewPoint } from '@/components/map/StreetViewPanel'
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/States'
import {
  useFloodExtent,
  useHazards,
  useRegionGeometry,
} from '@/hooks/useGeovision'
import { useDroughtScores, useLatestRegions } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { districtsFrom, labelPoint, shortName } from '@/lib/districtGeometry'
import {
  buildLayerView,
  firstAvailableLayer,
  HAZARD_LAYERS,
  type HazardLayerKey,
  type LayerData,
  type LayerView,
} from '@/lib/hazardLayers'
import { TERRAIN_EXAGGERATION } from '@/lib/map3d'
import {
  floodExtentLegend,
  legendForView,
  pointsLegend,
  reliefLegend,
  type MapLegendSpec,
} from '@/lib/mapLegends'
import type { HazardRegion, RegionSummary } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import type { IncidentFocus } from '@/lib/incidentFocus'
import { apiErrorMessage } from '@/utils/axios'
import LayerSwitcher from './LayerSwitcher'
import TehsilDetailsPanel from './TehsilDetailsPanel'
import TehsilPopup, { type DistrictIdentity } from './TehsilPopup'
import { useMapPoints, useMyLocation } from './useMapPoints'

// Module 9.3 flood extent overlay. A strong blue, distinct from every severity
// fill underneath, so new water reads as water and not as another tier.
const FLOOD_EXTENT_COLOUR = '#1d4ed8'

function byRegion<T extends { region_id: string }>(rows: T[] | undefined): Map<string, T> | undefined {
  if (!rows) return undefined
  return new Map(rows.map((r) => [r.region_id, r]))
}

export type MapDimension = '2d' | '3d'

const BASEMAP_STORAGE_KEY = 'gv.map.basemap'

export default function TehsilMap({
  initialRegionId = null,
  initialLayer = null,
  initialDimension = '2d',
  incident = null,
}: {
  /** District to select on open (from ?region=). Ignored if unknown. */
  initialRegionId?: string | null
  /** Layer to open on (from ?layer=). Ignored if not a known layer key. */
  initialLayer?: string | null
  /** Flat or 3D map on open (from ?dim=). */
  initialDimension?: MapDimension
  /** A field incident to centre on, mark, and open Street View at (from "Analyze on Map"). */
  incident?: IncidentFocus | null
} = {}) {
  const geometry = useRegionGeometry()
  const drought = useDroughtScores()
  const regions = useLatestRegions()
  const flood = useHazards('flood')
  const heat = useHazards('heat_stress')
  const crop = useHazards('crop_stress')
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
  const [detailsOpen, setDetailsOpen] = useState(Boolean(initialRegionId) || Boolean(incident?.streetView))
  const [dimension, setDimension] = useState<MapDimension>(initialDimension)
  // 3D options: data columns on by default, measured terrain off (it is
  // another set of tiles to fetch, and columns over relief are harder to read).
  const [columns, setColumns] = useState(true)
  const [terrain, setTerrain] = useState(false)
  const [query, setQuery] = useState('')

  // Map controls. The basemap choice is remembered on this device.
  const [basemap, setBasemap] = useState<BasemapStyle>('default')
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(BASEMAP_STORAGE_KEY)
      if (isBasemapStyle(saved)) setBasemap(saved)
    } catch {
      // Storage blocked (private mode): the default basemap is fine.
    }
  }, [])
  const chooseBasemap = (style: BasemapStyle) => {
    setBasemap(style)
    try {
      window.localStorage.setItem(BASEMAP_STORAGE_KEY, style)
    } catch {
      // Not remembered; still applied.
    }
  }
  const [boundaries, setBoundaries] = useState(true)
  const [province, setProvince] = useState('')
  const [streetView, setStreetView] = useState(Boolean(incident?.streetView))
  const [clickedAt, setClickedAt] = useState<LatLng | null>(null)
  // Bumped by "Reset view": remounting the map refits it to what is shown.
  const [resetCount, setResetCount] = useState(0)
  const frame = useRef<HTMLDivElement | null>(null)
  const [fullscreen, setFullscreen] = useState(false)
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === frame.current && frame.current !== null)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.()
    else void frame.current?.requestFullscreen?.()
  }

  const data: LayerData = useMemo(
    () => ({
      drought: byRegion<DroughtScoreItem>(drought.data?.items),
      regions: byRegion<RegionSummary>(regions.data?.regions),
      ndviBands: regions.data?.classification?.ndvi,
      flood: byRegion<HazardRegion>(flood.data?.regions),
      heat: byRegion<HazardRegion>(heat.data?.regions),
      crop: byRegion<HazardRegion>(crop.data?.regions),
      risk: byRegion<HazardRegion>(risk.data?.regions),
      riskBands: risk.data?.classification?.bands,
    }),
    [drought.data, regions.data, flood.data, heat.data, crop.data, risk.data]
  )

  // A source that failed marks its layers unavailable with the real error.
  const views = useMemo(() => {
    const failures: Partial<Record<HazardLayerKey, string>> = {}
    if (drought.isError) failures.drought = failures.spi = apiErrorMessage(drought.error)
    if (regions.isError) failures.ndvi = failures.lst = failures.rain = apiErrorMessage(regions.error)
    if (flood.isError) failures.flood = apiErrorMessage(flood.error)
    if (heat.isError) failures.heat = apiErrorMessage(heat.error)
    if (crop.isError) failures.crop = apiErrorMessage(crop.error)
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
  }, [data, drought, regions, flood, heat, crop, risk])

  // Wait for the drought scores before choosing, so the map does not jump
  // from NDVI to Drought once they arrive.
  const layer: HazardLayerKey = chosenLayer ?? (drought.isLoading || regions.isLoading ? 'drought' : firstAvailableLayer(views))
  const view = views[layer]
  const layerLoading =
    ((layer === 'drought' || layer === 'spi') && drought.isLoading) ||
    ((layer === 'ndvi' || layer === 'lst' || layer === 'rain') && regions.isLoading) ||
    (layer === 'flood' && flood.isLoading) ||
    (layer === 'heat' && heat.isLoading) ||
    (layer === 'crop' && crop.isLoading) ||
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

  // Province filter: the maps draw (and fit to) only that province's districts.
  const provinces = useMemo(
    () =>
      Array.from(new Set(Array.from(identities.values()).map((d) => d.province).filter((p): p is string => Boolean(p)))).sort(),
    [identities]
  )
  const shownGeojson = useMemo<FeatureCollection | undefined>(() => {
    if (!geometry.data) return undefined
    if (!province) return geometry.data as unknown as FeatureCollection
    return {
      type: 'FeatureCollection',
      features: features.filter((f) => (f.properties as unknown as RegionProps).province === province),
    }
  }, [geometry.data, features, province])

  // Street-level view: the point clicked on the 2D map, else the selected
  // district's interior label point.
  const districtShapes = useMemo(() => new Map(districtsFrom(geometry.data as unknown as FeatureCollection).map((d) => [d.id, d])), [geometry.data])
  const points = useMapPoints(districtShapes, province)
  const [markers, setMarkers] = useState(true)
  const [density, setDensity] = useState(false)
  const { me, locating, problem: locationProblem, locate, clear: clearLocation } = useMyLocation(districtShapes)

  // An incident's exact point wins until the user clicks somewhere else.
  const streetPoint: StreetViewPoint | null = useMemo(() => {
    if (clickedAt) return { lat: clickedAt.lat, lng: clickedAt.lng, label: selected ? `Clicked point in ${selected.name}` : 'Clicked point' }
    if (incident) return { lat: incident.lat, lng: incident.lng, label: incident.label }
    const shape = selectedId ? districtShapes.get(selectedId) : undefined
    if (!shape) return null
    const [lng, lat] = labelPoint(shape)
    return { lat, lng, label: `Centre of ${shape.name}` }
  }, [clickedAt, incident, selected, selectedId, districtShapes])

  // Search: every district shown, by its full and short name, sorted for the list.
  const searchable = useMemo(
    () =>
      Array.from(identities.values())
        .filter((d) => !province || d.province === province)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [identities, province]
  )
  const findDistrict = (text: string, partial: boolean): DistrictIdentity | undefined => {
    const q = text.trim().toLowerCase()
    if (!q) return undefined
    const exact = searchable.find((d) => d.name.toLowerCase() === q || shortName(d.name).toLowerCase() === q)
    if (exact || !partial) return exact
    return searchable.find((d) => d.name.toLowerCase().includes(q))
  }

  // Only on the flood layer, where new water is the question being asked.
  const extentGeojson = extent.data?.geojson as FeatureCollection | undefined
  const extentCount = extentGeojson?.features.length ?? 0
  const overlay =
    layer === 'flood' && extentGeojson && extentCount > 0
      ? { geojson: extentGeojson, key: String(extent.dataUpdatedAt), colour: FLOOD_EXTENT_COLOUR }
      : null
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

  // One legend card per thing drawn: the layer, then each overlay, then what
  // the 3D encodings mean.
  const legends: MapLegendSpec[] = [legendForView(view, { loading: layerLoading })]
  if (overlay) {
    legends.push(
      floodExtentLegend({
        colour: FLOOD_EXTENT_COLOUR,
        thresholdDb: extent.data?.provenance?.threshold_db,
        dates: extentDates,
      })
    )
  }
  const pointCard = pointsLegend({
    alerts: points.filter((p) => p.kind === 'alert').length,
    reports: points.filter((p) => p.kind === 'report').length,
    markers,
    heat: density,
  })
  if (pointCard) legends.push(pointCard)
  const columnHeights = dimension === '3d' && columns && view.available ? view.height : null
  if (dimension === '3d') {
    const relief = reliefLegend({
      columns: columnHeights,
      terrain: terrain ? { exaggeration: TERRAIN_EXAGGERATION } : null,
    })
    if (relief) legends.push(relief)
  }

  if (geometry.isLoading) {
    return (
      <div className="rounded border border-line bg-surface">
        <p className="px-4 pt-4 text-sm text-content-muted" role="status">Loading district data…</p>
        <div className="p-4"><Skeleton className="h-[60vh] w-full" /></div>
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
    setClickedAt(id ? at : null)
    setSelectedId(id)
    selectRegionGlobally(id)
    setPopupAt(id ? at : null)
    if (!id) setDetailsOpen(false)
  }
  // Selections without a click point (search, the 3D map) have no popup to
  // open details from, so they open the details directly.
  const selectAndOpen = (id: string | null) => {
    select(id, null)
    if (id) setDetailsOpen(true)
  }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const hit = findDistrict(query, true)
    if (hit) {
      setQuery(hit.name)
      selectAndOpen(hit.regionId)
    }
  }

  // The heatmap's colours are lost over a strong fill, so the districts step back.
  const districtOpacity = density && points.length > 0 ? 0.2 : fillOpacityFor(basemap)

  const toggle = (on: boolean) =>
    cn(
      'px-2.5 py-1 text-caption font-medium border-r last:border-r-0 border-line-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand',
      on ? 'bg-content text-content-inverse' : 'bg-surface text-content-muted hover:bg-surface-sunken'
    )

  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <LayerSwitcher active={layer} onChange={setLayer} views={views} />
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-content-subtle"
              />
              <label htmlFor="gv-district-search" className="sr-only">
                Find a district
              </label>
              <input
                id="gv-district-search"
                type="search"
                list="gv-district-names"
                autoComplete="off"
                placeholder="Find district…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  // A pick from the suggestion list is an exact name.
                  const hit = findDistrict(e.target.value, false)
                  if (hit && hit.regionId !== selectedId) selectAndOpen(hit.regionId)
                }}
                onKeyDown={onSearchKey}
                className="h-7 w-44 rounded border border-line-strong bg-surface pl-7 pr-2 text-caption text-content placeholder:text-content-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              />
              <datalist id="gv-district-names">
                {searchable.map((d) => (
                  <option key={d.regionId} value={d.name}>
                    {d.province ?? ''}
                  </option>
                ))}
              </datalist>
            </div>
            <div role="group" aria-label="Map dimension" className="inline-flex overflow-hidden rounded border border-line-strong">
              {(['2d', '3d'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={dimension === d}
                  onClick={() => {
                    setDimension(d)
                    // Keep the choice in the address, like the view and layer.
                    const params = new URLSearchParams(window.location.search)
                    params.set('dim', d)
                    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}`)
                  }}
                  className={toggle(dimension === d)}
                >
                  {d.toUpperCase()}
                </button>
              ))}
            </div>
            {dimension === '3d' && (
              <div role="group" aria-label="3D options" className="inline-flex overflow-hidden rounded border border-line-strong">
                <button
                  type="button"
                  aria-pressed={columns}
                  onClick={() => setColumns((v) => !v)}
                  title="Raise each district by the active layer's value (a data encoding, not elevation)"
                  className={toggle(columns)}
                >
                  Data columns
                </button>
                <button
                  type="button"
                  aria-pressed={terrain}
                  onClick={() => setTerrain((v) => !v)}
                  title="Measured terrain elevation (AWS Terrain Tiles, SRTM-based)"
                  className={toggle(terrain)}
                >
                  3D relief
                </button>
              </div>
            )}
          </div>
        </div>
        <div role="toolbar" aria-label="Map controls" className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1 text-caption text-content-muted">
            Province
            <select
              aria-label="Province filter"
              value={province}
              onChange={(e) => {
                const next = e.target.value
                setProvince(next)
                // A district outside the chosen province is no longer on the map.
                if (next && selected && selected.province !== next) select(null, null)
              }}
              className="gv-select h-7 rounded border border-line-strong bg-surface pl-2 pr-7 text-caption text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <option value="">All provinces</option>
              {provinces.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <div role="group" aria-label="Map style" className="inline-flex overflow-hidden rounded border border-line-strong">
            {BASEMAP_STYLES.map((b) => (
              <button
                key={b.key}
                type="button"
                aria-pressed={basemap === b.key}
                title={b.description}
                onClick={() => chooseBasemap(b.key)}
                className={toggle(basemap === b.key)}
              >
                {b.label}
              </button>
            ))}
          </div>
          <div role="group" aria-label="Map tools" className="inline-flex overflow-hidden rounded border border-line-strong">
            <button
              type="button"
              aria-pressed={boundaries}
              onClick={() => setBoundaries((v) => !v)}
              title="Show or hide district and province boundary lines"
              className={toggle(boundaries)}
            >
              Boundaries
            </button>
            <button
              type="button"
              aria-pressed={markers && points.length > 0}
              disabled={points.length === 0}
              onClick={() => setMarkers((v) => !v)}
              title={points.length ? 'Active alerts and field reports' : 'No active alerts or field reports to show'}
              className={cn(toggle(markers && points.length > 0), 'disabled:opacity-50')}
            >
              Markers <span className="gv-numeric">{points.length}</span>
            </button>
            <button
              type="button"
              aria-pressed={density && points.length > 0}
              disabled={points.length === 0}
              onClick={() => setDensity((v) => !v)}
              title="Where alerts and field reports are densest"
              className={cn(toggle(density && points.length > 0), 'disabled:opacity-50')}
            >
              Heatmap
            </button>
            <button
              type="button"
              onClick={locate}
              disabled={locating}
              title="Centre the map on where you are"
              className={cn(toggle(me !== null), 'inline-flex items-center gap-1 disabled:opacity-50')}
            >
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              {locating ? 'Locating' : 'My location'}
            </button>
            <button
              type="button"
              aria-pressed={streetView}
              onClick={() => {
                setStreetView((v) => !v)
                setDetailsOpen(true)
              }}
              title="Street-level imagery (Google Street View) at the clicked point or the selected district"
              className={cn(toggle(streetView), 'inline-flex items-center gap-1')}
            >
              <Footprints className="h-3.5 w-3.5" aria-hidden="true" />
              Street level
            </button>
            <button
              type="button"
              onClick={() => {
                select(null, null)
                clearLocation()
                setResetCount((n) => n + 1)
              }}
              title="Clear the selection and fit the map to the districts shown"
              className={cn(toggle(false), 'inline-flex items-center gap-1')}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Reset view
            </button>
            <button
              type="button"
              aria-pressed={fullscreen}
              onClick={toggleFullscreen}
              title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen'}
              className={cn(toggle(fullscreen), 'inline-flex items-center gap-1')}
            >
              {fullscreen ? <Minimize className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize className="h-3.5 w-3.5" aria-hidden="true" />}
              {fullscreen ? 'Exit full screen' : 'Full screen'}
            </button>
          </div>
        </div>
        {incident && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-sev-critical/40 bg-sev-critical-soft px-3 py-2 text-caption"
          >
            <span className="inline-flex items-center gap-1.5 font-medium text-content">
              <MapPin className="h-3.5 w-3.5 text-sev-critical" aria-hidden="true" />
              Analysing {incident.label} · {incident.lat.toFixed(5)}, {incident.lng.toFixed(5)}
            </span>
            <span className="inline-flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setClickedAt(null)
                  setStreetView(true)
                  setDetailsOpen(true)
                }}
                className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
              >
                <Footprints className="h-3.5 w-3.5" aria-hidden="true" />
                Street View at incident
              </button>
              {incident.reportId && (
                <Link
                  href={`/admin/field-reports/review?id=${encodeURIComponent(incident.reportId)}`}
                  className="inline-flex items-center gap-1 font-medium text-brand hover:underline"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back to incident review
                </Link>
              )}
            </span>
          </div>
        )}
        <p className="text-caption text-content-subtle">
          {shownGeojson?.features.length ?? 0} districts{province ? ` in ${province}` : ''} · click a district for details
          {dimension === '3d' && ' · drag with right mouse button or two fingers to rotate and tilt'}
        </p>
        {/* When the extent is drawn, its legend card explains it; this line is
            for the cases with nothing to draw (none computed, or an error). */}
        {locationProblem && <p role="status" className="text-caption font-medium text-sev-high">{locationProblem}</p>}
        {extentNote && !overlay && <p className="text-caption text-content-muted">{extentNote}</p>}

        <div
          ref={frame}
          className="relative isolate h-[60vh] min-h-[22rem] overflow-hidden rounded border border-line bg-surface lg:h-[calc(100vh-20rem)]"
        >
          {dimension === '3d' ? (
            <DistrictMap3DLazy
              key={`3d:${province}:${resetCount}`}
              geojson={shownGeojson as FeatureCollection}
              basemap={basemap}
              fillOpacity={districtOpacity}
              boundaries={boundaries}
              colourFor={view.colourFor}
              height={columnHeights}
              terrain={terrain}
              labelFor={(p) => `${p.name ?? p.region_id}: ${view.valueText(p.region_id)}`}
              selectedId={selectedId}
              onSelect={selectAndOpen}
              styleKey={`${layer}:${view.valueCount}:${layerLoading}:${columnHeights ? 'c' : 'f'}`}
              ariaLabel={`3D district map, ${view.label} layer`}
              // No WebGL on this device: fall back to the flat map rather
              // than leave an explanation where the map should be.
              onUnavailable={() => setDimension('2d')}
              overlay={overlay}
              points={markers ? points : undefined}
              heat={density ? points : undefined}
              focusPoint={me}
            />
          ) : (
            <ChoroplethMapLazy
              key={`2d:${province}:${resetCount}`}
              geojson={shownGeojson as FeatureCollection}
              basemap={basemap}
              fillOpacity={districtOpacity}
              boundaries={boundaries}
              colourFor={view.colourFor}
              labelFor={(p) => `${p.name ?? p.region_id}: ${view.valueText(p.region_id)}`}
              selectedId={selectedId}
              onSelect={select}
              styleKey={`${layer}:${view.valueCount}:${layerLoading}`}
              ariaLabel={`District map, ${view.label} layer`}
              points={markers ? points : undefined}
              heat={density ? points : undefined}
              focusPoint={me ?? (incident && resetCount === 0 ? { lat: incident.lat, lng: incident.lng, label: incident.label } : null)}
              overlay={overlay}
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
          )}

          {/* Top-right: one card per layer drawn. An empty layer's card says why,
              with no colour key; the 2D zoom and 3D camera controls sit on the left. */}
          <MapLegendStack legends={legends} />
        </div>
      </div>

      {(selected || streetView) && (
        <aside
          className={cn(
            'rounded border border-line bg-surface',
            // Desktop: a column beside the map. Phones: a bottom sheet, shown
            // once the user asks for details from the popup.
            'lg:static lg:block lg:h-[calc(100vh-18rem)] lg:w-[22rem] lg:shrink-0',
            detailsOpen
              ? 'fixed inset-x-0 bottom-0 z-drawer block max-h-[75vh] rounded-b-none shadow-xl lg:max-h-none lg:rounded-b lg:shadow-none'
              : 'hidden'
          )}
        >
          {streetView ? (
            <StreetViewPanel point={streetPoint} onClose={() => setStreetView(false)} />
          ) : selected ? (
            <TehsilDetailsPanel
              identity={selected}
              flood={data.flood?.get(selected.regionId)}
              heat={data.heat?.get(selected.regionId)}
              crop={data.crop?.get(selected.regionId)}
              risk={data.risk?.get(selected.regionId)}
              onClose={() => select(null, null)}
            />
          ) : null}
        </aside>
      )}
    </div>
  )
}
