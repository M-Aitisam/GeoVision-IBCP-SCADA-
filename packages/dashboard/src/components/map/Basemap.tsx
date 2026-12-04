// packages/dashboard/src/components/map/Basemap.tsx
'use client'

// One basemap for every Leaflet map in the app.
//
// Esri's Canvas tiles: muted grey, so the thematic fill carries the
// information, and served without an API key. CARTO's keyless tiles were used
// before but now carry an "API KEY REQUIRED" watermark. The dark variant
// follows the app theme, so a dark dashboard is not a white map in a dark frame.
import { TileLayer } from 'react-leaflet'

import { BASEMAP_ATTRIBUTION, BASEMAP_URLS, useResolvedTheme } from './basemapUrls'

export { BASEMAP_URLS }

export default function Basemap() {
  const url = BASEMAP_URLS[useResolvedTheme()]
  // Keyed by URL: react-leaflet does not swap a TileLayer's url in place.
  return <TileLayer key={url} url={url} attribution={BASEMAP_ATTRIBUTION} maxZoom={16} />
}
