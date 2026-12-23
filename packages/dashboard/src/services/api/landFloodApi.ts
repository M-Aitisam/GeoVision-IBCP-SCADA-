// packages/dashboard/src/services/api/landFloodApi.ts
//
// Typed client for the land-level (1 km farmland squares) flood nowcast API
// (packages/backend/app/api/v1/endpoints/landgrid_flood.py).
//
// Mounted twice like land drought: '/features/landgrid-flood' for super
// admins and operators, '/officer/landgrid-flood' for field officers. Both
// are scoped server-side to the caller's districts; nothing here filters for
// security.
import apiClient from '@/utils/axios'

import type { LandDroughtBase, LandRiskLevel } from './landDroughtApi'

export type LandFloodBase = LandDroughtBase

export interface FloodDistrict {
  region_id: string
  province: string | null
  district: string | null
  issued_on: string
  window_end: string
  /** True when the row came from data the model never trained on. */
  held_out: boolean
  p_mean: number
  p_max: number
  risk_level: LandRiskLevel
  share_severe: number | null
  share_warning: number | null
  share_watch: number | null
  flooded_now_share: number | null
  main_driver: string | null
  rain_forecast_mm: number | null
  farmland_squares: number | null
  /** Share of radar-seen squares that were under water in the window. */
  observed_flood_share: number | null
  observed_squares: number | null
}

export interface FloodDistrictList {
  model_version: string
  issued_on: string | null
  count: number
  items: FloodDistrict[]
}

export type FloodHistoryPoint = Omit<FloodDistrict, 'region_id' | 'province' | 'district' | 'farmland_squares'>

export interface FloodHistory {
  model_version: string
  region_id: string
  items: FloodHistoryPoint[]
}

export interface FloodSquare {
  cell_id: string
  lon: number
  lat: number
  p_flood: number
  risk_level: LandRiskLevel
  main_driver: string | null
  wet_now: boolean | null
  rain_forecast_mm: number | null
}

export interface FloodSquares {
  model_version: string
  region_id: string
  issued_on: string | null
  count: number
  items: FloodSquare[]
}

const root = (base: LandFloodBase) => `/${base}/landgrid-flood`

const landFloodApi = {
  districts: async (base: LandFloodBase, issuedOn?: string | null) =>
    (await apiClient.get<FloodDistrictList>(`${root(base)}/districts`, {
      params: issuedOn ? { issued_on: issuedOn } : undefined,
    })).data,
  history: async (base: LandFloodBase, regionId: string, since?: string | null) =>
    (await apiClient.get<FloodHistory>(
      `${root(base)}/districts/${encodeURIComponent(regionId)}/history`,
      { params: since ? { since } : undefined },
    )).data,
  squares: async (base: LandFloodBase, regionId: string) =>
    (await apiClient.get<FloodSquares>(
      `${root(base)}/districts/${encodeURIComponent(regionId)}/squares`
    )).data,
}

export default landFloodApi
