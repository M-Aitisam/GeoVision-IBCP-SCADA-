// packages/dashboard/src/components/geovision/GisMapPanel.tsx
'use client'

import type { FeatureCollection } from 'geojson'
import dynamic from 'next/dynamic'
import { Layers, Map as MapIcon, Waves } from 'lucide-react'
import { useMemo, useState } from 'react'

import MapLegendStack, { LegendBody, LegendCard } from '@/components/map/MapLegend'
import { useFloodExtent, useRegionGeometry, useRegions } from '@/hooks/useGeovision'
import { floodExtentLegend } from '@/lib/mapLegends'
import { bandRangeLabels } from '@/lib/severity'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import {
  buildContinuousScale,
  CONDITION_COLOURS,
  CONDITION_LABELS,
  CONDITION_ORDER,
  getLayer,
  MAP_LAYERS,
  NO_DATA_COLOUR,
  paletteFor,
  type ConditionLevel,
} from './mapScales'
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  errorMessage,
} from './primitives'
import type { RegionSummary } from '@/services/api/geovisionApi'
import type { MapColourMode, MapLayer } from '@/store/geovisionFilters'

// Leaflet reads `window` during module evaluation, and this app is a static
// export, so the map must never be part of the server/prerender bundle.
const GisMap = dynamic(() => import('./GisMap'), {
  ssr: false,
  loading: () => <LoadingState label="Loading map" />,
})

function valueFor(region: RegionSummary, layer: MapLayer): number | null {
  const def = getLayer(layer)
  if (def.metric === 'rainfall_mm' && region.rainfall_window_total) {
    return region.rainfall_window_total.value
  }
  return region.metrics[def.metric]?.value ?? null
}

/**
 * Legend for the measured-value colouring, drawn inside the top-right card.
 *
 * Categorical layers list the exact thresholds the backend applied, each with
 * its range. Continuous layers show the numeric range actually present,
 * because there is no climate-independent "high rainfall" or "hot" threshold
 * to name — see mapScales.ts for the full reasoning.
 */
function Legend({
  layer,
  regions,
  classification,
}: {
  layer: MapLayer
  regions: RegionSummary[]
  classification?: { ndvi: Array<{ min: number; label: string }>; crop_condition: Array<{ min: number; label: string }> }
}) {
  const def = getLayer(layer)
  const values = useMemo(
    () => regions.map((r) => valueFor(r, layer)).filter((v): v is number => v !== null),
    [regions, layer]
  )
  const continuous = useMemo(
    () => (def.kind === 'continuous' ? buildContinuousScale(values, layer) : null),
    [values, layer, def.kind]
  )

  if (values.length === 0) {
    // No swatches for an empty layer: a colour key would imply a classification.
    return (
      <p role="status" className="text-caption text-content-muted">
        No {def.label} observations for the selected regions and period.
      </p>
    )
  }

  if (def.kind === 'categorical') {
    const bands =
      layer === 'crop_condition' ? classification?.crop_condition : classification?.ndvi
    const palette = paletteFor(layer)
    if (!bands || bands.length === 0) {
      return <p className="text-caption text-content-muted">The server sent no class bands for this layer.</p>
    }
    // Bands arrive highest-first; ranges are built lowest-first.
    const ranges = bandRangeLabels(
      bands.map((b) => b.min).reverse(),
      (v) => v.toFixed(2)
    ).reverse()
    return (
      <ul className="space-y-1">
        {bands.map((band, i) => (
          <li key={band.label} className="flex items-start gap-2 text-caption leading-tight text-content-muted">
            <Swatch colour={palette[Math.max(0, palette.length - 1 - i)] ?? NO_DATA_COLOUR} />
            <span className="min-w-0 flex-1">{band.label}</span>
            <span className="shrink-0 text-micro tabular-nums text-content-subtle">{ranges[i]}</span>
          </li>
        ))}
        <NoDataKey />
      </ul>
    )
  }

  if (!continuous) {
    return (
      <div className="space-y-1">
        <p className="text-caption text-content-muted">
          Every region shown has the same value, so there is no range to scale colours over.
        </p>
        <ul>
          <NoDataKey />
        </ul>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <div aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-sm border border-black/15">
        {continuous.ramp.map((c) => (
          <span key={c} className="flex-1" style={{ backgroundColor: c }} />
        ))}
      </div>
      <ul className="space-y-1">
        {continuous.ramp.map((colour, i) => (
          <li key={colour} className="flex items-start gap-2 text-caption leading-tight text-content-muted">
            <Swatch colour={colour} />
            <span className="min-w-0 flex-1 tabular-nums">
              {continuous.stops[i].toFixed(def.decimals)} – {continuous.stops[i + 1].toFixed(def.decimals)} {def.unit}
            </span>
          </li>
        ))}
        <NoDataKey />
      </ul>
      <p className="text-micro text-content-subtle">Scaled across the regions displayed.</p>
    </div>
  )
}

function Swatch({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden="true"
      className="mt-[1px] h-3 w-4 shrink-0 rounded-sm border border-black/15"
      style={{ backgroundColor: colour }}
    />
  )
}

/**
 * The traffic light.
 *
 * Renders the levels present in the current selection plus the rule that
 * produced them, because the rule differs by metric: vegetation indices are
 * classified from the reading, while rainfall and temperature are classified
 * from their departure from that region's own seasonal normal.
 */
function ConditionLegend({
  layer,
  regions,
  scale,
}: {
  layer: MapLayer
  regions: RegionSummary[]
  scale?: {
    anomaly_classified_metrics: string[]
    anomaly_thresholds: {
      watch_z: number
      stressed_z: number
      critical_z: number
      min_baseline_years: number
    }
  }
}) {
  const counts = useMemo(() => {
    const tally = new Map<ConditionLevel, number>()
    for (const region of regions) {
      const level = (region.conditions?.[layer]?.level ?? 'unknown') as ConditionLevel
      tally.set(level, (tally.get(level) ?? 0) + 1)
    }
    return tally
  }, [regions, layer])

  const isAnomalyBased = scale?.anomaly_classified_metrics?.includes(layer) ?? false
  const unknown = counts.get('unknown') ?? 0

  return (
    <div className="flex flex-col gap-1.5">
      <ul className="space-y-1">
        {CONDITION_ORDER.map((level) => {
          const count = counts.get(level) ?? 0
          return (
            <li
              key={level}
              className={`flex items-start gap-2 text-caption leading-tight text-content-muted ${count === 0 ? 'opacity-50' : ''}`}
            >
              <Swatch colour={CONDITION_COLOURS[level]} />
              <span className="min-w-0 flex-1">{CONDITION_LABELS[level]}</span>
              <span className="shrink-0 text-micro tabular-nums text-content-subtle">
                {count} region{count === 1 ? '' : 's'}
              </span>
            </li>
          )
        })}
      </ul>

      <p className="text-micro leading-snug text-content-subtle">
        {isAnomalyBased ? (
          <>
            Coloured by departure from each region&rsquo;s own seasonal normal
            (|z| &ge; {scale?.anomaly_thresholds.watch_z} watch, &ge;{' '}
            {scale?.anomaly_thresholds.stressed_z} stressed, &ge;{' '}
            {scale?.anomaly_thresholds.critical_z} critical). There is no
            climate-independent &ldquo;too hot&rdquo; or &ldquo;too wet&rdquo;, so an
            absolute threshold would not be meaningful here.
          </>
        ) : (
          <>
            Coloured from the measured index using conventional vegetation
            vigour bands.
          </>
        )}
        {unknown > 0 && (
          <>
            {' '}
            <strong>{unknown} region(s) show grey</strong>
            {isAnomalyBased
              ? `: fewer than ${scale?.anomaly_thresholds.min_baseline_years} prior years of this season are stored, so there is no basis to judge them yet. Run the historical backfill to populate it.`
              : ': no observation in this period.'}
          </>
        )}
      </p>
    </div>
  )
}

function NoDataKey() {
  return (
    <li className="flex items-start gap-2 text-caption leading-tight text-content-muted">
      <Swatch colour={NO_DATA_COLOUR} />
      <span className="min-w-0 flex-1">No observation</span>
    </li>
  )
}

// Module 9.3 flood extent overlay colour: the same blue as the district map.
const FLOOD_EXTENT_COLOUR = '#1d4ed8'
const POLYGONAL = new Set(['Polygon', 'MultiPolygon'])

export default function GisMapPanel() {
  const mapLayer = useGeovisionFilters((s) => s.mapLayer)
  const setMapLayer = useGeovisionFilters((s) => s.setMapLayer)
  const colourMode = useGeovisionFilters((s) => s.mapColourMode)
  const setColourMode = useGeovisionFilters((s) => s.setMapColourMode)
  const province = useGeovisionFilters((s) => s.province)
  const district = useGeovisionFilters((s) => s.district)

  // Off by default so the thematic map reads as it always has; the toggle is
  // only enabled once an extent exists.
  const [showFlood, setShowFlood] = useState(false)
  const extent = useFloodExtent(province ? { province } : {})
  const floodGeojson = useMemo<FeatureCollection | null>(() => {
    const features = ((extent.data?.geojson?.features ?? []) as FeatureCollection['features']).filter(
      (f) =>
        POLYGONAL.has((f?.geometry as { type?: string } | null)?.type ?? '') &&
        (!district || (f.properties as { district?: string } | null)?.district === district)
    )
    return features.length ? { type: 'FeatureCollection', features } : null
  }, [extent.data, district])
  const floodDates = (extent.data?.regions ?? []).map((r) => r.observation_date).sort()

  const geometry = useRegionGeometry()
  const regionsQuery = useRegions()

  // Memoised: the `?? []` fallback allocates a new array each render, which
  // would invalidate the useMemo below every time.
  const regions = useMemo(
    () => regionsQuery.data?.regions ?? [],
    [regionsQuery.data]
  )
  const definition = getLayer(mapLayer)
  const conditionScale = regionsQuery.data?.condition_scale

  // Does the active layer have any condition to show?
  const assessed = useMemo(
    () =>
      regions.filter(
        (r) => (r.conditions?.[mapLayer]?.level ?? 'unknown') !== 'unknown'
      ).length,
    [regions, mapLayer]
  )

  // A condition map where nothing has been assessed is a flat grey rectangle —
  // technically honest, practically useless. Fall back to the measurement ramp
  // so the layer still says something, and let the legend explain why.
  const effectiveMode: MapColourMode =
    colourMode === 'condition' && regions.length > 0 && assessed === 0
      ? 'value'
      : colourMode

  const fellBack = effectiveMode !== colourMode

  const floodLegend =
    showFlood && floodGeojson
      ? floodExtentLegend({
          colour: FLOOD_EXTENT_COLOUR,
          thresholdDb: extent.data?.provenance?.threshold_db,
          dates: floodDates,
        })
      : null

  return (
    <Panel
      title="GIS command map"
      subtitle={definition.description}
      bodyClassName=""
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* Severity vs measurement. Severity is the operational default;
              the raw ramp stays one click away for an analyst. */}
          <div
            className="inline-flex rounded border border-line-strong overflow-hidden"
            role="group"
            aria-label="Map colouring"
          >
            {(
              [
                ['condition', 'Condition'],
                ['value', 'Value'],
              ] as Array<[MapColourMode, string]>
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                onClick={() => setColourMode(mode)}
                aria-pressed={colourMode === mode}
                className={`px-2 py-1 text-xs font-medium border-r last:border-r-0 border-line-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${
                  colourMode === mode
                    ? 'bg-content text-content-inverse'
                    : 'bg-surface text-content-muted hover:bg-surface-sunken'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowFlood((v) => !v)}
            aria-pressed={showFlood && Boolean(floodGeojson)}
            disabled={!floodGeojson}
            title={
              floodGeojson
                ? 'Newly inundated area from Sentinel-1 (pre-flood vs during-flood)'
                : 'No flood extent has been computed for this selection yet'
            }
            className={`inline-flex items-center gap-1 rounded border border-line-strong px-2 py-1 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed disabled:opacity-50 ${
              showFlood && floodGeojson
                ? 'bg-content text-content-inverse'
                : 'bg-surface text-content-muted hover:bg-surface-sunken'
            }`}
          >
            <Waves className="h-3.5 w-3.5" aria-hidden="true" />
            Flood extent
          </button>

          <Layers className="w-3.5 h-3.5 text-content-subtle" aria-hidden="true" />
          <label className="sr-only" htmlFor="gv-map-layer">
            Map layer
          </label>
          <select
            id="gv-map-layer"
            value={mapLayer}
            onChange={(e) => setMapLayer(e.target.value as MapLayer)}
            className="px-2 py-1 text-xs rounded border border-line-strong bg-surface text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {/* Only one thematic layer renders at a time. Painting several
                choropleths simultaneously would be unreadable and would make
                the map re-render every region on each toggle. */}
            {MAP_LAYERS.map((l) => (
              <option key={l.key} value={l.key}>
                {l.label}
              </option>
            ))}
          </select>
        </div>
      }
    >
      <div className="h-[420px] lg:h-[520px] relative isolate border-b border-line">
        {geometry.isLoading || regionsQuery.isLoading ? (
          <LoadingState label="Loading map" />
        ) : geometry.isError ? (
          <ErrorState
            title="Map boundaries unavailable"
            detail={errorMessage(geometry.error)}
            onRetry={() => geometry.refetch()}
          />
        ) : !geometry.data || geometry.data.features.length === 0 ? (
          <EmptyState
            icon={MapIcon}
            title="No region boundaries"
            detail="The configured region source returned no features."
          />
        ) : (
          <GisMap
            // The API type describes the same payload with narrower property
            // typing than the geojson package's FeatureCollection; the cast is
            // the structural bridge, not a suppression.
            geojson={geometry.data as unknown as FeatureCollection}
            regions={regions}
            classification={regionsQuery.data?.classification}
            colourMode={effectiveMode}
            floodExtent={
              showFlood && floodGeojson
                ? { geojson: floodGeojson, colour: FLOOD_EXTENT_COLOUR, key: String(extent.dataUpdatedAt) }
                : null
            }
          />
        )}
        {geometry.data && geometry.data.features.length > 0 && (
          // Top-right: the active layer's legend, then the flood extent's when
          // it is drawn. Built from the same scales the map colours with.
          <MapLegendStack>
            <LegendCard
              heading={definition.heading}
              subtitle={
                effectiveMode === 'condition'
                  ? 'Coloured by condition (severity)'
                  : `Coloured by measured value${definition.unit && definition.unit !== 'class' ? `, ${definition.unit}` : ''}`
              }
              testId="legend-monitoring-layer"
            >
              {effectiveMode === 'condition' ? (
                <ConditionLegend layer={mapLayer} regions={regions} scale={conditionScale} />
              ) : (
                <>
                  <Legend layer={mapLayer} regions={regions} classification={regionsQuery.data?.classification} />
                  {fellBack && (
                    // Never silently show a different thing than the toggle says.
                    <p className="mt-1.5 text-micro leading-snug text-sev-watch">
                      Showing measured values: no region has a seasonal baseline for {definition.label} yet, so
                      condition cannot be assessed. Run the historical backfill to enable severity colouring for
                      this layer.
                    </p>
                  )}
                </>
              )}
            </LegendCard>
            {floodLegend && (
              <LegendCard heading={floodLegend.heading} subtitle={floodLegend.subtitle} testId="legend-overlay:flood-extent">
                <LegendBody spec={floodLegend} />
              </LegendCard>
            )}
          </MapLegendStack>
        )}
      </div>
      <div className="px-4 py-2 flex flex-wrap items-start justify-end gap-3">
        {geometry.data && (
          <span className="text-[10px] text-content-subtle shrink-0">
            {geometry.data.attribution}
          </span>
        )}
      </div>
    </Panel>
  )
}
