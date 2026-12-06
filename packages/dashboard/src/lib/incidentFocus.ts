// packages/dashboard/src/lib/incidentFocus.ts
//
// "Analyze on Map": the link from the Incident Review page to GIS Command,
// centred on the incident, with Street View open there. Both ends live here so
// the parameter names cannot drift apart.

export interface IncidentFocus {
  lat: number
  lng: number
  label: string
  /** The report, so the map can link back to it. */
  reportId: string | null
  /** Open the Street View panel on arrival. */
  streetView: boolean
}

function coordinate(raw: string | null, limit: number): number | null {
  if (raw === null || raw.trim() === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && Math.abs(n) <= limit ? n : null
}

/** The GIS Command URL for a point. The flat map: it is the one that zooms to street scale. */
export function analyzeOnMapHref(p: {
  lat: number
  lng: number
  regionId?: string | null
  reportId?: string | null
  label?: string | null
}): string {
  const q = new URLSearchParams({ view: 'map', dim: '2d', lat: p.lat.toFixed(6), lng: p.lng.toFixed(6), sv: '1' })
  if (p.regionId) q.set('region', p.regionId)
  if (p.reportId) q.set('incident', p.reportId)
  if (p.label) q.set('label', p.label)
  return `/geovision?${q}`
}

/** The focus a GIS Command URL asks for, or null when it names no valid point. */
export function parseIncidentFocus(params: URLSearchParams): IncidentFocus | null {
  const lat = coordinate(params.get('lat'), 90)
  const lng = coordinate(params.get('lng'), 180)
  if (lat === null || lng === null) return null
  const reportId = params.get('incident')
  const label = (params.get('label') || (reportId ? `Incident ${reportId}` : 'Incident location')).slice(0, 120)
  return { lat, lng, label, reportId, streetView: params.get('sv') === '1' }
}

/** Where the incident is: its GPS fix, else its district's centre (said so in the label). */
export function incidentPoint(
  report: { latitude: number | null; longitude: number | null; report_id: string },
  district: { centroid_lat: number | null; centroid_lon: number | null; district: string | null } | null
): { lat: number; lng: number; label: string; exact: boolean } | null {
  if (report.latitude !== null && report.longitude !== null) {
    return { lat: report.latitude, lng: report.longitude, label: `Incident ${report.report_id}`, exact: true }
  }
  if (district && district.centroid_lat !== null && district.centroid_lon !== null) {
    return {
      lat: district.centroid_lat,
      lng: district.centroid_lon,
      label: `${district.district ?? 'District'} centre (no GPS fix on ${report.report_id})`,
      exact: false,
    }
  }
  return null
}
