// packages/dashboard/src/components/map/Basemap.tsx
'use client'

// One basemap for every Leaflet map in the app.
//
// Esri's Canvas tiles: muted grey, so the thematic fill carries the
// information, and served without an API key. CARTO's keyless tiles were used
// before but now carry an "API KEY REQUIRED" watermark. The dark variant
// follows the app theme, so a dark dashboard is not a white map in a dark frame.
import { Pane, TileLayer } from 'react-leaflet'

import { BASEMAP_URLS, basemapSpec, useResolvedTheme, type BasemapStyle } from './basemapUrls'

export { BASEMAP_URLS }

export default function Basemap({ style = 'default' }: { style?: BasemapStyle }) {
  const spec = basemapSpec(style, useResolvedTheme())
  // Keyed by URL: react-leaflet does not swap a TileLayer's url in place.
  return (
    <>
      <TileLayer key={spec.base} url={spec.base} attribution={spec.attribution} maxZoom={spec.maxZoom} maxNativeZoom={spec.maxZoom} />
      {spec.labels && (
        // Place names sit above the district fill (overlay pane is 400) and
        // never take clicks meant for the districts.
        <Pane name="basemap-labels" style={{ zIndex: 460, pointerEvents: 'none' }}>
          <TileLayer key={spec.labels} url={spec.labels} maxZoom={spec.maxZoom} maxNativeZoom={spec.maxZoom} />
        </Pane>
      )}
    </>
  )
}
