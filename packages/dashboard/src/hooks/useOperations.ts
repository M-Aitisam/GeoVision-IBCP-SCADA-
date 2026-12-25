// packages/dashboard/src/hooks/useOperations.ts
'use client'

// Data hooks for the operational modules (F2–F7).
//
// Keys live under the same 'geovision' root as useGeovision, so the existing
// refresh-all invalidates these too. Hazard lists reuse useHazards from
// useGeovision rather than a second cache entry for the same request.
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'

import geovisionApi, {
  intelligenceApi,
  type MetricKey,
  type RangeKey,
} from '@/services/api/geovisionApi'
import {
  adminApi,
  alertOpsApi,
  droughtApi,
  notificationsApi,
  type AlertQuery,
  type AuditLogQuery,
  type NewAdminUser,
  type SubscriptionInput,
  type UserEdit,
} from '@/services/api/operationsApi'

const ROOT = 'geovision'

/** 404 on the drought detail is an answer ("not computed yet"), not a failure. */
export function isNotFound(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404
}

// --- drought (Module 9.2) ---------------------------------------------------

export function useDroughtScores(province?: string | null) {
  return useQuery({
    queryKey: [ROOT, 'drought', 'list', province ?? 'all'],
    queryFn: () => droughtApi.list(province),
  })
}

export function useDroughtDetail(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'drought', 'detail', regionId],
    queryFn: async () => {
      try {
        return await droughtApi.detail(regionId!)
      } catch (error) {
        // "No score computed yet" resolves to null so the panel can say so,
        // instead of rendering the generic error state.
        if (isNotFound(error)) return null
        throw error
      }
    },
    enabled: Boolean(regionId),
  })
}

export function useDroughtHistory(regionId: string | null, start?: string, end?: string) {
  return useQuery({
    queryKey: [ROOT, 'drought', 'history', regionId, start, end],
    queryFn: () => droughtApi.history(regionId!, start, end),
    enabled: Boolean(regionId),
  })
}

/** One history request per region, for the comparison chart. */
export function useDroughtHistories(regionIds: string[], start?: string, end?: string) {
  return useQueries({
    queries: regionIds.map((id) => ({
      queryKey: [ROOT, 'drought', 'history', id, start, end],
      queryFn: () => droughtApi.history(id, start, end),
    })),
  })
}

// --- district observations ----------------------------------------------------

/** Window for "latest" district values: covers a 16-day composite plus lag. */
export const LATEST_WINDOW: RangeKey = '3m'

/** Latest observations for every district, independent of the command
 *  centre's global filters (the hazard map is always national). */
export function useLatestRegions() {
  return useQuery({
    queryKey: [ROOT, 'regions', 'latest', LATEST_WINDOW],
    queryFn: () => geovisionApi.regions({ range: LATEST_WINDOW }),
  })
}

export function useDistrictObservations(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'region', 'latest', regionId, LATEST_WINDOW],
    queryFn: () => geovisionApi.regionDetail(regionId!, { range: LATEST_WINDOW }),
    enabled: Boolean(regionId),
  })
}

// --- observation series (trends) ---------------------------------------------

export interface SeriesWindow {
  range?: RangeKey
  start?: string
  end?: string
}

/** A metric's bucketed series for one region, else a province, else national. */
export function useMetricSeries(
  metric: MetricKey,
  regionId: string | null,
  window: SeriesWindow,
  province: string | null = null,
  enabled = true
) {
  return useQuery({
    queryKey: [ROOT, 'series', metric, regionId ?? 'all', province ?? 'all', window.range, window.start, window.end],
    queryFn: () =>
      geovisionApi.trends(metric, { ...window, region_id: regionId, province: regionId ? null : province }),
    enabled,
  })
}

export function useMetricSeriesMany(metric: MetricKey, regionIds: string[], window: SeriesWindow) {
  return useQueries({
    queries: regionIds.map((id) => ({
      queryKey: [ROOT, 'series', metric, id, window.range, window.start, window.end],
      queryFn: () => geovisionApi.trends(metric, { ...window, region_id: id }),
    })),
  })
}

// --- alerts -------------------------------------------------------------------

/** Every alert, newest first, up to the API's limit. One key, so pages share the request. */
export const ALERT_FEED: AlertQuery = { status: 'all', limit: 500 }

export function useAlertList(query: AlertQuery) {
  return useQuery({
    queryKey: [ROOT, 'alerts', query.status, query.hazard, query.severity, query.limit],
    queryFn: () => alertOpsApi.list(query),
    // Keep the previous page on screen while "load more" fetches.
    placeholderData: (previous) => previous,
  })
}

export function useAlertHistory(alertId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'alerts', 'history', alertId],
    queryFn: () => alertOpsApi.history(alertId!),
    enabled: Boolean(alertId),
  })
}

/**
 * Acknowledge an alert. Deliberately NOT optimistic: the card shows
 * "Acknowledged" only after the server has recorded it, because an operator
 * who believes an alert was acknowledged when it was not is worse off than
 * one who waits a second.
 */
export function useAcknowledgeAlert() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ alertId, note }: { alertId: string; note?: string }) =>
      alertOpsApi.acknowledge(alertId, note),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'alerts'] }),
  })
}

export function useTransitionAlert() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ alertId, toStatus, note }: { alertId: string; toStatus: string; note?: string }) =>
      alertOpsApi.transition(alertId, toStatus, note),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [ROOT, 'alerts'] })
      void client.invalidateQueries({ queryKey: ['field', 'notifications'] })
      void client.invalidateQueries({ queryKey: ['admin', 'overview'] })
    },
  })
}

// --- alert notifications (§9.7) -----------------------------------------------

/**
 * The caller's own delivery preferences, plus what the server can actually
 * send. Both come from one request so the panel cannot render preferences
 * without the channel availability that qualifies them.
 */
export function useNotificationSubscription() {
  return useQuery({
    queryKey: [ROOT, 'notifications', 'subscription'],
    queryFn: () => notificationsApi.getSubscription(),
  })
}

/**
 * Server-side delivery capability: which channels have credentials at all.
 * Separate from the subscription so the admin alert-config page can report what
 * the server can do without loading anyone's preferences.
 */
export function useNotificationStatus() {
  return useQuery({
    queryKey: [ROOT, 'notifications', 'status'],
    queryFn: () => notificationsApi.status(),
  })
}

/**
 * Save preferences. Not optimistic, for the same reason acknowledgement is not:
 * a panel that shows "Saved" before the server agreed would let someone leave
 * believing they are subscribed when they are not.
 */
export function useSaveNotificationSubscription() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: SubscriptionInput) => notificationsApi.saveSubscription(input),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: [ROOT, 'notifications'] }),
  })
}

// --- admin --------------------------------------------------------------------

export function useAdminUsers(enabled: boolean, includeDeleted = false) {
  return useQuery({
    // includeDeleted is part of the key: the deleted view and the normal one
    // are different result sets, and sharing a cache entry would show one
    // where the other was asked for.
    queryKey: [ROOT, 'admin', 'users', { includeDeleted }],
    queryFn: () => adminApi.users(includeDeleted),
    enabled,
  })
}

/**
 * Create an account as an administrator (POST /auth/users).
 *
 * Invalidates the account list rather than pushing the new row in by hand, so
 * what the table shows is what the server stored.
 */
export function useCreateUser() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: NewAdminUser) => adminApi.createUser(input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] })
      // A new field officer arrives with its district: refresh the officer
      // assignments panel too.
      void client.invalidateQueries({ queryKey: ['admin', 'officers'] })
    },
  })
}

/** Enable or disable an account (PUT /auth/users/{id}/status). */
export function useSetUserStatus() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, isActive }: { userId: string; isActive: boolean }) =>
      adminApi.setStatus(userId, isActive),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

export function useSetRole() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, role, team }: { userId: string; role: string; team: string | null }) =>
      adminApi.setRole(userId, role, team),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

/** Edit an account's details (PUT /auth/users/{id}). */
export function useUpdateUser() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, edit }: { userId: string; edit: UserEdit }) =>
      adminApi.updateUser(userId, edit),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

/**
 * Permanently delete an account (DELETE /auth/users/{id}).
 *
 * Invalidates the whole 'users' subtree, not one view: a delete moves a row
 * from the live list to the deleted one, so both are now stale.
 */
export function useDeleteUser() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, reason }: { userId: string; reason?: string }) =>
      adminApi.deleteUser(userId, reason),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

/** Undo a soft delete (POST /auth/users/{id}/restore). */
export function useRestoreUser() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => adminApi.restoreUser(userId),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

/**
 * Issue a one-time password (POST /auth/users/{id}/reset-password).
 *
 * The returned value exists only in this response, so the caller must render
 * it before it is discarded — there is no way to ask for it again.
 */
export function useResetPassword() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => adminApi.resetPassword(userId),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'admin', 'users'] }),
  })
}

export function useAdminIngestion(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'ingestion'],
    queryFn: () => adminApi.ingestionStatus(),
    enabled,
  })
}

/** Live database and dataset checks. Administrators only; never cached long. */
export function useSystemHealth(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'health'],
    queryFn: () => adminApi.systemHealth(),
    enabled,
    staleTime: 0,
  })
}

export function useModelInfo(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'model'],
    queryFn: () => adminApi.modelInfo(),
    enabled,
  })
}

/**
 * Audit trail. `keepPreviousData` so paging does not blank the table between
 * pages — an audit log you have to re-find your place in is hard to read.
 */
export function useAuditLogs(query: AuditLogQuery, enabled: boolean) {
  return useQuery({
    queryKey: [
      ROOT,
      'admin',
      'audit',
      query.actor ?? '',
      query.action ?? '',
      query.since ?? '',
      query.until ?? '',
      query.limit ?? 100,
      query.offset ?? 0,
    ],
    queryFn: () => adminApi.auditLogs(query),
    enabled,
    placeholderData: (previous) => previous,
  })
}

/**
 * Dataset registry: measured coverage, quality and failure counts per dataset.
 * The only source of quality_score and coverage_pct — /geovision/datasets
 * describes what a dataset is, this is how it is actually doing.
 */
export function useDatasetRegistry(enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'dataset-registry'],
    queryFn: () => intelligenceApi.registry(),
    enabled,
  })
}

/** Recent analytics cycles, stage by stage. */
export function usePipelineRuns(limit = 5, enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'pipeline', limit],
    queryFn: () => intelligenceApi.pipeline(limit),
    enabled,
  })
}

/** Per-dataset lag against what the source has actually published. */
export function useFreshness(enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'freshness'],
    queryFn: () => intelligenceApi.freshness(),
    enabled,
  })
}

/** After any admin job, refetch everything operational it could have changed. */
export function useInvalidateOperational() {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: [ROOT] })
}

/**
 * The newest audit entries for the dashboard's activity feed, polled every 30
 * seconds so new reports and reviews appear without a reload. Administrators
 * only: /intelligence/audit-logs is require_admin, so callers pass `enabled`.
 */
export function useActivityFeed(enabled: boolean, limit = 15) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'activity', limit],
    queryFn: () => adminApi.auditLogs({ limit, offset: 0 }),
    enabled,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  })
}
