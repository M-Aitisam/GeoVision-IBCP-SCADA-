'use client'

// Markers, grouped by distance, and the heatmap for the flat map. The 3D map
// draws the same points itself (DistrictMap3D).
import L from 'leaflet'
import { useEffect, useMemo, useState } from 'react'
import { Marker, Pane, Popup, useMap, useMapEvents } from 'react-leaflet'

import PointPopup from '@/components/map/PointPopup'
import { clusterColour, clusterPoints, HEAT_RADIUS, HEAT_STOPS, heatWeight, isOneSpot, markerInk, type Cluster, type MapPoint } from '@/lib/mapPoints'

function iconFor(cluster: Cluster): L.DivIcon {
  const n = cluster.points.length
  const colour = clusterColour(cluster)
  const size = n === 1 ? 16 : Math.min(44, 26 + n)
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    // Built from numbers and fixed colours only; nothing here comes from a user.
    html: `<span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:9999px;background:${colour};color:${markerInk(colour)};border:2px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.4);font:600 12px/1 inherit">${n > 1 ? n : ''}</span>`,
  })
}

export function ClusterMarkers({ points }: { points: MapPoint[] }) {
  const map = useMap()
  const [zoom, setZoom] = useState(map.getZoom())
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) })
  const clusters = useMemo(() => clusterPoints(points, zoom), [points, zoom])
  return (
    <Pane name="map-points" style={{ zIndex: 620 }}>
      {clusters.map((c) => {
        const opens = c.points.length === 1 || isOneSpot(c)
        const name = c.points.length === 1 ? c.points[0].label : `${c.points.length} alerts and reports`
        return (
          <Marker
            key={c.id}
            position={[c.lat, c.lng]}
            icon={iconFor(c)}
            title={name}
            alt={name}
            eventHandlers={
              opens ? undefined : { click: () => map.fitBounds(L.latLngBounds(c.points.map((p) => [p.lat, p.lng])), { padding: [60, 60], maxZoom: 14 }) }
            }
          >
            {opens && <Popup><PointPopup points={c.points} /></Popup>}
          </Marker>
        )
      })}
    </Pane>
  )
}

/** 256 RGBA steps from the first stop to the last. */
function heatPalette(): Uint8ClampedArray | null {
  const canvas = document.createElement('canvas')
  canvas.width = 256
  canvas.height = 1
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const gradient = ctx.createLinearGradient(0, 0, 256, 0)
  for (const [at, colour] of HEAT_STOPS) gradient.addColorStop(at, colour)
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 256, 1)
  return ctx.getImageData(0, 0, 256, 1).data
}

/** Density of the points, weighted by severity, on a canvas redrawn when the view settles. */
export function HeatLayer({ points }: { points: MapPoint[] }) {
  const map = useMap()
  useEffect(() => {
    const canvas = L.DomUtil.create('canvas', 'leaflet-zoom-hide') as HTMLCanvasElement
    canvas.style.pointerEvents = 'none'
    map.getPanes().overlayPane.appendChild(canvas)
    const palette = heatPalette()

    const draw = () => {
      const size = map.getSize()
      const ctx = canvas.getContext('2d')
      if (!ctx || !palette || !size.x || !size.y) return
      L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]))
      canvas.width = size.x
      canvas.height = size.y
      for (const p of points) {
        const { x, y } = map.latLngToContainerPoint([p.lat, p.lng])
        if (x < -HEAT_RADIUS || y < -HEAT_RADIUS || x > size.x + HEAT_RADIUS || y > size.y + HEAT_RADIUS) continue
        const blob = ctx.createRadialGradient(x, y, 0, x, y, HEAT_RADIUS)
        blob.addColorStop(0, `rgb(0 0 0 / ${heatWeight(p) * 0.7})`)
        blob.addColorStop(1, 'rgb(0 0 0 / 0)')
        ctx.fillStyle = blob
        ctx.fillRect(x - HEAT_RADIUS, y - HEAT_RADIUS, HEAT_RADIUS * 2, HEAT_RADIUS * 2)
      }
      // Overlapping blobs have added up in the alpha channel; colour by it.
      const image = ctx.getImageData(0, 0, size.x, size.y)
      for (let i = 0; i < image.data.length; i += 4) {
        const a = image.data[i + 3]
        if (!a) continue
        image.data.set(palette.subarray(a * 4, a * 4 + 3), i)
        image.data[i + 3] = Math.min(210, a * 1.4)
      }
      ctx.putImageData(image, 0, 0)
    }
    draw()
    map.on('moveend zoomend resize', draw)
    return () => {
      map.off('moveend zoomend resize', draw)
      canvas.remove()
    }
  }, [map, points])
  return null
}
