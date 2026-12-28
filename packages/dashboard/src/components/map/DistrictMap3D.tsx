// packages/dashboard/src/components/map/DistrictMap3D.tsx
'use client'

// 3D district map: the same districts, colours, selection and overlays as the
// 2D ChoroplethMap, drawn with MapLibre GL so the view can tilt and rotate,
// districts can rise as columns, and real terrain can be shown.
//
// Geography is never invented here:
//   - district polygons are the backend's (/geovision/regions/geometry, FAO
//     GAUL 2015 level 2, WGS84 lon/lat), passed in unchanged;
//   - province and outer borders are picked out of those same polygons
//     (lib/districtGeometry), because no separate province layer is stored;
//   - terrain is measured elevation (AWS Open Data Terrain Tiles, built from
//     SRTM and other DEMs), drawn only when switched on;
//   - column height is a DATA encoding of the active layer, labelled as such
//     in the legend, and never presented as elevation.
//
// MapLibre needs WebGL and `window`; load this through DistrictMap3DLazy only.
import 'maplibre-gl/dist/maplibre-gl.css'

import type { Feature, FeatureCollection } from 'geojson'
// Namespace import: the package is a UMD bundle with no default export in its types.
import * as maplibregl from 'maplibre-gl'
import type {
  FilterSpecification,
  GeoJSONSource,
  LayerSpecification,
  LngLatBoundsLike,
  Map as MapLibreMap,
  MapLayerMouseEvent,
  RasterSourceSpecification,
} from 'maplibre-gl'
import { Box, Compass, Maximize2, RotateCcw, RotateCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { basemapSpec, useResolvedTheme, type BasemapStyle } from '@/components/map/basemapUrls'
import type { FocusPoint, MapOverlay, RegionProps } from '@/components/map/ChoroplethMap'
import PointPopup from '@/components/map/PointPopup'
import { boundsOf, deriveBorders, districtsFrom, labelPoints } from '@/lib/districtGeometry'
import type { LayerHeight } from '@/lib/hazardLayers'
import { columnHeight, heightDomain, NO_VALUE_SLAB_M, TERRAIN_EXAGGERATION, TERRAIN_TILES } from '@/lib/map3d'
import { clusterColour, clusterPoints, HEAT_RADIUS, HEAT_STOPS, heatWeight, isOneSpot, markerInk, type MapPoint } from '@/lib/mapPoints'
import { STEP_COLOURS } from '@/lib/severity'

const TERRAIN_ATTRIBUTION =
  'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/">AWS Terrain Tiles</a> (SRTM, GMTED, ETOPO1 and others)'

const SELECTED_CAP_M = 4_000

type ExtrusionPaint = NonNullable<Extract<LayerSpecification, { type: 'fill-extrusion' }>['paint']>
type HeightSpec = ExtrusionPaint['fill-extrusion-height']

/**
 * A feature's height property, shrunk as the camera zooms in. Columns sized to
 * read across the whole country would be walls tens of kilometres high over a
 * single district, hiding its neighbours and pushing its top far from its
 * outline; scaling with zoom keeps them in proportion to what is on screen.
 * Every district shrinks by the same factor, so their ratios do not change.
 */
function zoomScaled(prop: 'height' | 'cap_top'): HeightSpec {
  const at = (factor: number) => ['*', ['get', prop], factor]
  return ['interpolate', ['linear'], ['zoom'], 4.5, at(1), 6, at(0.5), 7.5, at(0.18), 9, at(0.06), 11, at(0.02)] as unknown as HeightSpec
}
const HIGHLIGHT = '#0ea5e9'
const LABEL_MIN_ZOOM = 6.2
const DEFAULT_PITCH = 50
const DEFAULT_BEARING = -10
/** The least tilt a selected district is shown at. */
const SELECTED_PITCH = 58

export interface DistrictMap3DProps {
  geojson: FeatureCollection
  colourFor: (regionId: string) => string | null
  /** Column heights for the active layer, or null to draw the districts flat. */
  height: LayerHeight | null
  /** Show measured terrain relief. */
  terrain: boolean
  labelFor?: (props: RegionProps) => string
  selectedId: string | null
  onSelect: (regionId: string | null) => void
  /** Changes whenever colours or heights change. */
  styleKey: string
  overlay?: MapOverlay | null
  ariaLabel: string
  /**
   * Called once when the 3D map cannot start (no WebGL). Callers that can
   * show the 2D map instead pass this and switch, rather than leaving the
   * user on an explanation.
   */
  onUnavailable?: (reason: string) => void
  /** Basemap tiles under the districts. Defaults to the theme's grey canvas. */
  basemap?: BasemapStyle
  /** District fill opacity; lighter over imagery so the ground shows through. */
  fillOpacity?: number
  /** Draw district and province boundary lines (the national outline stays). */
  boundaries?: boolean
  /** Alerts and reports, grouped into numbered markers. */
  points?: MapPoint[]
  /** Where points are densest. */
  heat?: MapPoint[]
  /** A place to fly to and mark, such as the reader's own position. */
  focusPoint?: FocusPoint | null
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function featureBounds(features: Feature[]): LngLatBoundsLike | null {
  let minLon = Infinity
  let minLat = Infinity
  let maxLon = -Infinity
  let maxLat = -Infinity
  const walk = (c: unknown) => {
    if (!Array.isArray(c)) return
    if (typeof c[0] === 'number') {
      const [lon, lat] = c as number[]
      minLon = Math.min(minLon, lon)
      maxLon = Math.max(maxLon, lon)
      minLat = Math.min(minLat, lat)
      maxLat = Math.max(maxLat, lat)
      return
    }
    for (const x of c) walk(x)
  }
  for (const f of features) walk((f.geometry as { coordinates?: unknown } | null)?.coordinates)
  if (!Number.isFinite(minLon)) return null
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ]
}

export default function DistrictMap3D({
  geojson,
  colourFor,
  height,
  terrain,
  labelFor,
  selectedId,
  onSelect,
  styleKey,
  overlay,
  ariaLabel,
  onUnavailable,
  basemap = 'default',
  fillOpacity = 0.78,
  boundaries = true,
  points,
  heat,
  focusPoint = null,
}: DistrictMap3DProps) {
  const container = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const markers = useRef<Map<string, { marker: maplibregl.Marker; el: HTMLDivElement }>>(new Map())
  const [ready, setReady] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const theme = useResolvedTheme()

  // Latest callbacks, read by map event handlers bound once.
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const labelForRef = useRef(labelFor)
  labelForRef.current = labelFor
  const overlayRef = useRef(overlay)
  overlayRef.current = overlay
  const selectedRef = useRef(selectedId)
  const hadSelection = useRef(false)
  selectedRef.current = selectedId

  const districts = useMemo(() => districtsFrom(geojson), [geojson])
  const countryBounds = useMemo(() => boundsOf(districts), [districts])
  // ~0.1 s for 119 districts; once per boundary set.
  const borders = useMemo(() => deriveBorders(districts), [districts])
  const labels = useMemo(() => labelPoints(districts), [districts])
  const bboxById = useMemo(() => new Map(districts.map((d) => [d.id, d.bbox])), [districts])

  // District features with their paint inputs as properties.
  const painted = useMemo<FeatureCollection>(() => {
    const domain = height ? heightDomain(height.domain, districts.map((d) => height.valueFor(d.id))) : null
    return {
      type: 'FeatureCollection',
      features: geojson.features
        .filter((f) => {
          const t = (f?.geometry as { type?: string } | null)?.type
          return t === 'Polygon' || t === 'MultiPolygon'
        })
        .map((f) => {
          const props = (f.properties ?? {}) as RegionProps
          const id = String(props.region_id ?? '')
          const colour = colourFor(id)
          const value = height ? height.valueFor(id) : null
          const h = height && colour ? columnHeight(value, domain) : NO_VALUE_SLAB_M
          return {
            type: 'Feature',
            geometry: f.geometry,
            properties: {
              region_id: id,
              name: props.name ?? props.district ?? id,
              province: props.province ?? null,
              district: props.district ?? null,
              fill: colour ?? STEP_COLOURS.unknown,
              height: h,
              cap_top: h + SELECTED_CAP_M,
            },
          } as Feature
        }),
    }
    // styleKey stands for colourFor/height changes, which are new functions every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geojson, districts, styleKey])

  // ---- create the map once ---------------------------------------------------
  useEffect(() => {
    if (!container.current) return
    let map: MapLibreMap
    const spec = basemapSpec(basemap, theme)
    try {
      map = new maplibregl.Map({
        container: container.current,
        style: {
          version: 8,
          sources: {
            basemap: {
              type: 'raster',
              tiles: [spec.base],
              tileSize: 256,
              maxzoom: spec.maxZoom,
              attribution: spec.attribution,
            },
          },
          layers: [{ id: 'basemap', type: 'raster', source: 'basemap' }],
        },
        center: [69.3, 30.4],
        zoom: 4.6,
        pitch: DEFAULT_PITCH,
        bearing: DEFAULT_BEARING,
        maxPitch: 75,
        attributionControl: { compact: true, customAttribution: 'Boundaries: FAO GAUL 2015 level 2' },
      })
    } catch (err) {
      // No WebGL (old GPU, disabled acceleration, some VMs). Say so; the 2D map still works.
      const reason = err instanceof Error ? err.message : String(err)
      setFailure(reason)
      onUnavailableRef.current?.(reason)
      return
    }
    mapRef.current = map
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true, showCompass: true }), 'top-left')
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right')

    const hoverPopup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, maxWidth: '260px' })
    let hovered: string | null = null

    map.on('load', () => {
      map.addSource('districts', { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, promoteId: 'region_id' })
      map.addSource('province-borders', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addSource('outer-border', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
      map.addSource('overlay', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })

      map.addLayer({
        id: 'district-fill',
        type: 'fill',
        source: 'districts',
        paint: { 'fill-color': ['get', 'fill'], 'fill-opacity': 0.78 },
        layout: { visibility: 'none' },
      })
      map.addLayer({
        id: 'district-columns',
        type: 'fill-extrusion',
        source: 'districts',
        paint: {
          'fill-extrusion-color': ['get', 'fill'],
          'fill-extrusion-height': zoomScaled('height'),
          'fill-extrusion-base': 0,
          'fill-extrusion-opacity': 0.88,
          'fill-extrusion-vertical-gradient': true,
        },
      })
      map.addLayer({
        id: 'district-outline',
        type: 'line',
        source: 'districts',
        paint: { 'line-color': '#475569', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 0.4, 9, 1.2], 'line-opacity': 0.7 },
      })
      map.addLayer({
        id: 'province-borders',
        type: 'line',
        source: 'province-borders',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0f172a', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.4, 9, 3], 'line-opacity': 0.85 },
      })
      map.addLayer({
        id: 'outer-border',
        type: 'line',
        source: 'outer-border',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#0f172a', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.8, 9, 3.5] },
      })
      map.addLayer({
        id: 'overlay-fill',
        type: 'fill',
        source: 'overlay',
        paint: { 'fill-color': ['get', 'colour'], 'fill-opacity': ['get', 'opacity'] },
      })
      map.addLayer({
        id: 'overlay-line',
        type: 'line',
        source: 'overlay',
        paint: { 'line-color': ['get', 'colour'], 'line-width': 0.8 },
      })
      map.addLayer({
        id: 'hover-outline',
        type: 'line',
        source: 'districts',
        filter: ['==', ['get', 'region_id'], ''],
        paint: { 'line-color': HIGHLIGHT, 'line-width': 2 },
      })
      map.addLayer({
        id: 'selected-outline',
        type: 'line',
        source: 'districts',
        filter: ['==', ['get', 'region_id'], ''],
        paint: { 'line-color': HIGHLIGHT, 'line-width': 3.5 },
      })
      // A cyan lid on the selected column, so it stands out from any angle.
      map.addLayer({
        id: 'selected-cap',
        type: 'fill-extrusion',
        source: 'districts',
        filter: ['==', ['get', 'region_id'], ''],
        paint: {
          'fill-extrusion-color': HIGHLIGHT,
          'fill-extrusion-base': zoomScaled('height'),
          'fill-extrusion-height': zoomScaled('cap_top'),
          'fill-extrusion-opacity': 0.95,
        },
      })
      setReady(true)
    })

    const districtLayers = ['district-columns', 'district-fill']
    const overlayHit = (e: MapLayerMouseEvent) =>
      overlayRef.current?.onFeatureClick ? map.queryRenderedFeatures(e.point, { layers: ['overlay-fill'] })[0] : undefined
    const districtHit = (e: MapLayerMouseEvent) =>
      map.queryRenderedFeatures(e.point, { layers: districtLayers.filter((l) => map.getLayoutProperty(l, 'visibility') !== 'none') })[0]

    map.on('click', (e) => {
      const building = overlayHit(e)
      if (building) {
        overlayRef.current?.onFeatureClick?.((building.properties ?? {}) as Record<string, unknown>)
        return
      }
      const hit = districtHit(e)
      if (!hit) return
      const id = String(hit.properties?.region_id ?? '')
      onSelectRef.current(id === selectedRef.current ? null : id)
    })
    map.on('mousemove', (e) => {
      const hit = districtHit(e)
      const id = hit ? String(hit.properties?.region_id ?? '') : null
      map.getCanvas().style.cursor = id || overlayHit(e) ? 'pointer' : ''
      if (id !== hovered) {
        hovered = id
        map.setFilter('hover-outline', ['==', ['get', 'region_id'], id ?? ''])
      }
      if (hit && id) {
        const props = hit.properties as unknown as RegionProps
        const text = labelForRef.current?.(props) ?? props.name ?? id
        // textContent, never innerHTML: names and values come from the API.
        const el = document.createElement('div')
        el.className = 'text-[11px] leading-snug text-slate-900'
        el.textContent = text
        hoverPopup.setLngLat(e.lngLat).setDOMContent(el).addTo(map)
      } else {
        hoverPopup.remove()
      }
    })
    map.on('mouseout', () => {
      hovered = null
      hoverPopup.remove()
      if (map.getLayer('hover-outline')) map.setFilter('hover-outline', ['==', ['get', 'region_id'], ''])
    })

    const showLabels = () => {
      const on = map.getZoom() >= LABEL_MIN_ZOOM
      markers.current.forEach(({ el }, id) => {
        el.style.display = on || id === selectedRef.current ? 'block' : 'none'
      })
    }
    map.on('zoomend', showLabels)

    const resize = new ResizeObserver(() => map.resize())
    resize.observe(container.current)

    return () => {
      resize.disconnect()
      hoverPopup.remove()
      markers.current.forEach(({ marker }) => marker.remove())
      markers.current.clear()
      map.remove()
      mapRef.current = null
      setReady(false)
    }
    // Created once; theme and basemap changes swap tiles below instead of rebuilding the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ---- basemap style, and the default canvas following the app theme -----------------
  const shownBase = useRef<string | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const spec = basemapSpec(basemap, theme)
    if (shownBase.current !== null && shownBase.current !== spec.base) {
      // Re-added rather than setTiles(), so the attribution and the zoom
      // range follow the new tiles.
      if (map.getLayer('basemap')) map.removeLayer('basemap')
      if (map.getSource('basemap')) map.removeSource('basemap')
      map.addSource('basemap', {
        type: 'raster',
        tiles: [spec.base],
        tileSize: 256,
        maxzoom: spec.maxZoom,
        attribution: spec.attribution,
      } as RasterSourceSpecification)
      map.addLayer({ id: 'basemap', type: 'raster', source: 'basemap' }, map.getLayer('hillshade') ? 'hillshade' : 'district-fill')
    }
    shownBase.current = spec.base
    // Hybrid: place names drawn above the district fill, below the highlight.
    if (map.getLayer('basemap-labels')) map.removeLayer('basemap-labels')
    if (map.getSource('basemap-labels')) map.removeSource('basemap-labels')
    if (spec.labels) {
      map.addSource('basemap-labels', { type: 'raster', tiles: [spec.labels], tileSize: 256, maxzoom: spec.maxZoom })
      map.addLayer({ id: 'basemap-labels', type: 'raster', source: 'basemap-labels' }, 'hover-outline')
    }
    const dark = theme === 'dark' || basemap === 'satellite' || basemap === 'hybrid'
    map.setPaintProperty('province-borders', 'line-color', dark ? '#e2e8f0' : '#0f172a')
    map.setPaintProperty('outer-border', 'line-color', dark ? '#f8fafc' : '#0f172a')
  }, [theme, ready, basemap])

  // ---- fill opacity and boundary lines ------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    map.setPaintProperty('district-fill', 'fill-opacity', fillOpacity)
    map.setPaintProperty('district-columns', 'fill-extrusion-opacity', Math.min(0.88, fillOpacity + 0.1))
    const v = boundaries ? 'visible' : 'none'
    map.setLayoutProperty('district-outline', 'visibility', v)
    map.setLayoutProperty('province-borders', 'visibility', v)
  }, [ready, fillOpacity, boundaries])

  // ---- static geometry: borders, labels, first view ------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    ;(map.getSource('province-borders') as GeoJSONSource).setData(borders.province)
    ;(map.getSource('outer-border') as GeoJSONSource).setData(borders.outer)

    markers.current.forEach(({ marker }) => marker.remove())
    markers.current.clear()
    for (const f of labels.features) {
      const el = document.createElement('div')
      el.className =
        'pointer-events-none select-none whitespace-nowrap rounded bg-white/80 px-1 text-[10px] font-medium leading-tight text-slate-800 shadow-sm'
      el.textContent = String(f.properties?.label ?? '')
      el.style.display = 'none'
      const [lon, lat] = f.geometry.coordinates
      const marker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(map)
      markers.current.set(String(f.properties?.region_id), { marker, el })
    }

    if (countryBounds) {
      map.fitBounds(countryBounds, { padding: 24, pitch: DEFAULT_PITCH, bearing: DEFAULT_BEARING, duration: 0 })
    }
  }, [ready, borders, labels, countryBounds])

  // ---- district colours and heights ----------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    ;(map.getSource('districts') as GeoJSONSource).setData(painted)
  }, [ready, painted])

  // ---- columns vs flat --------------------------------------------------------------
  const columns = Boolean(height)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    map.setLayoutProperty('district-columns', 'visibility', columns ? 'visible' : 'none')
    map.setLayoutProperty('selected-cap', 'visibility', columns ? 'visible' : 'none')
    map.setLayoutProperty('district-fill', 'visibility', columns ? 'none' : 'visible')
  }, [ready, columns])

  // ---- terrain ------------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    if (terrain) {
      if (!map.getSource('dem')) {
        map.addSource('dem', {
          type: 'raster-dem',
          tiles: [TERRAIN_TILES],
          tileSize: 256,
          maxzoom: 14,
          encoding: 'terrarium',
          attribution: TERRAIN_ATTRIBUTION,
        })
      }
      if (!map.getSource('dem-hillshade')) {
        map.addSource('dem-hillshade', {
          type: 'raster-dem',
          tiles: [TERRAIN_TILES],
          tileSize: 256,
          maxzoom: 14,
          encoding: 'terrarium',
        })
      }
      if (!map.getLayer('hillshade')) {
        map.addLayer(
          {
            id: 'hillshade',
            type: 'hillshade',
            source: 'dem-hillshade',
            paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#334155' },
          },
          'district-fill'
        )
      }
      map.setTerrain({ source: 'dem', exaggeration: TERRAIN_EXAGGERATION })
    } else {
      map.setTerrain(null)
      if (map.getLayer('hillshade')) map.removeLayer('hillshade')
    }
  }, [ready, terrain])

  // ---- overlays (flood extent, building footprints) ---------------------------------------
  const overlayKey = overlay?.key ?? ''
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const features = (overlay?.geojson.features ?? [])
      .filter((f) => {
        const t = (f?.geometry as { type?: string } | null)?.type
        return t === 'Polygon' || t === 'MultiPolygon'
      })
      .map((f) => {
        const props = (f.properties ?? {}) as Record<string, unknown>
        const style = overlay?.styleFor?.(props)
        return {
          ...f,
          properties: {
            ...props,
            colour: style?.fillColor ?? overlay?.colour ?? HIGHLIGHT,
            opacity: style?.fillOpacity ?? 0.55,
          },
        } as Feature
      })
    ;(map.getSource('overlay') as GeoJSONSource).setData({ type: 'FeatureCollection', features })
    if (overlay?.fitToOverlay && features.length) {
      const b = featureBounds(features)
      if (b) map.fitBounds(b, { padding: 40, maxZoom: overlay.fitToOverlay.maxZoom, duration: prefersReducedMotion() ? 0 : 1200 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, overlayKey, overlay?.geojson])

  // ---- selection -----------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const filter: FilterSpecification = ['==', ['get', 'region_id'], selectedId ?? '']
    map.setFilter('selected-outline', filter)
    map.setFilter('selected-cap', filter)
    const on = map.getZoom() >= LABEL_MIN_ZOOM
    markers.current.forEach(({ el }, id) => {
      el.style.display = on || id === selectedId ? 'block' : 'none'
    })
    const bbox = selectedId ? bboxById.get(selectedId) : undefined
    const reduced = prefersReducedMotion()
    if (bbox) {
      // A flight, not a jump: out, across and down onto the district, tilting
      // to at least SELECTED_PITCH so its column and terrain read in depth.
      map.fitBounds(
        [
          [bbox[0], bbox[1]],
          [bbox[2], bbox[3]],
        ],
        {
          padding: 80,
          maxZoom: 8.5,
          pitch: Math.max(map.getPitch(), SELECTED_PITCH),
          bearing: map.getBearing(),
          duration: reduced ? 0 : 1800,
          curve: 1.6,
          essential: true,
        }
      )
    } else if (hadSelection.current && countryBounds) {
      // Clearing the selection flies back to the national view.
      map.fitBounds(countryBounds, {
        padding: 24,
        pitch: DEFAULT_PITCH,
        bearing: DEFAULT_BEARING,
        duration: reduced ? 0 : 1400,
      })
    }
    hadSelection.current = Boolean(bbox)
  }, [ready, selectedId, bboxById, countryBounds])

  // ---- alerts and reports, grouped into numbered markers --------------------------------
  const [opened, setOpened] = useState<{ el: HTMLDivElement; points: MapPoint[] } | null>(null)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !points?.length) return
    const drawn: maplibregl.Marker[] = []
    const popup = new maplibregl.Popup({ offset: 14, maxWidth: '260px' })
    popup.on('close', () => setOpened(null))

    const draw = () => {
      for (const marker of drawn.splice(0)) marker.remove()
      // MapLibre tiles are 512px, so its zoom 5 is the flat map's zoom 6.
      for (const cluster of clusterPoints(points, map.getZoom() + 1)) {
        const n = cluster.points.length
        const colour = clusterColour(cluster)
        const size = n === 1 ? 16 : Math.min(44, 26 + n)
        const el = document.createElement('button')
        el.type = 'button'
        el.setAttribute('aria-label', n === 1 ? cluster.points[0].label : `${n} alerts and reports`)
        el.textContent = n > 1 ? String(n) : ''
        el.style.cssText = `width:${size}px;height:${size}px;border-radius:9999px;background:${colour};color:${markerInk(colour)};border:2px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.4);font-size:12px;font-weight:600;cursor:pointer`
        el.addEventListener('click', (e) => {
          // Not also a click on the district underneath.
          e.stopPropagation()
          if (n === 1 || isOneSpot(cluster)) {
            const content = document.createElement('div')
            popup.setLngLat([cluster.lng, cluster.lat]).setDOMContent(content).addTo(map)
            setOpened({ el: content, points: cluster.points })
            return
          }
          const bounds = new maplibregl.LngLatBounds()
          for (const p of cluster.points) bounds.extend([p.lng, p.lat])
          map.fitBounds(bounds, { padding: 90, maxZoom: 13, duration: prefersReducedMotion() ? 0 : 900 })
        })
        drawn.push(new maplibregl.Marker({ element: el }).setLngLat([cluster.lng, cluster.lat]).addTo(map))
      }
    }
    draw()
    map.on('zoomend', draw)
    return () => {
      map.off('zoomend', draw)
      popup.remove()
      for (const marker of drawn) marker.remove()
    }
  }, [ready, points])

  // ---- heatmap ------------------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !heat?.length) return
    map.addSource('heat', {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: heat.map((p) => ({ type: 'Feature', properties: { weight: heatWeight(p) }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] } })),
      },
    })
    map.addLayer({
      id: 'heat',
      type: 'heatmap',
      source: 'heat',
      paint: {
        'heatmap-weight': ['get', 'weight'],
        'heatmap-radius': HEAT_RADIUS,
        'heatmap-opacity': 0.8,
        'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(56,189,248,0)', ...HEAT_STOPS.flat()] as never,
      },
    })
    return () => {
      // The map itself may be gone first, when the page is left.
      if (mapRef.current !== map) return
      if (map.getLayer('heat')) map.removeLayer('heat')
      if (map.getSource('heat')) map.removeSource('heat')
    }
  }, [ready, heat])

  // ---- a marked place -------------------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready || !focusPoint) return
    const el = document.createElement('div')
    el.className = 'whitespace-nowrap rounded-full bg-sky-600 px-2 py-0.5 text-[11px] font-semibold text-white ring-2 ring-white'
    el.textContent = focusPoint.label
    const marker = new maplibregl.Marker({ element: el }).setLngLat([focusPoint.lng, focusPoint.lat]).addTo(map)
    map.flyTo({ center: [focusPoint.lng, focusPoint.lat], zoom: focusPoint.zoom ?? 9, duration: prefersReducedMotion() ? 0 : 1400 })
    return () => {
      marker.remove()
    }
  }, [ready, focusPoint])

  // ---- camera buttons ----------------------------------------------------------------------
  const ease = (opts: maplibregl.EaseToOptions) =>
    mapRef.current?.easeTo({ ...opts, duration: prefersReducedMotion() ? 0 : 900 })
  const resetView = () => {
    const map = mapRef.current
    if (!map || !countryBounds) return
    map.fitBounds(countryBounds, {
      padding: 24,
      pitch: DEFAULT_PITCH,
      bearing: DEFAULT_BEARING,
      duration: prefersReducedMotion() ? 0 : 1200,
    })
  }

  if (failure) {
    return (
      <div role="alert" className="flex h-full w-full items-center justify-center bg-surface-sunken p-6 text-center">
        <p className="max-w-sm text-caption text-content-muted">
          The 3D map needs WebGL, which this browser or device did not provide ({failure}). Switch to the 2D map to
          see the same layers.
        </p>
      </div>
    )
  }

  const button =
    'inline-flex h-8 w-8 items-center justify-center rounded border border-line bg-surface/95 text-content-muted shadow-sm hover:bg-surface-sunken hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand'

  return (
    <div role="region" aria-label={ariaLabel} className="relative h-full w-full">
      {opened && createPortal(<PointPopup points={opened.points} />, opened.el)}
      <div ref={container} className="h-full w-full" data-testid="district-map-3d" />
      <div className="absolute bottom-8 left-2 z-10 flex flex-col gap-1" role="toolbar" aria-label="3D camera">
        <button type="button" className={button} onClick={() => ease({ bearing: (mapRef.current?.getBearing() ?? 0) - 30 })} title="Rotate left" aria-label="Rotate left">
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" className={button} onClick={() => ease({ bearing: (mapRef.current?.getBearing() ?? 0) + 30 })} title="Rotate right" aria-label="Rotate right">
          <RotateCw className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          className={button}
          onClick={() => ease({ pitch: (mapRef.current?.getPitch() ?? 0) > 5 ? 0 : DEFAULT_PITCH })}
          title="Tilt: top-down or perspective"
          aria-label="Toggle tilt"
        >
          <Box className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" className={button} onClick={() => ease({ bearing: 0 })} title="Face north" aria-label="Face north">
          <Compass className="h-4 w-4" aria-hidden="true" />
        </button>
        <button type="button" className={button} onClick={resetView} title="Whole country" aria-label="Reset to whole country">
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}
