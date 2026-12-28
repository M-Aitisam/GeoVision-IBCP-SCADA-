// packages/dashboard/src/components/drought/LandSquaresMap.tsx
'use client'

// One district's 1 km farmland squares coloured by risk level (wheat drought
// or flood: callers pass the shared MapSquare shape). Drawn
// on a canvas renderer: a large district has ~8,000 squares, which SVG paths
// would make sluggish. Load through LandSquaresMapLazy (Leaflet needs window).
import 'leaflet/dist/leaflet.css'

import type { LatLngBoundsExpression } from 'leaflet'
import { useEffect, useMemo } from 'react'
import { Rectangle, Tooltip, useMap } from 'react-leaflet'

import Basemap from '@/components/map/Basemap'
import SafeMapContainer from '@/components/map/SafeMapContainer'
import { landLevelColour, landLevelLabel, pct, squareHalfSize } from '@/lib/landDrought'

/** One square to draw: centre, level, probability and an optional reason. */
export interface MapSquare {
  cell_id: string
  lon: number
  lat: number
  risk_level: string
  p: number
  main_driver: string | null
  /** Extra line in the tooltip, e.g. "Under water now (radar)". */
  note?: string | null
}

function FitBounds({ bounds }: { bounds: LatLngBoundsExpression | null }) {
  const map = useMap()
  useEffect(() => {
    if (bounds) map.fitBounds(bounds, { padding: [12, 12] })
  }, [map, bounds])
  return null
}

export default function LandSquaresMap({ squares }: { squares: MapSquare[] }) {
  const bounds = useMemo<LatLngBoundsExpression | null>(() => {
    if (!squares.length) return null
    let s = 90, w = 180, n = -90, e = -180
    for (const q of squares) {
      s = Math.min(s, q.lat); n = Math.max(n, q.lat)
      w = Math.min(w, q.lon); e = Math.max(e, q.lon)
    }
    return [[s, w], [n, e]]
  }, [squares])

  return (
    <SafeMapContainer
      center={[30.4, 69.3]}
      zoom={6}
      preferCanvas
      scrollWheelZoom={false}
      className="h-full w-full"
    >
      <Basemap />
      <FitBounds bounds={bounds} />
      {squares.map((q) => {
        const { dLat, dLon } = squareHalfSize(q.lat)
        const colour = landLevelColour(q.risk_level)
        return (
          <Rectangle
            key={q.cell_id}
            bounds={[[q.lat - dLat, q.lon - dLon], [q.lat + dLat, q.lon + dLon]]}
            pathOptions={{ color: colour, weight: 0, fillColor: colour, fillOpacity: 0.7 }}
          >
            <Tooltip sticky>
              <div className="text-xs">
                <div className="font-medium">{landLevelLabel(q.risk_level)} · {pct(q.p)}</div>
                {q.main_driver && q.risk_level !== 'normal' && <div>Main reason: {q.main_driver}</div>}
                {q.note && <div>{q.note}</div>}
                <div className="opacity-70">Square {q.cell_id} · {q.lat.toFixed(3)}, {q.lon.toFixed(3)}</div>
              </div>
            </Tooltip>
          </Rectangle>
        )
      })}
    </SafeMapContainer>
  )
}
