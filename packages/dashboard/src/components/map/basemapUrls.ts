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

/**
 * Basemap styles the GIS Command map offers. All are Esri ArcGIS Online tile
 * services that need no API key, so nothing secret reaches the browser.
 * 'default' is the muted grey canvas above and follows the app theme; the
 * others are fixed. Street-level imagery is not a basemap (it is a panorama
 * viewer) and lives in StreetViewPanel.
 */
export type BasemapStyle = 'default' | 'street' | 'satellite' | 'hybrid' | 'terrain'

const ARCGIS = 'https://server.arcgisonline.com/ArcGIS/rest/services'
const tile = (service: string) => `${ARCGIS}/${service}/MapServer/tile/{z}/{y}/{x}`

export const BASEMAP_STYLES: Array<{ key: BasemapStyle; label: string; description: string }> = [
  { key: 'default', label: 'Default', description: 'Muted grey canvas, so the hazard colours carry the information' },
  { key: 'street', label: 'Street', description: 'Roads, places and administrative names (Esri World Street Map)' },
  { key: 'satellite', label: 'Satellite', description: 'Satellite and aerial imagery (Esri World Imagery)' },
  { key: 'hybrid', label: 'Hybrid', description: 'Satellite imagery with place names and boundaries on top' },
  { key: 'terrain', label: 'Terrain', description: 'Shaded relief with roads and places (Esri World Topographic Map)' },
]

export interface BasemapSpec {
  /** Base raster tiles. */
  base: string
  /** Transparent label tiles drawn above the base, when the style has them. */
  labels: string | null
  attribution: string
  maxZoom: number
}

const IMAGERY_ATTRIBUTION =
  'Imagery &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, Maxar, Earthstar Geographics, and the GIS User Community'

export function basemapSpec(style: BasemapStyle, theme: 'light' | 'dark'): BasemapSpec {
  switch (style) {
    case 'street':
      return { base: tile('World_Street_Map'), labels: null, attribution: BASEMAP_ATTRIBUTION, maxZoom: 18 }
    case 'satellite':
      return { base: tile('World_Imagery'), labels: null, attribution: IMAGERY_ATTRIBUTION, maxZoom: 18 }
    case 'hybrid':
      return {
        base: tile('World_Imagery'),
        labels: tile('Reference/World_Boundaries_and_Places'),
        attribution: IMAGERY_ATTRIBUTION,
        maxZoom: 18,
      }
    case 'terrain':
      return { base: tile('World_Topo_Map'), labels: null, attribution: BASEMAP_ATTRIBUTION, maxZoom: 18 }
    default:
      return { base: BASEMAP_URLS[theme], labels: null, attribution: BASEMAP_ATTRIBUTION, maxZoom: 16 }
  }
}

/**
 * District fill opacity for a basemap. Over imagery the hazard fill is made
 * lighter so the ground underneath can still be seen; over the grey canvas it
 * stays strong.
 */
export function fillOpacityFor(style: BasemapStyle): number {
  return style === 'default' ? 0.78 : style === 'street' || style === 'terrain' ? 0.6 : 0.5
}

export function isBasemapStyle(value: unknown): value is BasemapStyle {
  return BASEMAP_STYLES.some((s) => s.key === value)
}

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
