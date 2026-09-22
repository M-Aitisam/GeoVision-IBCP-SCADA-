// packages/dashboard/src/lib/geoPath.ts
//
// Project backend GeoJSON boundaries to SVG path strings, so a report can
// carry a vector district map, identical in the HTML preview and the PDF,
// without screenshotting a Leaflet canvas (tiles are cross-origin and would
// taint it).
//
// Equirectangular with a cos(latitude) correction at the centre of the
// extent. At Pakistan's size (~24°N–37°N) this keeps shapes recognisable,
// and a report map needs recognisable, not survey-grade.
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'

export interface ProjectedRegion {
  regionId: string
  d: string
}

type Ring = Position[]

function polygonsOf(geometry: Geometry | null | undefined): Ring[][] {
  if (!geometry) return []
  if (geometry.type === 'Polygon') return [geometry.coordinates]
  if (geometry.type === 'MultiPolygon') return geometry.coordinates
  if (geometry.type === 'GeometryCollection') return geometry.geometries.flatMap(polygonsOf)
  return []
}

export function projectFeatures(
  collection: FeatureCollection | undefined,
  width: number,
  height: number,
  include?: (regionId: string) => boolean,
  padding = 4
): ProjectedRegion[] {
  const features = (collection?.features ?? []).filter((f: Feature) => {
    const id = String((f.properties as { region_id?: string } | null)?.region_id ?? '')
    return id && (!include || include(id)) && polygonsOf(f.geometry).length > 0
  })
  if (features.length === 0) return []

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const f of features) {
    for (const polygon of polygonsOf(f.geometry)) {
      for (const ring of polygon) {
        for (const [x, y] of ring) {
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
  }
  const kx = Math.cos((((minY + maxY) / 2) * Math.PI) / 180)
  const spanX = Math.max((maxX - minX) * kx, 1e-9)
  const spanY = Math.max(maxY - minY, 1e-9)
  const scale = Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY)
  const offsetX = (width - spanX * scale) / 2
  const offsetY = (height - spanY * scale) / 2

  const px = (x: number) => (offsetX + (x - minX) * kx * scale).toFixed(1)
  const py = (y: number) => (offsetY + (maxY - y) * scale).toFixed(1)

  return features.map((f) => {
    const d = polygonsOf(f.geometry)
      .flatMap((polygon) =>
        polygon.map((ring) => ring.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${px(x)} ${py(y)}`).join(' ') + ' Z')
      )
      .join(' ')
    return { regionId: String((f.properties as { region_id: string }).region_id), d }
  })
}
