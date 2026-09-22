// packages/dashboard/src/hooks/useOperations.ts
'use client'

// Data hooks for the operational modules (F2–F7).
//
// Keys live under the same 'geovision' root as useGeovision, so the existing
// refresh-all invalidates these too. Hazard lists reuse useHazards from
// useGeovision rather than a second cache entry for the same request.
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'

import geovisionApi, { type MetricKey, type RangeKey } from '@/services/api/geovisionApi'
import {
  adminApi,
  alertOpsApi,
  droughtApi,
  type AlertQuery,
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
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'alerts'] }),
  })
}

// --- admin --------------------------------------------------------------------

export function useAdminUsers(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'users'],
    queryFn: () => adminApi.users(),
    enabled,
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

export function useAdminIngestion(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'ingestion'],
    queryFn: () => adminApi.ingestionStatus(),
    enabled,
  })
}

export function useModelInfo(enabled: boolean) {
  return useQuery({
    queryKey: [ROOT, 'admin', 'model'],
    queryFn: () => adminApi.modelInfo(),
    enabled,
  })
}

/** After any admin job, refetch everything operational it could have changed. */
export function useInvalidateOperational() {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: [ROOT] })
}
