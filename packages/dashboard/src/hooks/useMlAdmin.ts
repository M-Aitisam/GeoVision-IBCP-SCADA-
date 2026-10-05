// packages/dashboard/src/hooks/useMlAdmin.ts
'use client'

// Queries for the ML Intelligence admin pages. The overview is one request that
// every ML page shares from cache, so moving between tabs costs nothing.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { mlAdminApi, type PredictionQuery } from '@/services/api/mlAdminApi'
import { adminApi } from '@/services/api/operationsApi'

const ROOT = ['geovision', 'ml-admin'] as const

export function useMlOverview(enabled = true) {
  return useQuery({
    queryKey: [...ROOT, 'overview'],
    queryFn: () => mlAdminApi.overview(),
    enabled,
    staleTime: 300_000,
  })
}

export function useAdminPredictions(query: PredictionQuery, enabled = true) {
  return useQuery({
    queryKey: [...ROOT, 'predictions', JSON.stringify(query)],
    queryFn: () => mlAdminApi.predictions(query),
    enabled,
    placeholderData: (previous) => previous,
  })
}

/**
 * Training workflow runs. Polled every 30 s only while a run is queued or
 * training, so an idle page makes no repeated calls to GitHub.
 */
export function useTrainingRuns(enabled = true) {
  return useQuery({
    queryKey: [...ROOT, 'training-runs'],
    queryFn: () => mlAdminApi.trainingRuns(),
    enabled,
    refetchInterval: (q) =>
      q.state.data?.runs.some((r) => r.state === 'QUEUED' || r.state === 'TRAINING') ? 30_000 : false,
  })
}

/** Reuses the existing POST /ml/retrain dispatch; nothing trains in the browser. */
export function useStartTraining() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: () => adminApi.retrain(),
    onSuccess: () => client.invalidateQueries({ queryKey: [...ROOT, 'training-runs'] }),
  })
}
