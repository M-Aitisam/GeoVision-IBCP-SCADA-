// packages/dashboard/src/components/map/basemapUrls.ts
//
// The basemap tiles and theme hook shared by the Leaflet maps (Basemap.tsx)
// and the MapLibre 3D map. Kept free of Leaflet imports so the 3D bundle does
// not pull Leaflet in, and the 2D bundle does not pull MapLibre in.
//
// Esri's Canvas tiles: muted grey, so the thematic fill carries the
// information, and served without an API key.
import { useTheme } from '@/context/ThemeContext'

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas'

export const BASEMAP_ATTRIBUTION =
  'Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors'

export const BASEMAP_URLS = {
  light: `${ESRI}/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
  dark: `${ESRI}/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
} as const

// Maps also render in tests and embeds without a ThemeProvider; light is the
// safe default there rather than a crash. useContext runs unconditionally
// inside useTheme, so catching its "no provider" error keeps hook order stable.
export function useResolvedTheme(): 'light' | 'dark' {
  try {
    return useTheme().resolvedTheme
  } catch {
    return 'light'
  }
}
