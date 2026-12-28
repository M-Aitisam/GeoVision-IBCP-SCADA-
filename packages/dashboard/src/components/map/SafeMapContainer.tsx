// packages/dashboard/src/components/map/SafeMapContainer.tsx
'use client'

// A drop-in for react-leaflet's <MapContainer> that survives React's strict
// mode double mount. react-leaflet 4 creates the map in a ref callback; when
// React calls that callback twice on one node (React 19 in development, as
// Next 16 runs it) Leaflet throws "Map container is already initialized".
// Here the map is made in an effect whose cleanup removes it (Leaflet's
// remove() clears the node's marker), so a second mount starts clean.
// Children get the same Leaflet context MapContainer gives them.
import { createLeafletContext, LeafletProvider } from '@react-leaflet/core'
import L, { type MapOptions } from 'leaflet'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'

export interface SafeMapContainerProps extends MapOptions {
  center: L.LatLngExpression
  zoom: number
  className?: string
  style?: CSSProperties
  children?: ReactNode
}

export default function SafeMapContainer({ center, zoom, className, style, children, ...options }: SafeMapContainerProps) {
  const node = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<L.Map | null>(null)
  // Options are read once, as MapContainer does: later changes are ignored.
  const initial = useRef({ center, zoom, options })

  useEffect(() => {
    if (!node.current) return
    const { center: c, zoom: z, options: o } = initial.current
    const m = new L.Map(node.current, o).setView(c, z)
    setMap(m)
    return () => {
      m.remove()
      setMap(null)
    }
  }, [])

  const context = useMemo(() => (map ? createLeafletContext(map) : null), [map])

  return (
    <div ref={node} className={className} style={style}>
      {context && <LeafletProvider value={context}>{children}</LeafletProvider>}
    </div>
  )
}
