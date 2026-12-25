// packages/dashboard/src/services/api/operationsApi.ts
//
// Typed clients for the endpoints the operational modules (F2–F7) use beyond
// the existing geovisionApi/intelligenceApi. Every type mirrors a backend
// response read from source:
//
//   droughtApi   app/api/v1/endpoints/drought.py          (Module 9.2)
//   alertOpsApi  app/api/v1/endpoints/intelligence.py     (list, acknowledge)
//                app/api/v1/endpoints/field_reports.py    (lifecycle, history)
//   notificationsApi
//                app/api/v1/endpoints/notifications.py   (§9.7 delivery)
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
// Alert notifications (§9.7)  —  /notifications
// ---------------------------------------------------------------------------

/** One delivery channel's real state on the server. */
export interface ChannelStatus {
  provider: string
  configured: boolean
  /** Env var names the server is missing. Empty when configured. */
  missing_configuration: string[]
  from_email?: string | null
  project_id?: string | null
}

export interface NotificationSubscription {
  email_enabled: boolean
  push_enabled: boolean
  /** Alert-engine severity: WATCH | ADVISORY | WARNING | CRITICAL. */
  min_severity: string
  /** null means every hazard. [] means none — the two are different. */
  hazards: string[] | null
  /** null means every province. [] means none. */
  provinces: string[] | null
  /** false when the user has never saved preferences. */
  exists: boolean
  updated_at: string | null
}

export interface SubscriptionResponse {
  status: string
  subscription: NotificationSubscription
  email: string
  severities: string[]
  hazards: string[]
  channels: { email: ChannelStatus; push: ChannelStatus }
}

export interface SaveSubscriptionResponse {
  status: string
  subscription: NotificationSubscription
  /** Saved, but these say what saving will NOT achieve — e.g. no channel configured. */
  warnings: string[]
}

export interface NotificationStatusResponse {
  status: string
  channels: { email: ChannelStatus; push: ChannelStatus }
  web: { configured: boolean; detail: string }
  subscription: NotificationSubscription
  active_devices: number
}

export interface SubscriptionInput {
  email_enabled: boolean
  push_enabled: boolean
  min_severity: string
  hazards: string[] | null
  provinces: string[] | null
}

export const notificationsApi = {
  status: async () => {
    const { data } = await apiClient.get<NotificationStatusResponse>(
      '/notifications/status'
    )
    return data
  },

  getSubscription: async () => {
    const { data } = await apiClient.get<SubscriptionResponse>('/notifications/subscription')
    return data
  },

  saveSubscription: async (input: SubscriptionInput) => {
    const { data } = await apiClient.put<SaveSubscriptionResponse>(
      '/notifications/subscription',
      input
    )
    return data
  },
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AssignedDistrict {
  region_id: string
  district: string | null
  province: string | null
}

export interface AdminUser {
  id: string
  username: string
  email: string
  full_name: string | null
  role: string
  team: string | null
  is_active: boolean
  created_at: string | null
  /** Last successful sign-in; null if the account has never signed in. */
  last_login_at: string | null
  /** Which flow the account signs in through. Never a credential. */
  auth_method: 'password' | 'google'
  /**
   * Soft delete. Null for a live account; a timestamp means it was deleted
   * and is hidden from the normal list. Distinct from `is_active`, which is
   * the reversible "disabled" state — a deleted account needs an explicit
   * Restore, and deleting also clears is_active.
   */
  deleted_at: string | null
  /** True while the account holds an administrator-issued temporary password. */
  must_change_password: boolean
  /** Assigned districts; empty for roles that cover the whole country. */
  districts?: AssignedDistrict[]
}

/** Fields an administrator may edit. Omitted keys are left unchanged. */
export interface UserEdit {
  username?: string
  email?: string
  full_name?: string | null
  role?: string
  team?: string | null
}

export interface PasswordReset {
  username: string
  /** Returned once by the server and never recoverable afterwards. */
  temporary_password: string
  must_change_password: boolean
  message: string
}

/** What remains of a permanently deleted account: its audit snapshot. */
export interface DeletedUserRecord {
  status: 'deleted'
  event: 'USER DELETED'
  username: string
  previous_user_id: string
  role: string
  districts: string[]
  reason: string | null
  was_soft_deleted: boolean
  permanent: true
}

export interface NewAdminUser {
  username: string
  email: string
  /**
   * `null` provisions a password-less account, which is how an administrator
   * authorizes an email address for Google sign-in: POST /auth/token refuses an
   * account with no hash, and the Google callback links the subject id on first
   * sign-in. A string sets a password and leaves the account unclaimable by
   * Google.
   */
  password: string | null
  full_name: string | null
  role: string
  team: string | null
  /** Required for role field_officer, refused for every other role. */
  region_id?: string | null
}

/** One live check from GET /ingestion/health (administrators only). */
export interface DatasetCheck {
  dataset: string
  state: string
  detail: string
  /** Why a stale dataset is stale: not_ingested, source_lag or ingestion_gap. */
  cause: string | null
  age_days: number | null
  staleness_threshold_days: number
  latest_observation: string | null
  latest_available_at_source: string | null
  last_run_at: string | null
  last_status: string | null
}

export interface SystemHealth {
  status: string
  checked_at: string
  database: {
    status: 'HEALTHY' | 'FAILED'
    detail: string
    latency_ms: number | null
    missing_tables: string[] | null
  }
  datasets: {
    total: number | null
    healthy: number | null
    checks: DatasetCheck[] | null
    error: string | null
  }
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
    /** Rows = actual class, columns = predicted. Null until a model is trained. */
    confusion_matrix: number[][] | null
    /** Size of the held-out test set the scores above were measured on. */
    n_test: number | null
    /** Metric names the training script does not compute at all. */
    metrics_not_computed: string[]
    /** Only non-null once a training run registers itself in gv_model_versions. */
    registered: null | {
      model_type: string
      target: string
      precision_score: number | null
      recall_score: number | null
      f1_score: number | null
      r2_score: number | null
      validation_metrics: Record<string, unknown> | null
      status: string
      training_start: string | null
      training_end: string | null
    }
  }
}

// --- audit log (F7) ----------------------------------------------------------

export interface AuditLogEntry {
  id: number
  occurred_at: string | null
  actor: string | null
  actor_role: string | null
  /** Namespaced, e.g. "alert.acknowledge", "user.role_change". */
  action: string
  entity_type: string | null
  entity_id: string | null
  outcome: string
  detail: Record<string, unknown> | null
}

export interface AuditLogResponse {
  status: string
  count: number
  /** Matching rows in total, not just this page — the UI pages on this. */
  total: number
  limit: number
  offset: number
  /** Distinct values present in the data, for the filter dropdowns. */
  actions: string[]
  actors: string[]
  entries: AuditLogEntry[]
}

export interface AuditLogQuery {
  actor?: string | null
  /** Prefix match, e.g. "alert." for the whole family. */
  action?: string | null
  entity_type?: string | null
  outcome?: string | null
  since?: string | null
  until?: string | null
  limit?: number
  offset?: number
}

export const adminApi = {
  users: async (includeDeleted = false) => {
    const { data } = await apiClient.get<{
      count: number
      roles: string[]
      /** Roles the caller may give a NEW account, in dropdown order. */
      create_roles?: string[]
      /** The caller's own role, so the UI can mirror the server's hierarchy. */
      actor_role: string
      users: AdminUser[]
    }>('/auth/users', { params: includeDeleted ? { include_deleted: true } : undefined })
    return data
  },

  createUser: async (input: NewAdminUser) => {
    const { data } = await apiClient.post<AdminUser>('/auth/users', input)
    return data
  },

  setStatus: async (userId: string, isActive: boolean) => {
    const { data } = await apiClient.put<AdminUser>(
      `/auth/users/${encodeURIComponent(userId)}/status`,
      { is_active: isActive }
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

  updateUser: async (userId: string, edit: UserEdit) => {
    const { data } = await apiClient.put<AdminUser>(
      `/auth/users/${encodeURIComponent(userId)}`,
      edit
    )
    return data
  },

  /**
   * Soft delete. The row survives so the audit log's references stay
   * meaningful; the account is hidden from the list and disabled at once.
   */
  /**
   * Delete an account permanently. The row, its sessions and assignments are
   * removed, its username can be used again, and a USER DELETED entry stays
   * in the audit log. Also purges an account soft-deleted earlier.
   */
  deleteUser: async (userId: string, reason?: string) => {
    const { data } = await apiClient.delete<DeletedUserRecord>(
      `/auth/users/${encodeURIComponent(userId)}`,
      { params: reason ? { reason } : undefined }
    )
    return data
  },

  /** Undo a soft delete. The account comes back disabled, not active. */
  restoreUser: async (userId: string) => {
    const { data } = await apiClient.post<AdminUser>(
      `/auth/users/${encodeURIComponent(userId)}/restore`
    )
    return data
  },

  /**
   * Issue a one-time password. The value is in this response and nowhere
   * else — not emailed, not logged, not recoverable — so the caller must
   * show it to the administrator before discarding it.
   */
  resetPassword: async (userId: string) => {
    const { data } = await apiClient.post<PasswordReset>(
      `/auth/users/${encodeURIComponent(userId)}/reset-password`
    )
    return data
  },

  changeOwnPassword: async (currentPassword: string, newPassword: string) => {
    const { data } = await apiClient.post<{ message: string }>('/auth/change-password', {
      current_password: currentPassword,
      new_password: newPassword,
    })
    return data
  },

  systemHealth: async () => {
    const { data } = await apiClient.get<SystemHealth>('/ingestion/health')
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

  /** Audit trail. Admin only on the server (require_admin). */
  auditLogs: async (query: AuditLogQuery = {}) => {
    const { data } = await apiClient.get<AuditLogResponse>('/intelligence/audit-logs', {
      params: clean({ limit: 100, offset: 0, ...query }),
    })
    return data
  },
}
