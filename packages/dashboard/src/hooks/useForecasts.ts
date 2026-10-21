// packages/dashboard/src/hooks/useForecasts.ts
//
// React Query hooks for the 14-day drought forecast. Forecasts change once a
// day (batch job), so they are cached for 10 minutes and never polled.
import { useQuery } from '@tanstack/react-query'

import { forecastApi } from '@/services/api/forecastApi'

const ROOT = 'forecast'
const TEN_MINUTES = 10 * 60 * 1000

export function useForecasts() {
  return useQuery({ queryKey: [ROOT, 'all'], queryFn: () => forecastApi.all(), staleTime: TEN_MINUTES })
}

export function useForecast(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'region', regionId],
    queryFn: () => forecastApi.region(regionId!),
    enabled: Boolean(regionId),
    staleTime: TEN_MINUTES,
    retry: false,
  })
}

export function useForecastHistory(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'history', regionId],
    queryFn: () => forecastApi.history(regionId!),
    enabled: Boolean(regionId),
    staleTime: TEN_MINUTES,
  })
}

export function useForecastModels() {
  return useQuery({ queryKey: [ROOT, 'models'], queryFn: () => forecastApi.models(), staleTime: Infinity })
}
