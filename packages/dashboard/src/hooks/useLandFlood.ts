// packages/dashboard/src/hooks/useLandFlood.ts
import { useQuery } from '@tanstack/react-query'
import landFloodApi, { type LandFloodBase } from '@/services/api/landFloodApi'

const ROOT = 'land-flood'
// The nowcast is re-issued at most daily.
const STALE = 15 * 60_000

export function useFloodDistricts(base: LandFloodBase, issuedOn?: string | null) {
  return useQuery({
    queryKey: [ROOT, base, 'districts', issuedOn ?? 'latest'],
    queryFn: () => landFloodApi.districts(base, issuedOn),
    staleTime: STALE,
  })
}

export function useFloodHistory(base: LandFloodBase, regionId: string | null, since?: string | null) {
  return useQuery({
    queryKey: [ROOT, base, 'history', regionId, since ?? 'all'],
    queryFn: () => landFloodApi.history(base, regionId as string, since),
    enabled: !!regionId,
    staleTime: STALE,
  })
}

export function useFloodSquares(base: LandFloodBase, regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, base, 'squares', regionId],
    queryFn: () => landFloodApi.squares(base, regionId as string),
    enabled: !!regionId,
    staleTime: STALE,
  })
}
