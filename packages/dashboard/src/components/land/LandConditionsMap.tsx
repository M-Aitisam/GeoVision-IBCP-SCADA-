// packages/dashboard/src/components/land/LandConditionsMap.tsx
'use client'

// Home page map: every district coloured by its land-level result, and the
// selected district's 1 km farmland squares drawn in place. Canvas renderer:
// a large district has ~8,000 squares. Load through LandConditionsMapLazy
// (Leaflet needs window).
import 'leaflet/dist/leaflet.css'

import type { Feature, FeatureCollection } from 'geojson'
import type { LatLngBoundsExpression, Layer, PathOptions } from 'leaflet'
import { useEffect, useMemo, useRef } from 'react'
import { GeoJSON, MapContainer, Pane, Rectangle, Tooltip, useMap } from 'react-leaflet'

import type { MapSquare } from '@/components/drought/LandSquaresMap'
import Basemap from '@/components/map/Basemap'
import { escapeHtml, renderableFeatures, type RegionProps } from '@/components/map/ChoroplethMap'
import { landLevelColour, landLevelLabel, pct, squareHalfSize } from '@/lib/landDrought'

export interface LandConditionsMapProps {
  /** District boundaries; null for a single-district view (squares only). */
  geojson: FeatureCollection | null
  levelFor: (regionId: string) => string | null
  nameFor: (regionId: string) => string
  selectedId: string | null
  onSelect: (regionId: string | null) => void
  squares: MapSquare[]
  /** Changes when the hazard or data changes, so district styles redraw. */
  styleKey: string
}

function squaresBounds(squares: MapSquare[]): LatLngBoundsExpression | null {
  if (!squares.length) return null
  let s = 90, w = 180, n = -90, e = -180
  for (const q of squares) {
    s = Math.min(s, q.lat); n = Math.max(n, q.lat)
    w = Math.min(w, q.lon); e = Math.max(e, q.lon)
  }
  return [[s, w], [n, e]]
}

/** Country view until a district is picked, then the district. */
function Fit({ geojson, selectedId, squares }: { geojson: FeatureCollection | null; selectedId: string | null; squares: MapSquare[] }) {
  const map = useMap()
  const last = useRef<string>('')
  useEffect(() => {
    const sb = squaresBounds(squares)
    const key = `${selectedId ?? 'all'}:${sb ? squares.length : 0}:${geojson?.features.length ?? 0}`
    if (key === last.current) return
    void import('leaflet').then((L) => {
      let b: ReturnType<typeof L.latLngBounds> | null = null
      if (selectedId && geojson) {
        const f = geojson.features.find((x) => (x.properties as RegionProps | null)?.region_id === selectedId)
        if (f) b = L.geoJSON(f as Feature).getBounds()
      }
      if ((!b || !b.isValid()) && sb) b = L.latLngBounds(sb as [number, number][])
      if ((!b || !b.isValid()) && geojson && geojson.features.length) b = L.geoJSON(geojson).getBounds()
      if (b && b.isValid()) {
        map.flyToBounds(b, { padding: [24, 24], maxZoom: selectedId ? 10 : 6, duration: 0.6 })
        last.current = key
      }
    })
  }, [map, geojson, selectedId, squares])
  return null
}

export default function LandConditionsMap({
  geojson, levelFor, nameFor, selectedId, onSelect, squares, styleKey,
}: LandConditionsMapProps) {
  const safe = useMemo(() => (geojson ? renderableFeatures(geojson) : null), [geojson])
  // Leaflet handlers are bound once per GeoJSON key: read the latest props through refs.
  const select = useRef(onSelect)
  const sel = useRef(selectedId)
  select.current = onSelect
  sel.current = selectedId

  const style = (f?: Feature): PathOptions => {
    const id = (f?.properties as RegionProps | null)?.region_id ?? ''
    const level = levelFor(id)
    const isSel = id === selectedId
    const other = Boolean(selectedId) && !isSel
    return {
      color: isSel ? '#0ea5e9' : '#ffffff',
      weight: isSel ? 2.5 : 0.6,
      opacity: other ? 0.5 : 0.9,
      fillColor: level ? landLevelColour(level) : '#cbd5e1',
      // The picked district's own fill steps back so its squares read.
      fillOpacity: isSel ? 0.05 : other ? 0.25 : level ? 0.62 : 0.2,
    }
  }

  const onEach = (f: Feature, layer: Layer) => {
    const id = (f.properties as RegionProps | null)?.region_id ?? ''
    const level = levelFor(id)
    layer.bindTooltip(
      `<strong>${escapeHtml(nameFor(id))}</strong><br/>${escapeHtml(level ? landLevelLabel(level) : 'No data')}`,
      { sticky: true, direction: 'top' },
    )
    layer.on('click', () => select.current(sel.current === id ? null : id))
  }

  return (
    <MapContainer center={[30.4, 69.3]} zoom={5} preferCanvas scrollWheelZoom={false} zoomControl className="h-full w-full">
      <Basemap />
      {safe && safe.features.length > 0 && (
        <GeoJSON key={`districts:${styleKey}:${selectedId ?? ''}:${safe.features.length}`} data={safe} style={style} onEachFeature={onEach} />
      )}
      {squares.length > 0 && (
        <Pane name="land-squares" style={{ zIndex: 450 }}>
          {squares.map((q) => {
            const { dLat, dLon } = squareHalfSize(q.lat)
            const colour = landLevelColour(q.risk_level)
            return (
              <Rectangle
                key={q.cell_id}
                bounds={[[q.lat - dLat, q.lon - dLon], [q.lat + dLat, q.lon + dLon]]}
                pathOptions={{ color: colour, weight: 0, fillColor: colour, fillOpacity: q.risk_level === 'normal' ? 0.35 : 0.85 }}
              >
                <Tooltip sticky>
                  <div className="text-xs">
                    <div className="font-medium">{landLevelLabel(q.risk_level)} · {pct(q.p)}</div>
                    {q.main_driver && q.risk_level !== 'normal' && <div>Main reason: {q.main_driver}</div>}
                    {q.note && <div>{q.note}</div>}
                    <div className="opacity-70">1 km square · {q.lat.toFixed(3)}, {q.lon.toFixed(3)}</div>
                  </div>
                </Tooltip>
              </Rectangle>
            )
          })}
        </Pane>
      )}
      <Fit geojson={safe} selectedId={selectedId} squares={squares} />
    </MapContainer>
  )
}
