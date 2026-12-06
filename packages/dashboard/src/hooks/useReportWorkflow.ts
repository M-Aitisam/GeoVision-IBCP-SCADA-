// packages/dashboard/src/hooks/useReportWorkflow.ts
//
// React Query hooks for the field report chain of command: the bell's
// notifications, one incident, and the moves made on it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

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
    onSuccess: (_data, v) => {
      void client.invalidateQueries({ queryKey: ['field', 'incident', v.reportId] })
      void client.invalidateQueries({ queryKey: NOTIFICATIONS })
      void client.invalidateQueries({ queryKey: ['admin', 'field-reports'] })
      void client.invalidateQueries({ queryKey: ['geovision', 'field-reports'] })
      void client.invalidateQueries({ queryKey: ['officer'] })
      // A confirmation can raise an alert.
      void client.invalidateQueries({ queryKey: ['geovision', 'intel', 'alerts'] })
    },
  })
}
