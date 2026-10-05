// packages/dashboard/src/services/api/buildingDamageApi.ts
//
// Module 9.5 — building-level damage (/intelligence/damage/buildings).
// Everything here reads persisted results; only `assess` (operators) starts
// Earth Engine work.
import type { FeatureCollection } from 'geojson'
import apiClient, { LONG_TIMEOUT_MS } from '@/utils/axios'

export type BuildingClass = 'DESTROYED' | 'PARTIAL' | 'SAFE' | 'INSUFFICIENT_DATA'
export const BUILDING_CLASSES: BuildingClass[] = ['DESTROYED', 'PARTIAL', 'SAFE', 'INSUFFICIENT_DATA']

export const CLASS_LABEL: Record<BuildingClass, string> = {
  DESTROYED: 'Destroyed',
  PARTIAL: 'Partial damage',
  SAFE: 'Safe',
  INSUFFICIENT_DATA: 'Insufficient data',
}

/** Map/legend colours: severity reds and a neutral grey for "not judged". */
export const CLASS_COLOUR: Record<BuildingClass, string> = {
  DESTROYED: '#b91c1c',
  PARTIAL: '#f97316',
  SAFE: '#16a34a',
  INSUFFICIENT_DATA: '#94a3b8',
}

export type AssessmentStatus =
  | 'ok'
  | 'partial'
  | 'insufficient_sar'
  | 'no_flood_extent'
  | 'footprints_unavailable'
  | 'no_buildings'
  | 'failed'

export interface DamageCounts {
  total_buildings: number
  assessed: number
  destroyed: number
  partial: number
  safe: number
  insufficient_data: number
  insufficient_reasons: Record<string, number>
  damage_density_pct: number | null
  destroyed_share_pct: number | null
  partial_share_pct: number | null
  damage_index: number | null
}

export interface Assessment {
  assessment_id: string
  region_id: string
  province: string | null
  district: string | null
  event_id: string | null
  flood_extent_date: string | null
  status: AssessmentStatus
  status_detail: string | null
  pre_window: [string | null, string | null]
  post_window: [string | null, string | null]
  pre_scene_count: number | null
  post_scene_count: number | null
  footprint_source: string | null
  buildings_in_area: number | null
  buildings_stored: number | null
  invalid_geometries: number | null
  /** Null unless buildings were classified — never fake zeros. */
  counts: DamageCounts | null
  affected_population: number | null
  population_status: string | null
  calculation_version: string
  started_at: string
  finished_at: string | null
}

export interface DistrictDamage extends DamageCounts {
  region_id: string
  province: string | null
  district: string | null
  assessment_id: string
  event_id: string | null
  status: AssessmentStatus
  post_window_end: string | null
  buildings_in_area: number | null
  affected_tehsils: number | null
}

export interface DamageSummary {
  status: string
  data_source: 'timestampdb' | 'no_data'
  detail?: string
  totals:
    | (DamageCounts & { districts_assessed: number; districts_affected: number; buildings_in_flood_areas: number })
    | null
  affected_population?: number | null
  population_status?: string
  districts: DistrictDamage[]
  tehsil_note?: string
}

export interface BuildingRecord {
  building_id: string
  assessment_id: string
  region_id: string
  tehsil: string | null
  latitude: number
  longitude: number
  area_m2: number | null
  pixel_count: number | null
  pre_vv_db: number | null
  post_vv_db: number | null
  post_water_fraction: number | null
  change_pct: number | null
  classification: BuildingClass
  reason: string | null
  province?: string | null
  district?: string | null
  event_id?: string | null
  pre_window?: [string | null, string | null]
  post_window?: [string | null, string | null]
  footprint_source?: string | null
}

export interface DamageGeojson {
  status: string
  data_source: 'timestampdb' | 'no_data'
  detail?: string
  count: number
  assessments?: Assessment[]
  geojson: FeatureCollection
}

export interface ProcessingStatus {
  runs_by_status: Record<string, number>
  last_successful: Assessment | null
  days_since_last_success: number | null
  buildings_processed: number
  invalid_geometries: number
  insufficient_data_buildings: number
  runs_missing_sar: number
  runs_footprints_unavailable: number
  assessable_flood_extents: number
  recent: Assessment[]
}

export interface GeojsonQuery {
  region_id?: string
  assessment_id?: string
  province?: string
  event_id?: string
  classification?: BuildingClass[]
}

const BASE = '/intelligence/damage/buildings'

// Repeatable query params (?classification=A&classification=B).
const paramsSerializer = { indexes: null }

export const buildingDamageApi = {
  summary: async (query: { province?: string; event_id?: string } = {}) =>
    (await apiClient.get<DamageSummary>(`${BASE}/summary`, { params: query })).data,

  geojson: async (query: GeojsonQuery = {}) =>
    (await apiClient.get<DamageGeojson>(`${BASE}/geojson`, { params: query, paramsSerializer })).data,

  assessments: async (regionId: string) =>
    (await apiClient.get<{ assessments: Assessment[] }>(`${BASE}/assessments`, { params: { region_id: regionId } }))
      .data,

  building: async (assessmentId: string, buildingId: string) =>
    (
      await apiClient.get<{ building: BuildingRecord }>(
        `${BASE}/assessments/${encodeURIComponent(assessmentId)}/buildings/${encodeURIComponent(buildingId)}`
      )
    ).data,

  status: async () => (await apiClient.get<ProcessingStatus>(`${BASE}/status`)).data,

  assess: async (regionIds: string[]) =>
    (
      await apiClient.post<{ assessments: Assessment[] }>(`${BASE}/assess`, null, {
        params: { region_id: regionIds },
        paramsSerializer,
        timeout: LONG_TIMEOUT_MS,
      })
    ).data,
}

/** What an assessment's status means, in the brief's wording. */
export function assessmentStatusText(status: AssessmentStatus, detail?: string | null): string {
  switch (status) {
    case 'ok':
    case 'partial':
      return detail ?? 'Assessment complete.'
    case 'insufficient_sar':
      return 'Suitable pre/post Sentinel-1 observations are not available.'
    case 'no_flood_extent':
      return 'No flood extent is available for this district; run flood change detection first.'
    case 'footprints_unavailable':
      return 'Building footprints are not available for this area.'
    case 'no_buildings':
      return 'No building footprints lie inside the flood area.'
    default:
      return 'Damage assessment could not be completed.'
  }
}
