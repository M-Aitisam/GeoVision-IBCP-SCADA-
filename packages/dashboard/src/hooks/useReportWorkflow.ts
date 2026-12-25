// packages/dashboard/src/hooks/useReportWorkflow.ts
//
// React Query hooks for the field report chain of command: the bell's
// notifications, one incident, and the moves made on it.
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'

import { fieldApi, type ReportAction } from '@/services/api/geovisionApi'

/** How often the bell asks for news. Polling: the API has no push channel. */
export const NOTIFICATION_POLL_MS = 30_000

const NOTIFICATIONS = ['field', 'notifications'] as const

export function useReportNotifications(enabled: boolean) {
  return useQuery({
    queryKey: NOTIFICATIONS,
    queryFn: fieldApi.notifications,
    enabled,
    refetchInterval: enabled ? NOTIFICATION_POLL_MS : false,
    // Keep counting while the tab is in the background: the blinking dot is
    // what an operator sees on returning to it.
    refetchIntervalInBackground: true,
    staleTime: 10_000,
  })
}

export function useMarkReportRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (reportId: string) => fieldApi.markNotificationRead(reportId),
    onSuccess: () => client.invalidateQueries({ queryKey: NOTIFICATIONS }),
  })
}

export function useMarkAllReportsRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => fieldApi.markAllNotificationsRead(),
    onSuccess: () => client.invalidateQueries({ queryKey: NOTIFICATIONS }),
  })
}

export function useMarkAlertNotificationRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (alertId: string) => fieldApi.markAlertRead(alertId),
    onSuccess: () => client.invalidateQueries({ queryKey: NOTIFICATIONS }),
  })
}

/** Everything a decision on a report can change on screen. */
function refreshReports(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ['field'] })
  void client.invalidateQueries({ queryKey: ['admin', 'field-reports'] })
  void client.invalidateQueries({ queryKey: ['admin', 'overview'] })
  void client.invalidateQueries({ queryKey: ['geovision', 'field-reports'] })
  void client.invalidateQueries({ queryKey: ['officer'] })
  // A confirmation can raise an alert.
  void client.invalidateQueries({ queryKey: ['geovision', 'intel', 'alerts'] })
  void client.invalidateQueries({ queryKey: ['geovision', 'alerts'] })
}

export function useBulkDecision() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { reportIds: string[]; decision: 'approve' | 'reject'; note?: string }) =>
      fieldApi.bulkDecision(v.reportIds, v.decision, v.note),
    onSuccess: () => refreshReports(client),
  })
}

export function useAssignableOperators(reportId: string, enabled: boolean) {
  return useQuery({ queryKey: ['field', 'operators', reportId], queryFn: () => fieldApi.operators(reportId), enabled, staleTime: 60_000 })
}

export function useAssignReport() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { reportId: string; username: string | null }) => fieldApi.assign(v.reportId, v.username),
    onSuccess: () => refreshReports(client),
  })
}

export function useOperatorPerformance() {
  return useQuery({ queryKey: ['field', 'performance'], queryFn: fieldApi.performance, staleTime: 30_000 })
}

export function useIncident(reportId: string | null) {
  return useQuery({
    queryKey: ['field', 'incident', reportId],
    queryFn: () => fieldApi.detail(reportId as string),
    enabled: Boolean(reportId),
  })
}

export function useTransitionReport() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { reportId: string; action: ReportAction; note?: string }) =>
      fieldApi.transition(v.reportId, v.action, v.note),
    onSuccess: () => refreshReports(client),
  })
}
