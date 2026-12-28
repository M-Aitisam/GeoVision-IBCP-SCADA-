'use client'

// The dated rows behind the dashboards' charts and trends. The overview
// endpoint returns totals only, so what happened when is counted from the same
// lists the Field Reports and Alerts pages show; the query keys are theirs, so
// opening one of those pages costs no second request.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { completeFrom } from '@/lib/chartRange'
import { fieldApi } from '@/services/api/geovisionApi'
import type { AlertRecord } from '@/services/api/operationsApi'
import type { OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import { ALERT_FEED, useAlertList } from './useOperations'

/** The server returns at most this many reports, newest first. */
export const REPORT_LIMIT = 500

export interface DatedList<T> {
  rows: T[]
  loading: boolean
  error: string | null
  retry: () => void
  /** Days before this are not covered, because the list stopped at its limit. */
  knownFrom: string | null
}

export function useFieldReportList() {
  return useQuery({
    queryKey: ['admin', 'field-reports', 'all'],
    queryFn: () => fieldApi.list({ limit: REPORT_LIMIT }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
}

export function useReportHistory(): DatedList<OfficerReport> {
  const q = useFieldReportList()
  return useMemo(() => {
    const rows = (q.data?.reports ?? []) as OfficerReport[]
    return {
      rows,
      loading: q.isLoading,
      error: q.isError ? apiErrorMessage(q.error) : null,
      retry: () => void q.refetch(),
      knownFrom: completeFrom(rows.map((r) => r.reported_at), REPORT_LIMIT),
    }
  }, [q])
}

export function useAlertHistoryList(): DatedList<AlertRecord> {
  const q = useAlertList(ALERT_FEED)
  return useMemo(() => {
    const rows = q.data?.alerts ?? []
    return {
      rows,
      loading: q.isLoading,
      error: q.isError ? apiErrorMessage(q.error) : null,
      retry: () => void q.refetch(),
      knownFrom: completeFrom(rows.map((a) => a.first_detected), ALERT_FEED.limit ?? 500),
    }
  }, [q])
}
