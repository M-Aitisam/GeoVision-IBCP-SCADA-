// packages/dashboard/src/components/map/Basemap.tsx
'use client'

// One basemap for every Leaflet map in the app.
//
// Esri's Canvas tiles: muted grey, so the thematic fill carries the
// information, and served without an API key. CARTO's keyless tiles were used
// before but now carry an "API KEY REQUIRED" watermark. The dark variant
// follows the app theme, so a dark dashboard is not a white map in a dark frame.
import { TileLayer } from 'react-leaflet'

import { useTheme } from '@/context/ThemeContext'

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas'
const ATTRIBUTION = 'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors'

export const BASEMAP_URLS = {
  light: `${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
  dark: `${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
} as const

// Maps also render in tests and embeds without a ThemeProvider; light is the
// safe default there rather than a crash. useContext runs unconditionally
// inside useTheme, so catching its "no provider" error keeps hook order stable.
function useResolvedTheme(): 'light' | 'dark' {
  try {
    return useTheme().resolvedTheme
  } catch {
    return 'light'
  }
}

export default function Basemap() {
  const url = BASEMAP_URLS[useResolvedTheme()]
  // Keyed by URL: react-leaflet does not swap a TileLayer's url in place.
  return <TileLayer key={url} url={url} attribution={ATTRIBUTION} maxZoom={16} />
}
