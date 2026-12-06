// packages/dashboard/src/app/geovision/page.tsx
'use client'

import { Database, LayoutGrid, Map as MapIcon, Siren } from 'lucide-react'
import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'

import AppShell from '@/components/shell/AppShell'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import CommandHeader from '@/components/geovision/CommandHeader'
import DataSourceCatalog from '@/components/geovision/DataSourceCatalog'
import GisMapPanel from '@/components/geovision/GisMapPanel'
import GlobalFilters from '@/components/geovision/GlobalFilters'
import IngestionMonitor from '@/components/geovision/IngestionMonitor'
import KpiGrid from '@/components/geovision/KpiGrid'
import RegionDetailPanel from '@/components/geovision/RegionDetailPanel'
import SatelliteWatch from '@/components/geovision/SatelliteWatch'
import SituationCenter from '@/components/geovision/SituationCenter'
import SystemStatusBar from '@/components/geovision/SystemStatusBar'
import VegetationTable from '@/components/geovision/VegetationTable'
import TehsilMap from './components/TehsilMap'
import { parseIncidentFocus, type IncidentFocus } from '@/lib/incidentFocus'
import {
  EmptyState,
  ErrorState,
  errorMessage,
  LoadingState,
} from '@/components/geovision/primitives'
import {
  useHierarchy,
  useIngestionStatus,
  useOverview,
  useRefreshAll,
} from '@/hooks/useGeovision'

// TrendPanel is the only thing on this page that uses recharts, and it is
// below the fold of one of the three views. A static import put recharts in
// the page's initial chunk for every visitor; split out, the header, KPIs and
// map become interactive first and the chart's chunk arrives after.
const TrendPanel = dynamic(() => import('@/components/geovision/TrendPanel'), {
  ssr: false,
  loading: () => <LoadingState label="Loading trends" />,
})

/**
 * GeoVision AI — Satellite & Multi-Hazard Intelligence Command Center.
 *
 * Layout follows the operational hierarchy: identity and system state first,
 * then the filters that scope everything below, then the headline indicators,
 * then the map as the primary visual, then analysis, then the operational
 * panels an operator checks when something looks wrong.
 *
 * Every number on this page comes from the backend, which derives it from
 * observations the ingestion pipeline actually stored. There is no mock data,
 * no placeholder series and no hardcoded satellite value anywhere in the tree —
 * where data is unavailable, components render an explicit empty state.
 */
function GeoVisionContent() {
  const overview = useOverview()
  const hierarchy = useHierarchy()
  const ingestion = useIngestionStatus()
  const refreshAll = useRefreshAll()
  const [refreshing, setRefreshing] = useState(false)
  // Two views over one filter state, rather than a second page: the existing
  // monitoring dashboard is unchanged and the operational view sits beside it,
  // so nothing that already worked is disturbed.
  const [view, setView] = useState<'monitoring' | 'situation' | 'map'>('monitoring')
  // A district and layer handed over by a link (?region=, ?layer=), so "View
  // flood" from the intelligence drawer lands on that district and layer.
  const [mapFocus, setMapFocus] = useState<{
    region: string | null
    layer: string | null
    dim: '2d' | '3d'
    // A field incident handed over by "Analyze on Map" (?lat=&lng=&incident=).
    incident: IncidentFocus | null
  }>({
    region: null,
    layer: null,
    incident: null,
    // 3D by default: the command centre opens on the tilted district map.
    // ?dim=2d still opens the flat map (and is the escape hatch without WebGL).
    dim: '3d',
  })

  // ?view=map|situation (and the older /geovision#map) open that view.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const requested = params.get('view')
    if (requested === 'map' || requested === 'situation' || requested === 'monitoring') setView(requested)
    else if (window.location.hash === '#map') setView('map')
    setMapFocus({
      region: params.get('region'),
      layer: params.get('layer'),
      dim: params.get('dim') === '2d' ? '2d' : '3d',
      incident: parseIncidentFocus(params),
    })
  }, [])

  async function handleRefresh() {
    setRefreshing(true)
    try {
      await refreshAll()
    } finally {
      setRefreshing(false)
    }
  }

  // An empty database is a distinct state from a broken one, and gets its own
  // message telling the operator exactly how to populate it.
  const hasData =
    overview.data !== undefined &&
    overview.data.data_source !== 'no_data' &&
    overview.data.coverage.observations > 0

  return (
    <AppShell title="GIS Command Centre" flush>
      <CommandHeader
        freshness={overview.data?.freshness}
        isRefreshing={refreshing || overview.isFetching}
        onRefresh={handleRefresh}
      />

      <SystemStatusBar
        overview={overview.data}
        ingestion={ingestion.data}
        isLoading={overview.isLoading || ingestion.isLoading}
        isError={overview.isError}
      />

      <GlobalFilters hierarchy={hierarchy.data} isLoading={hierarchy.isLoading} />

      <div className="max-w-[1600px] mx-auto px-4 pt-3">
        <div
          className="inline-flex rounded border border-line-strong overflow-hidden"
          role="tablist"
          aria-label="GeoVision view"
        >
          {(
            [
              ['monitoring', 'Monitoring', LayoutGrid],
              ['situation', 'Situation Center', Siren],
              ['map', 'District map', MapIcon],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={view === key}
              onClick={() => {
                setView(key)
                // Keep the address in step so the view survives a reload or a
                // copied link, without adding a history entry per tab.
                const params = new URLSearchParams(window.location.search)
                params.set('view', key)
                window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}`)
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border-r last:border-r-0 border-line-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ${
                view === key
                  ? 'bg-brand text-brand-fg'
                  : 'bg-surface text-content-muted hover:bg-surface-sunken'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-[1600px] mx-auto px-4 py-4 space-y-4">
        {view === 'situation' && <SituationCenter />}

        {view === 'map' && (
          <TehsilMap
            key={`${mapFocus.region ?? ''}:${mapFocus.layer ?? ''}:${mapFocus.dim}:${mapFocus.incident?.reportId ?? ''}`}
            initialRegionId={mapFocus.region}
            initialLayer={mapFocus.layer}
            initialDimension={mapFocus.dim}
            incident={mapFocus.incident}
          />
        )}

        {view === 'monitoring' && overview.isError && (
          <div className="rounded border border-sev-critical/30 bg-surface">
            <ErrorState
              title="Unable to load the command centre"
              detail={errorMessage(overview.error)}
              onRetry={() => overview.refetch()}
            />
          </div>
        )}

        {view === 'monitoring' && !overview.isLoading && !overview.isError && !hasData && (
          <div className="bg-surface border border-line rounded">
            <EmptyState
              icon={Database}
              title="No satellite observations stored yet"
              detail={
                <>
                  The Earth Engine acquisition pipeline has not stored any data.
                  From{' '}
                  <code className="px-1 py-0.5 rounded bg-surface-sunken text-[11px]">
                    packages/backend
                  </code>
                  , run{' '}
                  <code className="px-1 py-0.5 rounded bg-surface-sunken text-[11px]">
                    python -m app.ingestion.cli check-config
                  </code>{' '}
                  then{' '}
                  <code className="px-1 py-0.5 rounded bg-surface-sunken text-[11px]">
                    python -m app.ingestion.cli daily
                  </code>
                  .
                </>
              }
            />
          </div>
        )}

        {view === 'monitoring' && (
          <KpiGrid overview={overview.data} isLoading={overview.isLoading} />
        )}

        {/* The map stays visible in BOTH views: an operator reading the
            situation summary still needs to see where the regions are. */}
        {view !== 'map' && (
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] gap-4 items-start">
            <GisMapPanel />
            <RegionDetailPanel />
          </div>
        )}

        {view === 'monitoring' && (
          <>
            <TrendPanel />
            <SatelliteWatch />
            <IngestionMonitor />
            <VegetationTable />
            <DataSourceCatalog />
          </>
        )}

        <footer className="pt-2 pb-6 text-[10px] text-content-subtle">
          GeoVision AI is a satellite monitoring and analysis system. Indicators
          shown here are derived from Earth observation data and are not official
          disaster warnings.
        </footer>
      </div>
    </AppShell>
  )
}

export default function GeoVisionPage() {
  return (
    <ProtectedRoute>
      <GeoVisionContent />
    </ProtectedRoute>
  )
}
