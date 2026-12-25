// packages/dashboard/src/services/api/adminOverviewApi.ts
//
// Typed client for /admin/overview and /admin/users/{id}
// (backend endpoints/admin_overview.py).
import apiClient from '@/utils/axios'

import type { OfficerReport } from './officerApi'
import type { AdminUser, AssignedDistrict, AuditLogEntry } from './operationsApi'

export type ActivityEntry = Omit<AuditLogEntry, 'detail'>

export interface AdminOverview {
  checked_at: string
  districts: number
  /** Null for an operator, who may not read accounts. */
  users: { total: number; active: number; by_role: Record<string, number> } | null
  reports: {
    total: number
    by_status: Record<string, number>
    /** Reports without a category are under "other_environmental". */
    by_category: Record<string, number>
    /** Since midnight in Pakistan. */
    confirmed_today: number
  }
  /** `past`: stored alerts that are expired or closed. */
  alerts: {
    active: number
    by_severity: Record<string, number>
    past: number
    /** Alerts first detected on each of the last 7 days, oldest first. */
    raised_by_day: { date: string; count: number }[]
    /** The most severe active alerts, at most 5. */
    top: { alert_id: string; hazard: string; severity: string; district: string; first_detected: string | null }[]
  }
  freshness: {
    latest_observation: string | null
    last_ingestion: string | null
    latest_forecast_for: string | null
  }
  /** The last 10 actions; an operator gets those on their district's reports and alerts. */
  activity: ActivityEntry[]
}

export interface UserDetail {
  user: Omit<AdminUser, 'districts'>
  districts: AssignedDistrict[]
  reports: OfficerReport[]
  activity: ActivityEntry[]
}

export const adminOverviewApi = {
  overview: async (): Promise<AdminOverview> => (await apiClient.get<AdminOverview>('/admin/overview')).data,
  user: async (id: string): Promise<UserDetail> =>
    (await apiClient.get<UserDetail>(`/admin/users/${encodeURIComponent(id)}`)).data,
}
