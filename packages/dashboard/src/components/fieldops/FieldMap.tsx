'use client'

// The Field Operations map: one Leaflet map for the admin monitor, the admin
// "create inspection" picker and the officer's "explore my district" view.
//
// Same stack as the rest of the app (react-leaflet + the shared Esri basemaps
// in Basemap.tsx, no API key). Boundaries come from PostGIS through the API;
// nothing geographic is drawn that the backend did not supply, except the
// user's own draft pin/polygon and their GPS position.
//
// Load through FieldMapLazy: Leaflet touches `window` at import time.
import 'leaflet/dist/leaflet.css'

import L from 'leaflet'
import type { Feature, FeatureCollection, Geometry } from 'geojson'
import type { LeafletMouseEvent, PathOptions } from 'leaflet'
import { useEffect, useMemo, useRef } from 'react'
import { Circle, CircleMarker, GeoJSON, Marker, Pane, Polygon, Polyline, Tooltip, useMap, useMapEvents } from 'react-leaflet'
import SafeMapContainer from '@/components/map/SafeMapContainer'

import Basemap from '@/components/map/Basemap'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import { renderableFeatures } from '@/components/map/ChoroplethMap'
import { MARKER_STYLE, type LngLat, type MarkerKind } from '@/lib/fieldops'

const PAKISTAN_CENTER: [number, number] = [30.4, 69.3]

export interface FieldMarker {
  id: string
  lat: number
  lon: number
  kind: MarkerKind
  label: string
  /** District-level tasks sit at the district's interior point; drawn hollow. */
  approximate?: boolean
}

export interface FieldMapProps {
  basemap: BasemapStyle
  /** District outlines (and fill when colourFor is given). */
  boundaries?: FeatureCollection | null
  colourFor?: (regionId: string) => string | null
  /** Changes whenever colourFor's answers change (react-leaflet does not diff styles). */
  styleKey?: string
  fillOpacity?: number
  /** Blue overlay, e.g. Sentinel-1 inundation polygons. */
  flood?: FeatureCollection | null
  /** Inspection polygons (styled per feature `kind` property). */
  areas?: FeatureCollection | null
  markers?: FieldMarker[]
  selectedId?: string | null
  onMarkerClick?: (id: string) => void
  /** Drawing: what a map click does. */
  mode?: 'none' | 'pin' | 'polygon'
  onMapClick?: (lat: number, lon: number) => void
  pin?: { lat: number; lon: number } | null
  onPinDrag?: (lat: number, lon: number) => void
  ring?: LngLat[]
  /** The device's position and its reported accuracy (metres). */
  gps?: { lat: number; lon: number; accuracy: number | null } | null
  /** Change the key to fly the view; boundaries fit once on first load. */
  focus?: { key: string; lat: number; lon: number; zoom: number } | null
  ariaLabel: string
  className?: string
}

function shapeSvg(kind: MarkerKind, approximate: boolean): string {
  const { colour, shape } = MARKER_STYLE[kind]
  const fill = approximate ? 'white' : colour
  const stroke = approximate ? colour : 'white'
  const common = `fill="${fill}" stroke="${stroke}" stroke-width="2"`
  const body = {
    circle: `<circle cx="11" cy="11" r="8" ${common}/>`,
    square: `<rect x="3.5" y="3.5" width="15" height="15" rx="2" ${common}/>`,
    diamond: `<path d="M11 1.5 L20.5 11 L11 20.5 L1.5 11 Z" ${common}/>`,
    triangle: `<path d="M11 2 L20.5 19 L1.5 19 Z" ${common}/>`,
    check: `<circle cx="11" cy="11" r="9" ${common}/><path d="M6.5 11.5 l3 3 l6 -6.5" fill="none" stroke="${approximate ? colour : 'white'}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
    cross: `<circle cx="11" cy="11" r="9" ${common}/><path d="M7.5 7.5 l7 7 M14.5 7.5 l-7 7" stroke="${approximate ? colour : 'white'}" stroke-width="2.2" stroke-linecap="round"/>`,
  }[shape]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22" style="filter: drop-shadow(0 1px 1.5px rgba(0,0,0,.45))">${body}</svg>`
}

const iconCache = new Map<string, L.DivIcon>()
function iconFor(kind: MarkerKind, approximate: boolean, selected: boolean): L.DivIcon {
  const key = `${kind}:${approximate}:${selected}`
  let icon = iconCache.get(key)
  if (!icon) {
    const ring = selected ? 'outline: 2px solid #0ea5e9; outline-offset: 2px; border-radius: 6px;' : ''
    icon = L.divIcon({
      className: 'gv-field-marker',
      html: `<span style="display:block;width:22px;height:22px;${ring}">${shapeSvg(kind, approximate)}</span>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    })
    iconCache.set(key, icon)
  }
  return icon
}

const PIN_ICON = L.divIcon({
  className: 'gv-field-pin',
  html: `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="38" viewBox="0 0 28 38" style="filter: drop-shadow(0 2px 2px rgba(0,0,0,.4))"><path d="M14 1C7 1 1.5 6.6 1.5 13.6 1.5 23 14 37 14 37s12.5-14 12.5-23.4C26.5 6.6 21 1 14 1z" fill="#dc2626" stroke="white" stroke-width="2"/><circle cx="14" cy="13.5" r="4.5" fill="white"/></svg>`,
  iconSize: [28, 38],
  iconAnchor: [14, 37],
})

function ClickCapture({ mode, onMapClick }: { mode: FieldMapProps['mode']; onMapClick?: FieldMapProps['onMapClick'] }) {
  const map = useMapEvents({
    click: (e: LeafletMouseEvent) => {
      if (mode && mode !== 'none') onMapClick?.(e.latlng.lat, e.latlng.lng)
    },
  })
  useEffect(() => {
    map.getContainer().style.cursor = mode && mode !== 'none' ? 'crosshair' : ''
  }, [map, mode])
  return null
}

function FitOnce({ geojson }: { geojson?: FeatureCollection | null }) {
  const map = useMap()
  const done = useRef<string | null>(null)
  useEffect(() => {
    if (!geojson || !geojson.features.length) return
    const key = geojson.features.map((f) => String((f.properties as { region_id?: string })?.region_id ?? '')).join(',')
    if (done.current === key) return
    const bounds = L.geoJSON(geojson).getBounds()
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [20, 20] })
      done.current = key
    }
  }, [geojson, map])
  return null
}

function FlyTo({ focus }: { focus: FieldMapProps['focus'] }) {
  const map = useMap()
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!focus || last.current === focus.key) return
    map.flyTo([focus.lat, focus.lon], focus.zoom, { duration: 0.8 })
    last.current = focus.key
  }, [focus, map])
  return null
}

const AREA_STYLE = (props: Record<string, unknown>): PathOptions => {
  const kind = (props.kind as MarkerKind) || 'admin'
  const colour = MARKER_STYLE[kind]?.colour ?? '#0284c7'
  return { color: colour, weight: props.selected ? 3 : 1.5, fillColor: colour, fillOpacity: 0.18, dashArray: props.selected ? undefined : '4 3' }
}

export default function FieldMap({
  basemap, boundaries, colourFor, styleKey = '', fillOpacity = 0.35, flood, areas, markers = [], selectedId, onMarkerClick,
  mode = 'none', onMapClick, pin, onPinDrag, ring = [], gps, focus, ariaLabel, className,
}: FieldMapProps) {
  const safeBoundaries = useMemo(() => (boundaries ? renderableFeatures(boundaries) : null), [boundaries])
  const safeFlood = useMemo(() => (flood ? renderableFeatures(flood) : null), [flood])
  const safeAreas = useMemo(() => (areas ? renderableFeatures(areas) : null), [areas])
  const boundaryKey = useMemo(
    () => (safeBoundaries?.features ?? []).map((f) => (f.properties as { region_id?: string })?.region_id).join(','),
    [safeBoundaries]
  )
  const ringLatLng = ring.map(([lon, lat]) => [lat, lon] as [number, number])

  return (
    <div role="region" aria-label={ariaLabel} className={className ?? 'h-full w-full'}>
      <SafeMapContainer center={PAKISTAN_CENTER} zoom={5} scrollWheelZoom zoomSnap={0.25}
        style={{ height: '100%', width: '100%', background: 'transparent' }} className="z-0">
        <Basemap style={basemap} />
        {safeBoundaries && safeBoundaries.features.length > 0 && (
          <GeoJSON
            key={`b:${boundaryKey}:${basemap}:${colourFor ? 'fill' : 'line'}:${fillOpacity}:${styleKey}`}
            data={safeBoundaries}
            interactive={false}
            style={(f?: Feature<Geometry, Record<string, unknown>>) => {
              const id = String(f?.properties?.region_id ?? '')
              const fill = colourFor?.(id) ?? null
              return {
                color: basemap === 'satellite' || basemap === 'hybrid' ? '#fde047' : '#0f172a',
                weight: 2,
                fillColor: fill ?? '#000',
                fillOpacity: fill ? fillOpacity : 0,
                dashArray: '6 4',
              }
            }}
          />
        )}
        {safeFlood && safeFlood.features.length > 0 && (
          <Pane name="fieldops-flood" style={{ zIndex: 420 }}>
            <GeoJSON key={`f:${safeFlood.features.length}`} data={safeFlood} interactive={false}
              style={{ color: '#2563eb', weight: 0.8, fillColor: '#3b82f6', fillOpacity: 0.5 }} />
          </Pane>
        )}
        {safeAreas && safeAreas.features.length > 0 && (
          <Pane name="fieldops-areas" style={{ zIndex: 430 }}>
            <GeoJSON key={`a:${safeAreas.features.map((f) => `${(f.properties as Record<string, unknown>)?.id}:${(f.properties as Record<string, unknown>)?.selected ? 1 : 0}`).join(',')}`}
              data={safeAreas}
              style={(f) => AREA_STYLE((f?.properties ?? {}) as Record<string, unknown>)}
              onEachFeature={(feature, layer) => {
                const p = (feature.properties ?? {}) as Record<string, unknown>
                if (p.label) layer.bindTooltip(String(p.label), { sticky: true })
                if (onMarkerClick && p.id) layer.on('click', () => onMarkerClick(String(p.id)))
              }}
            />
          </Pane>
        )}
        {markers.map((m) => (
          <Marker key={m.id} position={[m.lat, m.lon]} icon={iconFor(m.kind, Boolean(m.approximate), m.id === selectedId)}
            eventHandlers={onMarkerClick ? { click: () => onMarkerClick(m.id) } : undefined}
            keyboard title={m.label}>
            <Tooltip direction="top" offset={[0, -10]}>{m.label}</Tooltip>
          </Marker>
        ))}
        {ringLatLng.length >= 3 && (
          <Polygon positions={ringLatLng} pathOptions={{ color: '#dc2626', weight: 2, fillColor: '#ef4444', fillOpacity: 0.2 }} />
        )}
        {ringLatLng.length === 2 && <Polyline positions={ringLatLng} pathOptions={{ color: '#dc2626', weight: 2 }} />}
        {ringLatLng.map((p, i) => (
          <CircleMarker key={`v${i}`} center={p} radius={4} pathOptions={{ color: 'white', weight: 1.5, fillColor: '#dc2626', fillOpacity: 1 }} />
        ))}
        {pin && (
          <Marker position={[pin.lat, pin.lon]} icon={PIN_ICON} draggable={Boolean(onPinDrag)}
            eventHandlers={onPinDrag ? { dragend: (e) => { const ll = (e.target as L.Marker).getLatLng(); onPinDrag(ll.lat, ll.lng) } } : undefined}>
            <Tooltip direction="top" offset={[0, -34]}>{onPinDrag ? 'Inspection point (drag to adjust)' : 'Inspection point'}</Tooltip>
          </Marker>
        )}
        {gps && (
          <>
            {gps.accuracy != null && gps.accuracy > 0 && (
              <Circle center={[gps.lat, gps.lon]} radius={gps.accuracy} interactive={false}
                pathOptions={{ color: '#2563eb', weight: 1, fillColor: '#3b82f6', fillOpacity: 0.12 }} />
            )}
            <CircleMarker center={[gps.lat, gps.lon]} radius={7} pathOptions={{ color: 'white', weight: 2.5, fillColor: '#2563eb', fillOpacity: 1 }}>
              <Tooltip direction="top">Your position{gps.accuracy != null ? ` (±${Math.round(gps.accuracy)} m)` : ''}</Tooltip>
            </CircleMarker>
          </>
        )}
        <ClickCapture mode={mode} onMapClick={onMapClick} />
        <FitOnce geojson={safeBoundaries} />
        <FlyTo focus={focus} />
      </SafeMapContainer>
    </div>
  )
}
