// packages/dashboard/src/hooks/useGeovision.ts
'use client'

// Data hooks for the GeoVision command centre.
//
// Each hook derives its cache key from the shared filter store, so two panels
// showing the same underlying query issue one request rather than two, and a
// filter change invalidates exactly the queries that depend on it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import geovisionApi, {
  eventsApi,
  fieldApi,
  intelligenceApi,
  type NewFieldReport,
  type DatasetName,
  type FloodExtentQuery,
  type HazardKey,
  type MetricKey,
} from '@/services/api/geovisionApi'
import { buildingDamageApi, type GeojsonQuery } from '@/services/api/buildingDamageApi'
import {
  queryKey,
  toQuery,
  useGeovisionFilters,
} from '@/store/geovisionFilters'

/** Root of every GeoVision cache key, so one call can invalidate the lot. */
const ROOT = 'geovision'

/**
 * Filters that affect *observation* queries.
 *
 * Selecting a region opens the detail panel but must not re-fetch the map or
 * the KPI row, so `selectedRegionId` is deliberately excluded from this key.
 */
function useFilterKey() {
  return useGeovisionFilters(queryKey)
}

function useQueryParams() {
  return useGeovisionFilters(toQuery)
}

function usePollInterval() {
  return useGeovisionFilters((s) => s.pollIntervalMs)
}

// ---------------------------------------------------------------------------
// Observation-derived data
// ---------------------------------------------------------------------------

export function useOverview() {
  const key = useFilterKey()
  const params = useQueryParams()
  const poll = usePollInterval()

  return useQuery({
    queryKey: [ROOT, 'overview', key],
    queryFn: () => geovisionApi.overview(params),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useRegions() {
  const key = useFilterKey()
  const params = useQueryParams()
  const poll = usePollInterval()

  return useQuery({
    queryKey: [ROOT, 'regions', key],
    queryFn: () => geovisionApi.regions(params),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useHierarchy() {
  return useQuery({
    queryKey: [ROOT, 'hierarchy'],
    queryFn: () => geovisionApi.hierarchy(),
    // The region tree only changes when a new region is first ingested.
    staleTime: 600_000,
  })
}

export function useRegionGeometry() {
  return useQuery({
    queryKey: [ROOT, 'geometry'],
    queryFn: () => geovisionApi.geometry(),
    // Boundaries are effectively static and the export is expensive; never
    // refetch them on a filter change.
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  })
}

export function useRegionDetail(regionId: string | null) {
  const key = useFilterKey()
  const params = useQueryParams()

  return useQuery({
    queryKey: [ROOT, 'region', regionId, key],
    queryFn: () => geovisionApi.regionDetail(regionId!, params),
    // Nothing to fetch until a region is actually selected.
    enabled: Boolean(regionId),
  })
}

export function useTrends(metric: MetricKey, dataset?: DatasetName) {
  const key = useFilterKey()
  const params = useQueryParams()

  return useQuery({
    queryKey: [ROOT, 'trends', metric, dataset ?? 'default', key],
    queryFn: () => geovisionApi.trends(metric, params, dataset),
  })
}

/** Trend series scoped to one region, for the detail panel's charts. */
export function useRegionTrends(regionId: string | null, metric: MetricKey) {
  const key = useFilterKey()
  const params = useQueryParams()

  return useQuery({
    queryKey: [ROOT, 'trends', 'region', regionId, metric, key],
    queryFn: () =>
      geovisionApi.trends(metric, { ...params, region_id: regionId! }),
    enabled: Boolean(regionId),
  })
}

export function useAnomaly(metric: MetricKey) {
  const key = useFilterKey()
  const params = useQueryParams()

  return useQuery({
    queryKey: [ROOT, 'anomaly', metric, key],
    queryFn: () => geovisionApi.anomaly(metric, params),
  })
}

export function useWatch() {
  const key = useFilterKey()
  const params = useQueryParams()
  const poll = usePollInterval()

  return useQuery({
    queryKey: [ROOT, 'watch', key],
    queryFn: () => geovisionApi.watch(params),
    refetchInterval: poll > 0 ? poll : false,
  })
}

// ---------------------------------------------------------------------------
// System / operational data (unaffected by geography filters)
// ---------------------------------------------------------------------------

export function useDatasetCatalog() {
  return useQuery({
    queryKey: [ROOT, 'catalog'],
    queryFn: () => geovisionApi.datasets(),
    staleTime: 300_000,
  })
}

export function useIngestionStatus() {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'ingestion-status'],
    queryFn: () => geovisionApi.ingestionStatus(),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useFreshness() {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'freshness'],
    queryFn: () => geovisionApi.freshness(),
    refetchInterval: poll > 0 ? poll : false,
  })
}

// ---------------------------------------------------------------------------
// Manual refresh
// ---------------------------------------------------------------------------

/**
 * Refresh everything the dashboard shows.
 *
 * Boundary geometry is left alone on purpose: it is marked permanently fresh
 * because re-exporting it costs an Earth Engine round-trip, and a refresh
 * button is about new observations, not new borders.
 */
export function useRefreshAll() {
  const client = useQueryClient()
  return useCallback(async () => {
    await client.invalidateQueries({
      predicate: (query) =>
        query.queryKey[0] === ROOT && query.queryKey[1] !== 'geometry',
    })
  }, [client])
}

// ---------------------------------------------------------------------------
// Intelligence layer
// ---------------------------------------------------------------------------

/**
 * Hazard scores are NOT keyed off the geography filters.
 *
 * The cascade scores every region nightly and the Situation Center ranks them
 * nationally; filtering is applied client-side to the same payload. That keeps
 * one request serving the map, the ranking and the counts, instead of three
 * that could disagree about which cycle they describe.
 */
/**
 * Module 9.3 — newly inundated area polygons (Sentinel-1 pre vs during flood).
 *
 * Separate from useHazards('flood'), which gives per-district severity: this
 * is the geometry of where the NEW water is. Without a date range it is the
 * current picture (each district's latest extent).
 */
export function useFloodExtent(query: FloodExtentQuery = {}) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'flood-extent', query.province ?? '', query.start ?? '', query.end ?? ''],
    queryFn: () => intelligenceApi.floodExtent(query),
  })
}

/** Module 9.3 — one district's flood over time, phase-labelled. */
export function useFloodProgression(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'flood-progression', regionId],
    queryFn: () => intelligenceApi.floodProgression(regionId!),
    enabled: Boolean(regionId),
  })
}

/** Module 5 — area-level damage totals and per-district rows. */
export function useDamage() {
  return useQuery({
    queryKey: [ROOT, 'intel', 'damage'],
    queryFn: () => intelligenceApi.damage(),
  })
}

export function useHazards(hazard: HazardKey = 'multi_hazard') {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'hazards', hazard],
    queryFn: () => intelligenceApi.hazards(hazard),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useRegionHazards(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'region-hazards', regionId],
    queryFn: () => intelligenceApi.regionHazards(regionId!),
    enabled: Boolean(regionId),
  })
}

/** Per-hazard coverage: scored now, last scored, and why not. */
export function useHazardCoverage() {
  return useQuery({
    queryKey: [ROOT, 'intel', 'hazard-coverage'],
    queryFn: () => intelligenceApi.hazardCoverage(),
    staleTime: 300_000,
  })
}

/** Stored per-cycle scores for one district; the source of "is risk rising?". */
export function useRegionHazardHistory(regionId: string | null, hazard: HazardKey = 'multi_hazard') {
  return useQuery({
    queryKey: [ROOT, 'intel', 'region-hazard-history', regionId, hazard],
    queryFn: () => intelligenceApi.regionHazardHistory(regionId!, hazard),
    enabled: Boolean(regionId),
    staleTime: 300_000,
  })
}

export function useAlerts(status = 'active') {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'alerts', status],
    queryFn: () => intelligenceApi.alerts(status),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useBrief() {
  return useQuery({
    queryKey: [ROOT, 'intel', 'brief'],
    queryFn: () => intelligenceApi.brief(),
    staleTime: 300_000,
  })
}

export function useChanges() {
  return useQuery({
    queryKey: [ROOT, 'intel', 'changes'],
    queryFn: () => intelligenceApi.changes(),
    staleTime: 300_000,
  })
}

export function usePipeline(limit = 5) {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'pipeline', limit],
    queryFn: () => intelligenceApi.pipeline(limit),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useDataFreshness() {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'freshness'],
    queryFn: () => intelligenceApi.freshness(),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useLineage(regionId: string | null, metric: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'lineage', regionId, metric],
    queryFn: () => intelligenceApi.lineage(regionId!, metric!),
    enabled: Boolean(regionId && metric),
  })
}

// ---------------------------------------------------------------------------
// Hazard events, hotspots, replay
// ---------------------------------------------------------------------------

export function useHazardEvents(status = 'open', hazard?: string) {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'events', status, hazard ?? 'all'],
    queryFn: () => eventsApi.list(status, hazard),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useEventTimeline(eventId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'event-timeline', eventId],
    queryFn: () => eventsApi.timeline(eventId!),
    enabled: Boolean(eventId),
  })
}

export function useEventDetail(eventId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'event', eventId],
    queryFn: () => eventsApi.detail(eventId!),
    enabled: Boolean(eventId),
  })
}

export function useVerifyEvent() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: {
      eventId: string
      status: 'CONFIRMED' | 'REJECTED' | 'NEEDS_INVESTIGATION'
      note?: string
    }) => eventsApi.verify(v.eventId, v.status, v.note),
    onSuccess: () => client.invalidateQueries({ queryKey: [ROOT, 'intel'] }),
  })
}

export function useFieldReports(query: { region_id?: string; event_id?: string }, enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'field-reports', query.region_id ?? '', query.event_id ?? ''],
    queryFn: () => fieldApi.list({ ...query, limit: 50 }),
    enabled: enabled && Boolean(query.region_id || query.event_id),
  })
}

export function useSubmitFieldReport() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (report: NewFieldReport) => fieldApi.submit(report),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: [ROOT, 'field-reports'] })
      client.invalidateQueries({ queryKey: [ROOT, 'intel', 'event'] })
    },
  })
}

export function useReviewFieldReport() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (v: { reportId: string; status: string; notes?: string }) =>
      fieldApi.review(v.reportId, v.status, v.notes),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: [ROOT, 'field-reports'] })
      client.invalidateQueries({ queryKey: [ROOT, 'intel', 'event'] })
    },
  })
}

export function useEventImpact(eventId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'event-impact', eventId],
    queryFn: () => eventsApi.impact(eventId!),
    enabled: Boolean(eventId),
  })
}

export function useHotspots(hazard?: string) {
  const poll = usePollInterval()
  return useQuery({
    queryKey: [ROOT, 'intel', 'hotspots', hazard ?? 'all'],
    queryFn: () => eventsApi.hotspots(hazard),
    refetchInterval: poll > 0 ? poll : false,
  })
}

export function useReplay(opts: {
  hazard?: string
  region_id?: string
  start?: string
  end?: string
} = {}) {
  return useQuery({
    queryKey: [ROOT, 'intel', 'replay', JSON.stringify(opts)],
    queryFn: () => eventsApi.replay(opts),
    // Replay is a historical record; it does not change under the user.
    staleTime: 600_000,
  })
}

// ---------------------------------------------------------------------------
// Module 9.5 — building-level damage
// ---------------------------------------------------------------------------

export function useBuildingDamageSummary(query: { province?: string; event_id?: string } = {}) {
  return useQuery({
    queryKey: [ROOT, 'damage-buildings', 'summary', query.province ?? '', query.event_id ?? ''],
    queryFn: () => buildingDamageApi.summary(query),
  })
}

export function useBuildingDamageGeojson(query: GeojsonQuery, enabled = true) {
  return useQuery({
    queryKey: [
      ROOT, 'damage-buildings', 'geojson', query.region_id ?? '', query.assessment_id ?? '',
      query.province ?? '', (query.classification ?? []).join(','),
    ],
    queryFn: () => buildingDamageApi.geojson(query),
    enabled,
  })
}

export function useDamageAssessments(regionId: string | null) {
  return useQuery({
    queryKey: [ROOT, 'damage-buildings', 'assessments', regionId],
    queryFn: () => buildingDamageApi.assessments(regionId!),
    enabled: Boolean(regionId),
  })
}

export function useDamageProcessingStatus(enabled = true) {
  return useQuery({
    queryKey: [ROOT, 'damage-buildings', 'status'],
    queryFn: () => buildingDamageApi.status(),
    enabled,
  })
}
