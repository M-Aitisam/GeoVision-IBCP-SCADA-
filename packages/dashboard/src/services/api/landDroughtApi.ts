// packages/dashboard/src/services/api/landDroughtApi.ts
//
// Typed client for the land-level (1 km farmland squares) drought API
// (packages/backend/app/api/v1/endpoints/landgrid_drought.py).
//
// The same router is mounted twice: '/features/landgrid-drought' for super
// admins and operators, '/officer/landgrid-drought' for field officers (an
// officer token only reaches /officer/*). Both are scoped server-side to the
// caller's districts; nothing here filters for security.
import apiClient from '@/utils/axios'

export type LandDroughtBase = 'features' | 'officer'
export type LandRiskLevel = 'normal' | 'watch' | 'warning' | 'severe'

export interface WheatDistrict {
  region_id: string
  province: string | null
  district: string | null
  harvest_year: number
  issued_on: string
  /** True when the row came from a model trained WITHOUT that year. */
  held_out: boolean
  p_drought: number
  risk_level: LandRiskLevel
  share_severe: number | null
  share_warning: number | null
  share_watch: number | null
  main_driver: string | null
  farmland_squares: number | null
  yield_anomaly: number | null
  drought_impact: boolean | null
  loss_cause: string | null
}

export interface WheatDistrictList {
  model_version: string
  harvest_year: number | null
  count: number
  items: WheatDistrict[]
}

export type WheatHistoryPoint = Omit<WheatDistrict, 'region_id' | 'province' | 'district' | 'farmland_squares'>

export interface WheatHistory {
  model_version: string
  region_id: string
  items: WheatHistoryPoint[]
}

export interface WheatSquare {
  cell_id: string
  lon: number
  lat: number
  p_drought: number
  risk_level: LandRiskLevel
  main_driver: string | null
}

export interface WheatSquares {
  model_version: string
  region_id: string
  harvest_year: number | null
  count: number
  items: WheatSquare[]
}

export interface KharifCondition {
  region_id: string
  province: string | null
  district: string | null
  year: number
  condition_pct: number | null
  share_very_dry: number | null
  rain_3m_pct: number | null
  soil_pct: number | null
  ndvi_pct: number | null
  et_ratio_pct: number | null
  canal_supply_pct: number | null
}

export interface KharifConditionList {
  method_version: string
  year: number | null
  note: string
  count: number
  items: KharifCondition[]
}

const root = (base: LandDroughtBase) => `/${base}/landgrid-drought`

const landDroughtApi = {
  wheatDistricts: async (base: LandDroughtBase, harvestYear?: number | null) =>
    (await apiClient.get<WheatDistrictList>(`${root(base)}/wheat/districts`, {
      params: harvestYear ? { harvest_year: harvestYear } : undefined,
    })).data,
  wheatHistory: async (base: LandDroughtBase, regionId: string) =>
    (await apiClient.get<WheatHistory>(
      `${root(base)}/wheat/districts/${encodeURIComponent(regionId)}/history`
    )).data,
  wheatSquares: async (base: LandDroughtBase, regionId: string) =>
    (await apiClient.get<WheatSquares>(
      `${root(base)}/wheat/districts/${encodeURIComponent(regionId)}/squares`
    )).data,
  kharifDistricts: async (base: LandDroughtBase, year?: number | null) =>
    (await apiClient.get<KharifConditionList>(`${root(base)}/kharif/districts`, {
      params: year ? { year } : undefined,
    })).data,
}

export default landDroughtApi
