// packages/dashboard/src/components/map/ChoroplethMap.tsx
'use client'

// Generic district choropleth: the shared map infrastructure for the drought
// map (F2) and the risk map (F5). It knows nothing about hazards. Callers pass
// a colour function and get click/select/popup behaviour for free.
//
// Leaflet, not Google Maps: the project already ships Leaflet (react-leaflet,
// shared Esri basemap in Basemap.tsx) for the GIS command centre, no Google Maps key exists in any
// environment, and a second map library would double the map code to maintain.
// Boundaries come from the backend (/geovision/regions/geometry, the same GAUL
// source the ingestion ROI uses). Nothing geographic is hardcoded here.
//
// Load through ChoroplethMapLazy: Leaflet touches `window` at import time and
// this app is a static export.
import 'leaflet/dist/leaflet.css'

import type { Feature, FeatureCollection, Geometry } from 'geojson'
import type { Layer, LatLng, LeafletMouseEvent, PathOptions } from 'leaflet'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { CircleMarker, GeoJSON, Pane, Popup, Tooltip, useMap } from 'react-leaflet'
import SafeMapContainer from '@/components/map/SafeMapContainer'

import Basemap from '@/components/map/Basemap'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import { ClusterMarkers, HeatLayer } from '@/components/map/PointsLayer'
import type { MapPoint } from '@/lib/mapPoints'

import { STEP_COLOURS } from '@/lib/severity'

const PAKISTAN_CENTER: [number, number] = [30.4, 69.3]
const PAKISTAN_ZOOM = 5
// Outline for hover and selection: brand cyan reads on both the light and the
// dark basemap, where the old near-black outline vanished.
const HIGHLIGHT = '#0ea5e9'

const RENDERABLE = new Set([
  'Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon',
])

export interface RegionProps {
  region_id: string
  name?: string
  province?: string | null
  district?: string | null
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Screen out geometry Leaflet cannot render. A bad feature must cost one
 *  district, not the whole page (see GisMap for the incident this prevents). */
export function renderableFeatures(geojson: FeatureCollection | undefined): FeatureCollection {
  const features = (geojson?.features ?? []).filter((f) => {
    const type = (f?.geometry as { type?: string } | null)?.type
    return Boolean(type && RENDERABLE.has(type))
  })
  return { type: 'FeatureCollection', features }
}

/** Fit the view to every district once the boundaries arrive, so the country
 *  fills the map at any container size instead of a fixed zoom leaving it a
 *  small shape in a large frame. Runs once per boundary set; after that the
 *  user owns the view. */
function FitCountry({ geojson, disabled = false }: { geojson: FeatureCollection; disabled?: boolean }) {
  const map = useMap()
  const fitted = useRef<number>(0)
  useEffect(() => {
    const n = geojson.features.length
    if (disabled || n === 0 || fitted.current === n) return
    void import('leaflet').then((L) => {
      const bounds = L.geoJSON(geojson as FeatureCollection).getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [16, 16] })
        fitted.current = n
      }
    })
  }, [geojson, map, disabled])
  return null
}

function FocusRegion({
  geojson,
  regionId,
  skipInitial = false,
  suppress = false,
}: {
  geojson: FeatureCollection
  regionId: string | null
  /** Leave the district selected on open unfitted (a focus point owns the view). */
  skipInitial?: boolean
  /** A focus point owns the view now: note the district but do not fit it. */
  suppress?: boolean
}) {
  const map = useMap()
  const last = useRef<string | null>(skipInitial ? regionId : null)
  useEffect(() => {
    if (!regionId || last.current === regionId) return
    if (suppress) {
      last.current = regionId
      return
    }
    const feature = geojson.features.find(
      (f) => (f.properties as RegionProps | null)?.region_id === regionId
    )
    if (!feature) return
    void import('leaflet').then((L) => {
      const bounds = L.geoJSON(feature as Feature).getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [40, 40], maxZoom: 8 })
        last.current = regionId
      }
    })
  }, [geojson, regionId, map, suppress])
  return null
}

/** A place to centre on and mark, such as a field incident. */
export interface FocusPoint {
  lat: number
  lng: number
  label: string
  /** Leaflet zoom; street scale by default. */
  zoom?: number
  /** Mark the point without moving the map (it was just clicked there). */
  keepView?: boolean
}

export const FOCUS_ZOOM = 14

/** Centre on the focus point once per point, after the country fit would run. */
function FocusOnPoint({ point }: { point: FocusPoint }) {
  const map = useMap()
  const last = useRef<string | null>(null)
  useEffect(() => {
    const key = `${point.lat},${point.lng}`
    if (last.current === key) return
    last.current = key
    if (point.keepView) return
    map.setView([point.lat, point.lng], point.zoom ?? FOCUS_ZOOM)
  }, [point, map])
  return null
}

export interface ChoroplethMapProps {
  geojson: FeatureCollection
  /** Fill for a region; null = no data (grey). */
  colourFor: (regionId: string) => string | null
  /** One-line hover label (plain text; escaped here). */
  labelFor?: (props: RegionProps) => string
  selectedId: string | null
  onSelect: (regionId: string | null, at: LatLng | null) => void
  /** Popup content for the selected region, anchored where it was clicked. */
  popup?: { at: LatLng; content: ReactNode } | null
  onPopupClose?: () => void
  /** Changes whenever colours change; forces the layer to restyle. */
  styleKey: string
  /** Regions outside the active filter recede instead of vanishing. */
  dimmed?: (regionId: string) => boolean
  ariaLabel: string
  /** Extra geometry drawn above the districts (flood extent). Not interactive unless `onFeatureClick` is given, so by default
   *  clicks still reach the district underneath. */
  overlay?: MapOverlay | null
  /** Basemap tiles under the districts. Defaults to the theme's grey canvas. */
  basemap?: BasemapStyle
  /** District fill opacity; lighter over imagery so the ground shows through. */
  fillOpacity?: number
  /** Draw district boundary lines. The selected district is always outlined. */
  boundaries?: boolean
  /** No fill: each district is drawn as a thick border in its colour, so the
   *  basemap (streets, imagery) stays visible inside it. */
  outline?: boolean
  /** Centre and zoom here on open, with a marker, instead of fitting the country. */
  focusPoint?: FocusPoint | null
  /** Alerts and reports, grouped into numbered markers. */
  points?: MapPoint[]
  /** Where points are densest, under the markers. */
  heat?: MapPoint[]
}

export interface MapOverlay {
  geojson: FeatureCollection
  key: string
  /** Uniform colour, or per-feature styling via `styleFor`. */
  colour?: string
  styleFor?: (props: Record<string, unknown>) => PathOptions
  onFeatureClick?: (props: Record<string, unknown>) => void
  /** Zoom to the overlay whenever its key changes. Building footprints are
   *  sub-pixel at country zoom, so they cannot be seen or clicked there. */
  fitToOverlay?: { maxZoom: number }
}

function FitOverlay({ geojson, fitKey, maxZoom }: { geojson: FeatureCollection; fitKey: string; maxZoom: number }) {
  const map = useMap()
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!geojson.features.length || last.current === fitKey) return
    void import('leaflet').then((L) => {
      const bounds = L.geoJSON(geojson).getBounds()
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [40, 40], maxZoom })
        last.current = fitKey
      }
    })
  }, [geojson, fitKey, maxZoom, map])
  return null
}

export default function ChoroplethMap({
  geojson,
  colourFor,
  labelFor,
  selectedId,
  onSelect,
  popup,
  onPopupClose,
  styleKey,
  dimmed,
  ariaLabel,
  overlay,
  basemap = 'default',
  fillOpacity = 0.78,
  boundaries = true,
  outline = false,
  focusPoint = null,
  points,
  heat,
}: ChoroplethMapProps) {
  const safe = useMemo(() => renderableFeatures(geojson), [geojson])
  const safeOverlay = useMemo(
    () => (overlay ? renderableFeatures(overlay.geojson) : null),
    [overlay]
  )

  function style(feature?: Feature<Geometry, Record<string, unknown>>): PathOptions {
    const id = String(feature?.properties?.region_id ?? '')
    const isDimmed = dimmed?.(id) ?? false
    const selected = id === selectedId
    if (outline) {
      const colour = colourFor(id) ?? STEP_COLOURS.unknown
      return {
        // A fill of zero opacity, not fill: false, so a click inside the district still selects it.
        fillColor: colour,
        fillOpacity: 0,
        color: colour,
        weight: selected ? 5 : 3,
        opacity: isDimmed ? 0.35 : 1,
      }
    }
    return {
      fillColor: colourFor(id) ?? STEP_COLOURS.unknown,
      fillOpacity: isDimmed ? 0.15 : fillOpacity,
      color: selected ? HIGHLIGHT : '#64748b',
      weight: selected ? 2.5 : boundaries ? 0.6 : 0,
      opacity: isDimmed ? 0.35 : 1,
    }
  }

  function onEachFeature(feature: Feature<Geometry, Record<string, unknown>>, layer: Layer) {
    const props = feature.properties as unknown as RegionProps
    const id = String(props.region_id ?? '')
    const label = labelFor?.(props) ?? props.name ?? id
    layer.bindTooltip(escapeHtml(label), { sticky: true, direction: 'auto', opacity: 0.95 })
    layer.on({
      click: (e: LeafletMouseEvent) => onSelect(id === selectedId ? null : id, e.latlng),
      mouseover: (e: LeafletMouseEvent) =>
        (e.target as { setStyle?: (o: PathOptions) => void }).setStyle?.({ weight: 2, color: HIGHLIGHT }),
      mouseout: (e: LeafletMouseEvent) =>
        (e.target as { setStyle?: (o: PathOptions) => void }).setStyle?.(style(feature)),
    })
  }

  return (
    <div role="region" aria-label={ariaLabel} className="h-full w-full">
      <SafeMapContainer
        center={PAKISTAN_CENTER}
        zoom={PAKISTAN_ZOOM}
        scrollWheelZoom
        zoomSnap={0.25}
        style={{ height: '100%', width: '100%', background: 'transparent' }}
        className="z-0"
      >
        <Basemap style={basemap} />
        <GeoJSON
          // react-leaflet does not diff styles; remounting re-runs style().
          key={`${styleKey}:${selectedId ?? ''}:${safe.features.length}:${fillOpacity}:${boundaries ? 1 : 0}:${outline ? 'o' : 'f'}`}
          data={safe}
          style={style}
          onEachFeature={onEachFeature}
        />
        {overlay && safeOverlay && safeOverlay.features.length > 0 && (
          // Own pane above the districts: the district layer remounts on every
          // selection change, which would otherwise re-add it on top.
          <Pane name="map-overlay" style={{ zIndex: 450 }}>
            <GeoJSON
              key={`overlay:${overlay.key}:${safeOverlay.features.length}`}
              data={safeOverlay}
              interactive={Boolean(overlay.onFeatureClick)}
              style={(feature) =>
                overlay.styleFor
                  ? overlay.styleFor((feature?.properties ?? {}) as Record<string, unknown>)
                  : {
                      color: overlay.colour,
                      weight: 1,
                      fillColor: overlay.colour,
                      fillOpacity: 0.55,
                    }
              }
              onEachFeature={(feature, layer) => {
                if (!overlay.onFeatureClick) return
                layer.on('click', (e: LeafletMouseEvent) => {
                  // A building click must not also select the district below.
                  e.originalEvent?.stopPropagation?.()
                  overlay.onFeatureClick?.((feature.properties ?? {}) as Record<string, unknown>)
                })
              }}
            />
          </Pane>
        )}
        {heat && heat.length > 0 && <HeatLayer points={heat} />}
        {points && points.length > 0 && <ClusterMarkers points={points} />}
        <FitCountry geojson={safe} disabled={Boolean(focusPoint)} />
        {overlay?.fitToOverlay && safeOverlay && safeOverlay.features.length > 0 && (
          <FitOverlay geojson={safeOverlay} fitKey={overlay.key} maxZoom={overlay.fitToOverlay.maxZoom} />
        )}
        <FocusRegion
          geojson={safe}
          regionId={selectedId}
          skipInitial={Boolean(focusPoint)}
          suppress={Boolean(focusPoint && !focusPoint.keepView)}
        />
        {focusPoint && (
          <Pane name="map-focus" style={{ zIndex: 470 }}>
            <FocusOnPoint point={focusPoint} />
            <CircleMarker
              center={[focusPoint.lat, focusPoint.lng]}
              radius={9}
              pathOptions={{ color: '#ffffff', weight: 3, fillColor: '#dc2626', fillOpacity: 1 }}
              interactive
            >
              <Tooltip permanent direction="top" offset={[0, -10]}>
                {focusPoint.label}
              </Tooltip>
            </CircleMarker>
          </Pane>
        )}
        {popup && (
          <Popup position={popup.at} eventHandlers={{ remove: () => onPopupClose?.() }}>
            {popup.content}
          </Popup>
        )}
      </SafeMapContainer>
    </div>
  )
}
