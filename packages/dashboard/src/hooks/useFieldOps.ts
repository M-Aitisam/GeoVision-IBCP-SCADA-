'use client'

// Data hooks for Field Operations. Two roots — 'fieldops-admin' and
// 'fieldops-officer' — so an action invalidates exactly the views of the role
// that took it; the officer's root is also refreshed when the existing
// 'officer' root is (a new assignment shows up without a reload).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { adminOpsApi, officerOpsApi } from '@/services/api/fieldOpsApi'

export const ADMIN_ROOT = 'fieldops-admin'
export const OFFICER_ROOT = 'fieldops-officer'
const MINUTE = 60_000

// ------------------------------------------------------------ admin
export function useOpsSummary() {
  return useQuery({ queryKey: [ADMIN_ROOT, 'summary'], queryFn: adminOpsApi.summary, staleTime: MINUTE, refetchInterval: 5 * MINUTE })
}

export function useOpsList(params: { status?: string; source?: string; region_id?: string; officer_id?: string }) {
  return useQuery({ queryKey: [ADMIN_ROOT, 'list', params], queryFn: () => adminOpsApi.list(params), staleTime: 30_000 })
}

export function useOpsDetail(id: string | null) {
  return useQuery({ queryKey: [ADMIN_ROOT, 'detail', id], queryFn: () => adminOpsApi.detail(id as string), enabled: !!id })
}

export function useDetections(status?: string) {
  return useQuery({ queryKey: [ADMIN_ROOT, 'detections', status ?? 'all'], queryFn: () => adminOpsApi.detections(status), staleTime: MINUTE })
}

export function useDetection(id: string | null) {
  return useQuery({ queryKey: [ADMIN_ROOT, 'detection', id], queryFn: () => adminOpsApi.detection(id as string), enabled: !!id })
}

export function useOfficerOptions(regionId?: string | null) {
  return useQuery({ queryKey: [ADMIN_ROOT, 'officers', regionId ?? 'all'], queryFn: () => adminOpsApi.officers(regionId), staleTime: MINUTE })
}

export function useOpsSettings() {
  return useQuery({ queryKey: [ADMIN_ROOT, 'settings'], queryFn: adminOpsApi.settings, staleTime: 5 * MINUTE })
}

export function useAdminReference() {
  return useQuery({ queryKey: [ADMIN_ROOT, 'reference'], queryFn: adminOpsApi.reference, staleTime: 30 * MINUTE })
}

export function useAdminBoundary(regionId: string | null) {
  return useQuery({
    queryKey: [ADMIN_ROOT, 'boundary', regionId],
    queryFn: () => adminOpsApi.boundary(regionId as string),
    enabled: !!regionId,
    staleTime: 60 * MINUTE,
  })
}

export function useAdminEnvironment(regionId: string | null, lat?: number | null, lon?: number | null) {
  return useQuery({
    queryKey: [ADMIN_ROOT, 'env', regionId, lat?.toFixed(4), lon?.toFixed(4)],
    queryFn: () => adminOpsApi.environment(regionId as string, lat, lon),
    enabled: !!regionId,
    staleTime: 10 * MINUTE,
  })
}

/** Run an admin mutation and refresh every admin field-ops view. */
export function useAdminAction<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [ADMIN_ROOT] })
    },
  })
}

// ------------------------------------------------------------ officer
export function useOfficerOpsSummary() {
  return useQuery({ queryKey: [OFFICER_ROOT, 'summary'], queryFn: officerOpsApi.summary, staleTime: MINUTE, refetchInterval: 5 * MINUTE })
}

export function useMyInspections(scope: 'all' | 'active' | 'proposals' | 'closed' = 'all') {
  return useQuery({ queryKey: [OFFICER_ROOT, 'list', scope], queryFn: () => officerOpsApi.list(scope), staleTime: 30_000 })
}

export function useMyInspection(id: string | null) {
  return useQuery({ queryKey: [OFFICER_ROOT, 'detail', id], queryFn: () => officerOpsApi.detail(id as string), enabled: !!id })
}

export function useOfficerBoundary(regionId: string | null) {
  return useQuery({
    queryKey: [OFFICER_ROOT, 'boundary', regionId],
    queryFn: () => officerOpsApi.boundary(regionId as string),
    enabled: !!regionId,
    staleTime: 60 * MINUTE,
  })
}

export function useOfficerEnvironment(regionId: string | null, lat?: number | null, lon?: number | null) {
  return useQuery({
    queryKey: [OFFICER_ROOT, 'env', regionId, lat?.toFixed(4), lon?.toFixed(4)],
    queryFn: () => officerOpsApi.environment(regionId as string, lat, lon),
    enabled: !!regionId,
    staleTime: 10 * MINUTE,
  })
}

export function useOfficerReference() {
  return useQuery({ queryKey: [OFFICER_ROOT, 'reference'], queryFn: officerOpsApi.reference, staleTime: 30 * MINUTE })
}

export function useOfficerNotifications() {
  return useQuery({ queryKey: [OFFICER_ROOT, 'notifications'], queryFn: officerOpsApi.notifications, staleTime: MINUTE, refetchInterval: 2 * MINUTE })
}

export function useOfficerAction<TArgs, TResult>(fn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: [OFFICER_ROOT] })
    },
  })
}
