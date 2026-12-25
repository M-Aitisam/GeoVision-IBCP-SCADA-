// packages/dashboard/src/hooks/useOfficer.ts
'use client'

// Data hooks for the field officer dashboard. One query key root ('officer'),
// so a submitted report or a read alert invalidates exactly the officer views.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import officerApi, { type NewOfficerReport, type OfficerReport, type PhotoAnalysis } from '@/services/api/officerApi'

const ROOT = 'officer'
const MINUTE = 60_000

export function useOfficerProfile() {
  return useQuery({ queryKey: [ROOT, 'me'], queryFn: officerApi.me, staleTime: 5 * MINUTE })
}

export function useReportOptions() {
  return useQuery({ queryKey: [ROOT, 'options'], queryFn: officerApi.options, staleTime: 30 * MINUTE })
}

export function useOfficerOverview() {
  return useQuery({ queryKey: [ROOT, 'overview'], queryFn: officerApi.overview, staleTime: 5 * MINUTE })
}

export function useDistrictDetail(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'district', regionId],
    queryFn: () => officerApi.district(regionId as string),
    enabled: !!regionId,
    staleTime: 10 * MINUTE,
  })
}

export function useDistrictTimeseries(regionId: string | null, metric: string, days = 365) {
  return useQuery({
    queryKey: [ROOT, 'timeseries', regionId, metric, days],
    queryFn: () => officerApi.timeseries(regionId as string, metric, days),
    enabled: !!regionId,
    staleTime: 10 * MINUTE,
  })
}

export function useHazardHistory(regionId: string | null, hazard: string, limit = 24) {
  return useQuery({
    queryKey: [ROOT, 'hazard-history', regionId, hazard, limit],
    queryFn: () => officerApi.hazardHistory(regionId as string, hazard, limit),
    enabled: !!regionId,
    staleTime: 10 * MINUTE,
  })
}

export function useOfficerMap() {
  return useQuery({ queryKey: [ROOT, 'map'], queryFn: officerApi.map, staleTime: 10 * MINUTE })
}

export function useOfficerAlerts(state: 'open' | 'all' = 'open') {
  return useQuery({
    queryKey: [ROOT, 'alerts', state],
    queryFn: () => officerApi.alerts(state),
    staleTime: MINUTE,
    refetchInterval: 5 * MINUTE,
  })
}

export function useMarkAlertRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (alertId: string): Promise<void> => {
      if (alertId === 'all') await officerApi.markAllRead()
      else await officerApi.markRead(alertId)
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [ROOT, 'alerts'] })
      void client.invalidateQueries({ queryKey: [ROOT, 'overview'] })
    },
  })
}

export function useMyReports(kind?: 'field_report' | 'incident') {
  return useQuery({
    queryKey: [ROOT, 'reports', kind ?? 'all'],
    queryFn: () => officerApi.reports(kind),
    staleTime: MINUTE,
  })
}

export function useReport(reportId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'report', reportId],
    queryFn: () => officerApi.report(reportId as string),
    enabled: !!reportId,
  })
}

export interface PhotoResult {
  name: string
  analysis: PhotoAnalysis | null
}

const errorDetail = (err: unknown): string =>
  (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? (err as Error).message

function useRefreshReports(keys = ['reports', 'report', 'overview', 'documents']) {
  const client = useQueryClient()
  return () => {
    for (const key of keys) void client.invalidateQueries({ queryKey: [ROOT, key] })
  }
}

/**
 * Save a report (new, or a correction of `reportId`), then upload its photos and
 * documents one by one. A file that fails never loses the report.
 */
export function useSubmitReport() {
  const refresh = useRefreshReports()
  return useMutation({
    mutationFn: async ({ report, photos, documents = [], reportId }: {
      report: NewOfficerReport
      photos: File[]
      documents?: File[]
      reportId?: string
    }) => {
      const { report: saved } = await (reportId ? officerApi.update(reportId, report) : officerApi.submit(report))
      const photoErrors: string[] = []
      const photoResults: PhotoResult[] = []
      for (const file of photos) {
        try {
          const { photo } = await officerApi.analyzePhoto(saved.report_id, file)
          photoResults.push({ name: file.name, analysis: photo.analysis ?? null })
        } catch (err) {
          photoErrors.push(`${file.name}: ${errorDetail(err)}`)
        }
      }
      const documentErrors: string[] = []
      for (const file of documents) {
        try {
          await officerApi.uploadDocument(saved.report_id, file)
        } catch (err) {
          documentErrors.push(`${file.name}: ${errorDetail(err)}`)
        }
      }
      return { report: saved, photoErrors, documentErrors, photoResults }
    },
    onSuccess: refresh,
  })
}

/** Withdraw a report nobody has reviewed. */
export function useDeleteReport() {
  // Not 'report': the deleted one is still open and would be asked for again.
  const refresh = useRefreshReports(['reports', 'overview', 'documents'])
  return useMutation({ mutationFn: (reportId: string) => officerApi.remove(reportId), onSuccess: refresh })
}

export function useMyDocuments() {
  return useQuery({ queryKey: [ROOT, 'documents'], queryFn: officerApi.documents, staleTime: MINUTE })
}

/** Reviewers' decisions on this officer's reports, polled for the bell. */
export function useOfficerReportNews() {
  return useQuery({ queryKey: [ROOT, 'notifications'], queryFn: officerApi.notifications, refetchInterval: MINUTE / 2, staleTime: 10_000 })
}

export function useMarkReportNewsRead() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (reportId: string): Promise<void> => {
      if (reportId === 'all') await officerApi.markAllReportsRead()
      else await officerApi.markReportRead(reportId)
    },
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'notifications'] }),
  })
}

/** While this is true the officer may still correct or withdraw the report. */
export const isEditable = (r: OfficerReport) => r.verification_status === 'pending_operator'
