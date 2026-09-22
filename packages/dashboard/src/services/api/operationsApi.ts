// packages/dashboard/src/services/api/operationsApi.ts
//
// Typed clients for the endpoints the operational modules (F2–F7) use beyond
// the existing geovisionApi/intelligenceApi. Every type mirrors a backend
// response read from source:
//
//   droughtApi   app/api/v1/endpoints/drought.py          (Module 9.2)
//   alertOpsApi  app/api/v1/endpoints/intelligence.py     (list, acknowledge)
//                app/api/v1/endpoints/field_reports.py    (lifecycle, history)
//   adminApi     app/api/v1/endpoints/auth.py, ingestion.py, intelligence.py,
//                ml.py, drought.py
//
// No field here is guessed. Where the backend returns an open dict
// (alert `evidence`), the type says so and the UI renders it generically.
import apiClient from '@/utils/axios'
import type { AlertItem, HazardKey } from './geovisionApi'

function clean(params: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== '')
  )
}

// ---------------------------------------------------------------------------
// Module 9.2 — drought scores  (/features/drought)
// ---------------------------------------------------------------------------

export type DroughtTierLabel = 'Normal' | 'Watch' | 'Moderate' | 'Severe' | 'Extreme'

export interface DroughtScoreItem {
  region_id: string
  region_type: string
  province: string | null
  district: string | null
  /** 0–100, HIGHER = HEALTHIER (Module 9.2 convention). */
  drought_score: number
  /** Tier after two-week hysteresis. */
  severity: DroughtTierLabel
  score_date: string
  ndvi_value: number | null
  spi_value: number | null
  lst_anomaly_c: number | null
}

export interface DroughtScoreList {
  count: number
  province: string | null
  items: DroughtScoreItem[]
}

export interface DroughtScoreDetail extends DroughtScoreItem {
  previous_severity: string | null
  raw_severity: DroughtTierLabel
  ndvi_scaled: number | null
  spi_scaled: number | null
  lst_scaled: number | null
  ndvi_observation_date: string | null
  spi_reference_years: number | null
  lst_observation_date: string | null
  calculation_version: string
}

export interface DroughtHistoryPoint {
  score_date: string
  drought_score: number
  severity: DroughtTierLabel
  raw_severity: DroughtTierLabel
  ndvi_value: number | null
  spi_value: number | null
  lst_anomaly_c: number | null
}

export interface DroughtHistory {
  region_id: string
  region_type: string
  start: string | null
  end: string | null
  count: number
  items: DroughtHistoryPoint[]
}

export interface DroughtComputationSummary {
  score_date: string | null
  region_type: string
  regions_considered: number
  regions_processed: number
  regions_skipped: number
  skipped_reasons: Record<string, number>
  severity_counts: Record<string, number>
  calculation_version: string
  note?: string | null
}

export const droughtApi = {
  list: async (province?: string | null) => {
    const { data } = await apiClient.get<DroughtScoreList>('/features/drought/', {
      params: clean({ province }),
    })
    return data
  },

  /** 404 means "no score yet" or "unknown region"; the caller decides. */
  detail: async (regionId: string) => {
    const { data } = await apiClient.get<DroughtScoreDetail>(
      `/features/drought/${encodeURIComponent(regionId)}`
    )
    return data
  },

  history: async (regionId: string, start?: string, end?: string) => {
    const { data } = await apiClient.get<DroughtHistory>(
      `/features/drought/${encodeURIComponent(regionId)}/history`,
      { params: clean({ start, end }) }
    )
    return data
  },

  compute: async (scoreDate?: string) => {
    const { data } = await apiClient.post<DroughtComputationSummary>(
      '/features/drought/compute',
      null,
      { params: clean({ score_date: scoreDate }) }
    )
    return data
  },
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

/** The list endpoint returns these on top of the shared AlertItem. */
export interface AlertRecord extends AlertItem {
  created_at: string | null
  updated_at: string | null
  expires_at: string | null
  classification: string
}

export interface AlertListResponse {
  status: string
  count: number
  active_by_severity: Record<string, number>
  alerts: AlertRecord[]
  severities: string[]
  disclaimer: string
}

/** Lifecycle states the backend's state machine knows (events.ALERT_TRANSITIONS). */
export const ALERT_STATUSES = [
  'active',
  'OPEN',
  'ACKNOWLEDGED',
  'INVESTIGATING',
  'CONFIRMED',
  'RESOLVED',
  'DISMISSED',
] as const

/** Legal next states, mirrored from events.ALERT_TRANSITIONS for button display.
 *  The server re-validates every move and answers 409 if this ever drifts. */
export const ALERT_TRANSITIONS: Record<string, string[]> = {
  OPEN: ['ACKNOWLEDGED', 'INVESTIGATING', 'DISMISSED'],
  active: ['ACKNOWLEDGED', 'INVESTIGATING', 'DISMISSED'],
  ACKNOWLEDGED: ['INVESTIGATING', 'CONFIRMED', 'RESOLVED', 'DISMISSED'],
  INVESTIGATING: ['CONFIRMED', 'RESOLVED', 'DISMISSED'],
  CONFIRMED: ['RESOLVED'],
  RESOLVED: [],
  DISMISSED: [],
}

export interface AlertHistoryResponse {
  status: string
  alert_id: string
  count: number
  history: Array<{
    occurred_at: string
    from_status: string | null
    to_status: string | null
    actor: string | null
    note: string | null
    detail: Record<string, unknown> | null
  }>
  lifecycle: string[]
}

export interface AlertQuery {
  status?: string
  hazard?: HazardKey | string | null
  severity?: string | null
  /** Backend max is 500. */
  limit?: number
}

export const alertOpsApi = {
  list: async ({ status = 'active', hazard, severity, limit = 50 }: AlertQuery = {}) => {
    const { data } = await apiClient.get<AlertListResponse>('/intelligence/alerts', {
      params: clean({ status, hazard, severity, limit }),
    })
    return data
  },

  acknowledge: async (alertId: string, note?: string) => {
    const { data } = await apiClient.post<{ status: string; alert: AlertRecord }>(
      `/intelligence/alerts/${encodeURIComponent(alertId)}/acknowledge`,
      { note: note || null }
    )
    return data
  },

  transition: async (alertId: string, toStatus: string, note?: string) => {
    const { data } = await apiClient.post<{
      status: string
      alert_id: string
      from_status: string
      to_status: string
      legal_next: string[]
    }>(`/field/alerts/${encodeURIComponent(alertId)}/transition`, {
      to_status: toStatus,
      note: note || null,
    })
    return data
  },

  history: async (alertId: string) => {
    const { data } = await apiClient.get<AlertHistoryResponse>(
      `/field/alerts/${encodeURIComponent(alertId)}/history`
    )
    return data
  },
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AdminUser {
  id: string
  username: string
  email: string
  full_name: string | null
  role: string
  team: string | null
  is_active: boolean
  created_at: string | null
}

export interface IngestionStatus {
  status: string
  datasets: Array<{
    dataset: string
    state: string
    detail: string
    latest_observation: string | null
    earliest_observation: string | null
    last_ingested_at: string | null
    observations: number
    regions: number
    last_run_at: string | null
    last_status: string | null
    last_error: string | null
    backfill_complete: boolean
    backfill_cursor: string | null
  }>
  in_flight: Array<{
    dataset: string
    run_id: string
    mode: string | null
    acquired_at: string
    lease_expires_at: string
  }>
  recent_runs: Array<Record<string, unknown>>
  configuration: {
    historical_start: string
    requested_end: string
    lookback_days: number
    cloud_threshold_pct: number
    daily_enabled: boolean
    max_retries: number
    remote_dispatch_configured: boolean
  }
}

export interface DispatchResult {
  status: 'accepted' | 'not_configured' | string
  accepted: boolean
  mode: string
  detail: string
  workflow: string | null
  repository: string | null
  cli_command: string
}

/** /ml/retrain: RetrainResult.to_json(). No status/mode fields. */
export interface RetrainResult {
  accepted: boolean
  detail: string
  workflow: string | null
  repository: string | null
  cli_command: string
}

/** /intelligence/run-cycle. `status` is the cycle's own outcome. */
export interface CycleResult {
  run_id: string
  reference_date: string
  started_at: string
  finished_at: string | null
  status: string
  stages: Array<Record<string, unknown>>
}

export interface ModelInfo {
  status: 'ok' | 'not_implemented'
  detail?: string
  model: null | {
    version: string | null
    trained_at: string | null
    f1_score: number | null
    r2_score: number | null
    rmse: number | null
    meets_target: boolean | null
    lead_time_weeks: number | null
    features: string[]
    classes: string[]
    registered_in_db: boolean
  }
}

export const adminApi = {
  users: async () => {
    const { data } = await apiClient.get<{ count: number; roles: string[]; users: AdminUser[] }>(
      '/auth/users'
    )
    return data
  },

  setRole: async (userId: string, role: string, team: string | null) => {
    const { data } = await apiClient.put<Omit<AdminUser, 'is_active' | 'created_at'>>(
      `/auth/users/${encodeURIComponent(userId)}/role`,
      { role, team }
    )
    return data
  },

  ingestionStatus: async () => {
    const { data } = await apiClient.get<IngestionStatus>('/ingestion/status')
    return data
  },

  runIngestion: async (datasets?: string[], dryRun = false) => {
    const { data } = await apiClient.post<DispatchResult>('/ingestion/run', {
      datasets: datasets?.length ? datasets : null,
      dry_run: dryRun,
    })
    return data
  },

  runAnalyticsCycle: async () => {
    const { data } = await apiClient.post<CycleResult>('/intelligence/run-cycle', {})
    return data
  },

  modelInfo: async () => {
    const { data } = await apiClient.get<ModelInfo>('/ml/model/info')
    return data
  },

  retrain: async () => {
    const { data } = await apiClient.post<RetrainResult>('/ml/retrain')
    return data
  },
}
