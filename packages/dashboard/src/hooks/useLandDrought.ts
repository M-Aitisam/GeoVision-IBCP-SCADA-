// packages/dashboard/src/hooks/useLandDrought.ts
import { useQuery } from '@tanstack/react-query'
import landDroughtApi, { type LandDroughtBase } from '@/services/api/landDroughtApi'

const ROOT = 'land-drought'
// Published once per season by the pipeline: no need to refetch often.
const STALE = 30 * 60_000

export function useWheatDistricts(base: LandDroughtBase, harvestYear?: number | null) {
  return useQuery({
    queryKey: [ROOT, base, 'wheat', harvestYear ?? 'latest'],
    queryFn: () => landDroughtApi.wheatDistricts(base, harvestYear),
    staleTime: STALE,
  })
}

export function useWheatHistory(base: LandDroughtBase, regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, base, 'history', regionId],
    queryFn: () => landDroughtApi.wheatHistory(base, regionId as string),
    enabled: !!regionId,
    staleTime: STALE,
  })
}

export function useWheatSquares(base: LandDroughtBase, regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, base, 'squares', regionId],
    queryFn: () => landDroughtApi.wheatSquares(base, regionId as string),
    enabled: !!regionId,
    staleTime: STALE,
  })
}

export function useKharifConditions(base: LandDroughtBase, year?: number | null) {
  return useQuery({
    queryKey: [ROOT, base, 'kharif', year ?? 'latest'],
    queryFn: () => landDroughtApi.kharifDistricts(base, year),
    staleTime: STALE,
  })
}
