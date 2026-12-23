// packages/dashboard/src/app/geovision/risk-index/page.tsx
'use client'

// F5 — Multi-Hazard Risk Index.
//
// Hazard lists from the latest analytics cycle (/intelligence/hazards), one tab
// per hazard. Multi-hazard is the composite; the single hazards are its inputs
// and are shown on their own because a composite needs at least two scored
// inputs — while only one hazard has data, the single-hazard tab is where the
// real numbers are. Score, level, reason and cycle date are the backend's.
// The page computes only counts and orderings.
import type { FeatureCollection } from 'geojson'
import { AlertTriangle, Info, PanelRightOpen } from 'lucide-react'
import { Suspense, useMemo, useState } from 'react'
import { useSearchParams } from 'next/navigation'

import dynamic from 'next/dynamic'
import LandDroughtSection from '@/components/drought/LandDroughtSection'
import LandFloodSection from '@/components/flood/LandFloodSection'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import Button from '@/components/ui/Button'
import { openRegion } from '@/store/intelligenceDrawer'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading, Skeleton } from '@/components/ui/States'
import { useHazards, useRegionGeometry } from '@/hooks/useGeovision'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import {
  buildRiskRows,
  defaultHazard,
  driverSummary,
  levelsFor,
  priorityList,
  riskDistribution,
  RISK_HAZARDS,
  scoredCount,
  type RiskHazard,
} from '@/lib/riskIndex'
import { hazardLabel } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'
import HighRiskTehsilList from './components/HighRiskTehsilList'
import RiskActions from './components/RiskActions'
// Recharts is the heaviest dependency on this page and the distribution
// chart sits below the table, so it is split into its own chunk rather
// than delaying the risk figures above it.
const RiskDistributionChart = dynamic(
  () => import('./components/RiskDistributionChart'),
  { ssr: false, loading: () => <Skeleton className="h-64 w-full" /> }
)
import RiskDrivers from './components/RiskDrivers'
import RiskMap from './components/RiskMap'
import RiskTable from './components/RiskTable'

const DIRECTION = 'Scores run 0–100, where higher means more severe.'

function RiskIndex() {
  const queries = {
    multi_hazard: useHazards('multi_hazard'),
    drought: useHazards('drought'),
    flood: useHazards('flood'),
    heat_stress: useHazards('heat_stress'),
    crop_stress: useHazards('crop_stress'),
  } satisfies Record<RiskHazard, ReturnType<typeof useHazards>>
  const geometry = useRegionGeometry()
  const params = useSearchParams()
  // ?hazard= opens a specific tab and ?region= opens a district's drill-down, so
  // the map and the alert feed can link straight to what the operator was
  // looking at. Unknown values are ignored rather than shown as an empty tab.
  const [chosen, setChosen] = useState<RiskHazard | null>(() => {
    const requested = params.get('hazard')
    return requested && (RISK_HAZARDS as readonly string[]).includes(requested)
      ? (requested as RiskHazard)
      : null
  })
  const [selectedId, setSelectedId] = useState<string | null>(
    () => params.get('region') || null
  )

  const counts = Object.fromEntries(
    RISK_HAZARDS.map((h) => [h, scoredCount(queries[h].data?.regions)])
  ) as Record<RiskHazard, number>
  const allSettled = RISK_HAZARDS.every((h) => !queries[h].isLoading)
  // Until the user picks a tab, open on the first hazard that holds real scores.
  const hazard: RiskHazard = chosen ?? (allSettled ? defaultHazard(counts) : null) ?? 'multi_hazard'
  const active = queries[hazard]
  const isMulti = hazard === 'multi_hazard'
  const levels = levelsFor(hazard)

  // The action wording comes from the backend's classification block, so it is
  // defined once in intelligence/hazards.py rather than in each component that
  // renders it. `riskAction` falls back to the mirrored constant if an older
  // cached response carried no classification.
  const bands = queries.multi_hazard.data?.classification?.bands ?? null

  const rows = useMemo(
    () =>
      buildRiskRows(
        active.data?.regions,
        queries.drought.data?.regions,
        queries.flood.data?.regions,
        bands
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active.data, queries.drought.data, queries.flood.data, bands]
  )
  const byId = useMemo(() => new Map(rows.map((r) => [r.regionId, r])), [rows])
  const buckets = useMemo(() => riskDistribution(rows, levels), [rows, levels])
  const priority = useMemo(() => priorityList(rows, 10), [rows])
  const drivers = useMemo(() => driverSummary(rows), [rows])
  const scored = counts[hazard]
  const name = hazardLabel(hazard)

  const select = (id: string | null) => {
    setSelectedId(id)
    if (id) window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const fellBack = !chosen && hazard !== 'multi_hazard' && counts.multi_hazard === 0

  let body: React.ReactNode
  if (active.isLoading || (!chosen && !allSettled)) {
    body = (
      <Panel flush>
        <PanelLoading rows={8} />
      </Panel>
    )
  } else if (active.isError) {
    body = (
      <Panel flush>
        <ErrorState title={`Unable to load ${name.toLowerCase()} scores.`} message={apiErrorMessage(active.error)} onRetry={() => active.refetch()} />
      </Panel>
    )
  } else if (rows.length === 0) {
    body = (
      <Panel flush>
        <EmptyState
          title={`No ${name.toLowerCase()} scores have been computed yet.`}
          description={active.data?.detail ?? 'The analytics cycle has not assessed any district for this hazard.'}
        />
      </Panel>
    )
  } else {
    body = (
      <>
        {fellBack && (
          <div role="status" className="flex gap-2.5 rounded border border-line bg-surface-raised p-3 text-caption text-content">
            <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <p>
              Showing <strong>{name}</strong>, the hazard with scores in the latest cycle. The composite multi-hazard
              index needs at least two scored hazards per district and has none yet:{' '}
              {queries.multi_hazard.data?.regions?.[0]?.reason ?? 'insufficient input data'}.
            </p>
          </div>
        )}
        {scored === 0 && (
          <div role="status" className="flex gap-2.5 rounded border border-sev-watch/40 bg-sev-watch-soft p-3 text-caption text-content">
            <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-sev-watch" />
            <p>
              All {rows.length} districts were assessed in the {formatDay(active.data?.reference_date)} cycle, but none had
              enough input data for a {name.toLowerCase()} score. Backend reason: {rows[0]?.riskReason ?? 'not given'}.
              Nothing is estimated in their place.
            </p>
          </div>
        )}

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Panel flush>
            <PanelHeader
              title={`${name} map`}
              subtitle={
                selectedId
                  ? `Selected: ${byId.get(selectedId)?.name ?? selectedId}`
                  : 'Click a district for its reason'
              }
              actions={
                selectedId ? (
                  // Alerts, events, explanation and field reports for
                  // the selected district, without leaving the risk view.
                  <Button size="sm" variant="secondary" onClick={() => openRegion(selectedId)}>
                    <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    District intelligence
                  </Button>
                ) : undefined
              }
            />
            <PanelBody>
              {geometry.isError ? (
                <ErrorState title="Unable to load district boundaries." message={apiErrorMessage(geometry.error)} onRetry={() => geometry.refetch()} />
              ) : geometry.isLoading ? (
                <PanelLoading rows={6} />
              ) : (
                <RiskMap
                  geojson={geometry.data as unknown as FeatureCollection}
                  rows={byId}
                  levels={levels}
                  hazardName={name}
                  selectedId={selectedId}
                  onSelect={setSelectedId}
                />
              )}
            </PanelBody>
          </Panel>

          <div className="space-y-4">
            <Panel flush>
              <PanelHeader title="Distribution" subtitle={`${scored} of ${rows.length} districts scored`} />
              <PanelBody>
                <RiskDistributionChart buckets={buckets} />
              </PanelBody>
            </Panel>
            <Panel flush>
              {isMulti ? (
                <>
                  <PanelHeader title="Recommended actions" />
                  <PanelBody>
                    <RiskActions buckets={buckets} />
                  </PanelBody>
                </>
              ) : (
                <>
                  <PanelHeader title="Main drivers" subtitle="Primary driver the backend named, per scored district" />
                  <PanelBody>
                    <RiskDrivers drivers={drivers} scored={scored} />
                  </PanelBody>
                </>
              )}
            </Panel>
          </div>
        </div>

        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
          <Panel flush>
            <PanelHeader title="All districts" subtitle="Sort by any column; click a row to locate it on the map" />
            <RiskTable key={hazard} rows={rows} hazard={hazard} levels={levels} onSelect={select} />
            {isMulti && (queries.drought.isError || queries.flood.isError) && (
              <p role="alert" className="px-4 pb-3 text-caption text-sev-critical">
                {queries.drought.isError && `Drought scores failed to load: ${apiErrorMessage(queries.drought.error)}. `}
                {queries.flood.isError && `Flood scores failed to load: ${apiErrorMessage(queries.flood.error)}.`}
              </p>
            )}
          </Panel>
          <Panel flush>
            <PanelHeader title="Priority districts" subtitle={`Highest ${name.toLowerCase()} score first`} />
            <PanelBody>
              <HighRiskTehsilList rows={priority} hazard={hazard} onSelect={select} />
            </PanelBody>
          </Panel>
        </div>
      </>
    )
  }

  return (
    <AppShell title="Multi-hazard risk index">
      <PageBody>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div role="tablist" aria-label="Hazard" className="flex flex-wrap gap-1 rounded border border-line bg-surface p-1">
            {RISK_HAZARDS.map((h) => {
              const q = queries[h]
              const n = counts[h]
              return (
                <button
                  key={h}
                  type="button"
                  role="tab"
                  aria-selected={hazard === h}
                  onClick={() => {
                    setChosen(h)
                    setSelectedId(null)
                  }}
                  className={cn(
                    'flex items-center gap-2 rounded-sm px-3 py-1.5 text-label font-medium transition-colors',
                    hazard === h ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content'
                  )}
                >
                  {hazardLabel(h)}
                  <span
                    className={cn(
                      'gv-numeric rounded-sm px-1.5 text-micro',
                      hazard === h ? 'bg-black/15' : n > 0 ? 'bg-sev-ok-soft text-sev-ok' : 'bg-surface-sunken text-content-subtle'
                    )}
                    title={q.isLoading ? 'Loading' : `${n} districts scored`}
                  >
                    {q.isLoading ? '…' : n}
                  </span>
                </button>
              )
            })}
          </div>
          <p className="max-w-xl text-caption text-content-subtle">
            {active.data?.reference_date
              ? `Analytics cycle ${formatDay(active.data.reference_date)} · calculation ${active.data.calculation_version ?? 'unknown'}. `
              : ''}
            {isMulti ? 'Risk fuses drought (35%), flood (30%), crop stress (20%) and heat stress (15%) into one score. ' : ''}
            {DIRECTION}
          </p>
        </div>
        {body}
        {hazard === 'drought' && <LandDroughtSection selectedId={selectedId} />}
        {hazard === 'flood' && <LandFloodSection selectedId={selectedId} />}
        {active.data?.disclaimer && <p className="text-micro text-content-subtle">{active.data.disclaimer}</p>}
      </PageBody>
    </AppShell>
  )
}

export default function RiskIndexPage() {
  return (
    <ProtectedRoute>
      {/* useSearchParams needs a Suspense boundary in a static export. */}
      <Suspense fallback={null}>
        <RiskIndex />
      </Suspense>
    </ProtectedRoute>
  )
}
