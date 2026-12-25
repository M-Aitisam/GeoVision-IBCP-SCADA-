// packages/dashboard/src/services/api/officerApi.ts
//
// Typed client for the field officer API (packages/backend/app/api/v1/
// endpoints/officer.py). Every district-level call is scoped server-side to
// the officer's assigned districts; nothing here filters for security.
//
// Shapes mirror the backend; where the backend passes through an existing
// handler's response (hazards, forecast, region detail, flood extent) the
// existing types are reused rather than redeclared.
import { REPORT_STATE_LABEL } from '@/lib/reportWorkflow'
import apiClient from '@/utils/axios'
import type { AlertItem, FieldReport } from './geovisionApi'
import type { ForecastDetail, ForecastSummary } from './forecastApi'

export interface OfficerDistrict {
  region_id: string
  district: string | null
  province: string | null
  area_km2?: number | null
  centroid_lat?: number | null
  centroid_lon?: number | null
  /** [min_lon, min_lat, max_lon, max_lat] */
  bbox?: [number | null, number | null, number | null, number | null]
}

export interface OfficerProfile {
  user: {
    id: string
    username: string
    email: string
    full_name: string | null
    role: string
    team: string | null
    is_active: boolean
    created_at: string | null
    last_login_at: string | null
  }
  districts: OfficerDistrict[]
  assigned: boolean
  detail: string | null
}

export interface HazardLevel {
  score: number | null
  level: string | null
  confidence: number | null
  primary_driver: string | null
  reason: string | null
  status: string | null
}

export interface HazardSummary {
  /** The analytics cycle the levels are from; null when never scored. */
  reference_date: string | null
  /** Points each hazard adds to the combined score. */
  breakdown?: Record<string, number>
  by_hazard: Partial<Record<'drought' | 'flood' | 'crop_stress' | 'heat_stress' | 'multi_hazard' | string, HazardLevel>>
}

export interface DatasetLatest {
  dataset: string
  latest_observation: string | null
}

export interface DroughtScoreLatest {
  region_id: string
  score_date: string
  drought_score: number
  severity: string
  [key: string]: unknown
}

export interface DistrictCard extends OfficerDistrict {
  hazards: HazardSummary
  forecast: ForecastDetail | null
  forecast_note: string | null
  forecast_days?: ForecastDay[]
  drought_score: DroughtScoreLatest | null
  drought_score_note: string | null
  datasets: DatasetLatest[]
  alerts: { open: number; unread: number }
}

export interface OfficerReport extends FieldReport {
  district?: string | null
  province?: string | null
  photo_count?: number
  document_count?: number
  photos?: ReportPhoto[]
  documents?: ReportDocument[]
}

/** Pixel-colour hint (backend services/photo_analysis.py), not a verdict. Shares are 0 to 1. */
export interface PhotoAnalysis {
  water_share: number
  drought_share: number
  label: 'flood' | 'drought' | 'normal'
}

export interface ReportPhoto {
  id: number
  content_type: string
  size_bytes: number
  uploaded_by: string
  uploaded_at: string | null
  /** API path (relative to the API base), fetched with the session token. */
  url: string
  /** Short-lived direct Storage URL, loads without the API; null when signing failed. */
  signed_url?: string | null
  /** Null when the photo was not analysed. */
  analysis?: PhotoAnalysis | null
}

/** A PDF, Word file or image attached to a report. */
export interface ReportDocument {
  id: number
  report_id: string
  filename: string
  content_type: string
  size_bytes: number
  uploaded_by: string
  uploaded_at: string | null
  /** API path, as for photos. */
  url: string
  signed_url?: string | null
}

/** One of the 7 days after the newest satellite data; nulls when no forecast was made for it. */
export interface ForecastDay {
  day: number
  date: string
  class_name: string | null
  confidence: number | null
  score: number | null
}

/** What a reviewer did with one of the officer's reports. */
export interface OfficerNotification {
  report_id: string
  title: string
  message: string
  note: string | null
  status: string
  updated_at: string | null
  read: boolean
}

export interface Overview {
  checked_at: string
  assigned: boolean
  districts: DistrictCard[]
  recent_reports: OfficerReport[]
}

export interface HazardDetail {
  hazard: string
  score: number | null
  level: string | null
  confidence: number | null
  primary_driver: string | null
  reason: string | null
  status: string | null
  contributors: HazardContributorItem[]
}

/**
 * One input to a hazard score. For the combined (multi_hazard) score,
 * `component` is the hazard it came from (drought, flood, heat_stress, ...).
 */
export interface HazardContributorItem {
  component?: string
  name?: string
  label?: string
  detail?: string | null
  weight?: number | null
  contribution?: number | null
  anomaly?: number | null
  direction?: string | null
  value?: unknown
}

export interface FloodRegionSummary {
  region_id: string
  observation_date: string
  status: string | null
  severity: string | null
  inundation_area_km2: number | null
  new_water_area_km2: number | null
  permanent_water_area_km2: number | null
  inundation_cropland_km2: number | null
  inundation_seasonal_km2: number | null
  polygon_count: number | null
  calculation_version: string | null
  [key: string]: unknown
}

export interface DistrictDetail {
  region: OfficerDistrict
  observations: {
    data_source: string
    period?: { start: string; end: string }
    region: Record<string, unknown> | null
    trends?: Record<string, { current: number | null; previous: number | null; change: number | null; direction?: string | null }>
    detail?: string
  } | null
  datasets: DatasetLatest[]
  hazards: {
    data_source: string
    reference_date?: string
    hazards: HazardDetail[]
    disclaimer?: string
  } | null
  forecast: ForecastDetail | null
  forecast_note: string | null
  forecast_history: ForecastSummary[]
  drought_score: DroughtScoreLatest | null
  drought_score_note: string | null
  flood: { regions: FloodRegionSummary[]; detail: string | null; disclaimer: string | null }
}

export interface TimeseriesPoint {
  observation_date: string
  value: number | null
  unit: string | null
  dataset: string
}

export interface HazardHistory {
  hazard: string
  count: number
  scored_count: number
  direction: string | null
  delta: number | null
  points: { reference_date: string; score: number | null; level: string | null; confidence: number | null }[]
  detail: string | null
}

export interface GeoFeature {
  type: 'Feature'
  geometry: GeoJSON.Geometry | null
  properties: Record<string, unknown>
}

export interface OfficerMap {
  region_ids: string[]
  boundaries: { type: 'FeatureCollection'; features: GeoFeature[] }
  boundary_note: string | null
  hazards: Record<string, HazardSummary>
  flood: { type: 'FeatureCollection'; features: GeoFeature[] }
  flood_regions: FloodRegionSummary[]
  alerts: AlertItem[]
}

export interface OfficerAlert extends AlertItem {
  read: boolean
  read_at: string | null
  created_at?: string | null
  updated_at?: string | null
}

export interface ReportOptions {
  kinds: ('field_report' | 'incident')[]
  categories: { value: string; label: string }[]
  severities: string[]
  photo: { enabled: boolean; max_bytes: number; max_per_report: number; types: string[] }
  /** Absent from servers older than migration 0031. */
  document?: { enabled: boolean; max_bytes: number; max_per_report: number }
}

export interface NewOfficerReport {
  report_kind: 'field_report' | 'incident'
  category: string
  title: string
  description: string
  region_id: string
  observed_at?: string | null
  location_description?: string | null
  latitude?: number | null
  longitude?: number | null
  severity?: string | null
  notes?: string | null
  alert_id?: string | null
}

export interface OfficerAccount {
  id: string
  username: string
  full_name: string | null
  email: string
  is_active: boolean
  districts: OfficerDistrict[]
  /** 'field_officer' or 'operator'; absent from older servers (field officer). */
  role?: string
  /** 20 for a field officer, 1 for an operator. */
  max_districts?: number
}

const enc = encodeURIComponent

export const officerApi = {
  me: async () => (await apiClient.get<OfficerProfile>('/officer/me')).data,
  options: async () => (await apiClient.get<ReportOptions>('/officer/options')).data,
  overview: async () => (await apiClient.get<Overview>('/officer/overview')).data,
  district: async (regionId: string) =>
    (await apiClient.get<DistrictDetail>(`/officer/districts/${enc(regionId)}`)).data,
  timeseries: async (regionId: string, metric: string, days = 365) =>
    (
      await apiClient.get<{ series: TimeseriesPoint[]; count: number; metric: string; data_source: string }>(
        `/officer/districts/${enc(regionId)}/timeseries`,
        { params: { metric, days } }
      )
    ).data,
  hazardHistory: async (regionId: string, hazard: string, limit = 24) =>
    (
      await apiClient.get<HazardHistory>(`/officer/districts/${enc(regionId)}/hazard-history`, {
        params: { hazard, limit },
      })
    ).data,
  map: async () => (await apiClient.get<OfficerMap>('/officer/map', { timeout: 90_000 })).data,
  alerts: async (state: 'open' | 'all' = 'open', unreadOnly = false) =>
    (
      await apiClient.get<{ count: number; unread: number; alerts: OfficerAlert[]; disclaimer: string }>(
        '/officer/alerts',
        { params: { state, unread_only: unreadOnly } }
      )
    ).data,
  markRead: async (alertId: string) =>
    (await apiClient.post<{ alert_id: string; read: boolean }>(`/officer/alerts/${enc(alertId)}/read`)).data,
  markAllRead: async () => (await apiClient.post<{ marked: number }>('/officer/alerts/read-all')).data,
  reports: async (kind?: 'field_report' | 'incident') =>
    (
      await apiClient.get<{ count: number; reports: OfficerReport[] }>('/officer/reports', {
        // The server's most, so counts made from this list are complete.
        params: { limit: 500, ...(kind ? { kind } : {}) },
      })
    ).data,
  report: async (reportId: string) =>
    (await apiClient.get<{ report: OfficerReport }>(`/officer/reports/${enc(reportId)}`)).data,
  submit: async (report: NewOfficerReport) =>
    (await apiClient.post<{ report: OfficerReport }>('/officer/reports', report)).data,
  /** Attaches the photo and analyses its colours in one request. */
  analyzePhoto: async (reportId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return (
      await apiClient.post<{ photo: ReportPhoto }>(`/officer/reports/${enc(reportId)}/analyze-photo`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 60_000,
      })
    ).data
  },
  /** The photo bytes, as an object URL the caller must revoke. */
  photoUrl: async (photo: ReportPhoto) => {
    const { data } = await apiClient.get<Blob>(photo.url, { responseType: 'blob' })
    return URL.createObjectURL(data)
  },
  update: async (reportId: string, report: NewOfficerReport) =>
    (await apiClient.put<{ report: OfficerReport }>(`/officer/reports/${enc(reportId)}`, report)).data,
  remove: async (reportId: string) =>
    (await apiClient.delete<{ report_id: string; deleted: boolean }>(`/officer/reports/${enc(reportId)}`)).data,
  uploadDocument: async (reportId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return (
      await apiClient.post<{ document: ReportDocument }>(`/officer/reports/${enc(reportId)}/documents`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 120_000,
      })
    ).data
  },
  documents: async () =>
    (await apiClient.get<{ count: number; documents: (ReportDocument & { report_title: string | null })[] }>('/officer/documents')).data,
  /** The file as an object URL the caller must revoke: straight from Storage, else through the API. */
  documentUrl: async (doc: ReportDocument) => {
    if (doc.signed_url) {
      const direct = await fetch(doc.signed_url).catch(() => null)
      if (direct?.ok) return URL.createObjectURL(await direct.blob())
    }
    const { data } = await apiClient.get<Blob>(doc.url, { responseType: 'blob', timeout: 120_000 })
    return URL.createObjectURL(data)
  },
  notifications: async () =>
    (await apiClient.get<{ count: number; unread: number; items: OfficerNotification[] }>('/officer/notifications')).data,
  markReportRead: async (reportId: string) =>
    (await apiClient.post(`/officer/notifications/${enc(reportId)}/read`)).data,
  markAllReportsRead: async () => (await apiClient.post<{ marked: number }>('/officer/notifications/read-all')).data,
  // Administration (admin / super_admin).
  officers: async () => (await apiClient.get<{ officers: OfficerAccount[] }>('/officer/admin/officers')).data,
  allDistricts: async () =>
    (await apiClient.get<{ districts: { region_id: string; district: string | null; province: string | null }[] }>(
      '/officer/admin/districts'
    )).data,
  assign: async (userId: string, regionIds: string[]) =>
    (await apiClient.put<{ user_id: string; region_ids: string[] }>(
      `/officer/admin/assignments/${enc(userId)}`,
      { region_ids: regionIds }
    )).data,
}

export const CATEGORY_LABEL: Record<string, string> = {
  flood_observation: 'Flood observation',
  drought_conditions: 'Drought conditions',
  crop_damage: 'Crop damage',
  agricultural_stress: 'Agricultural stress',
  infrastructure_damage: 'Infrastructure damage',
  other_environmental: 'Other environmental incident',
}

/** Report states as words; the chain of command lives in lib/reportWorkflow. */
export const STATUS_LABEL: Record<string, string> = REPORT_STATE_LABEL

export default officerApi
