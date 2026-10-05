// packages/dashboard/src/app/geovision/trends/page.tsx
'use client'

// F4 — trend analytics.
//
// Select province → district, a date range, and a metric. The default view is
// NDVI, the metric with a continuous stored record. `?region=<id>` preselects a district (the map's "Trends"
// button links here).
//
// The finest spatial unit in the data is the district (FAO GAUL level 2), so
// there is no tehsil selector: offering one would promise data that does not
// exist.
import { useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useMemo, useState } from 'react'

import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import { Panel } from '@/components/ui/Card'
import dynamic from 'next/dynamic'
import { Field, Select } from '@/components/ui/Field'
import type { DistrictOption } from './components/ComparisonChart'
import { ErrorState, Skeleton } from '@/components/ui/States'
import { useHierarchy } from '@/hooks/useGeovision'
import { cn } from '@/lib/cn'
import { DEFAULT_RANGE, type DateRange } from '@/lib/dateRange'
import { apiErrorMessage } from '@/utils/axios'
// Charts load on demand.
//
// This page is tabbed: exactly one chart is on screen at a time, but a
// static import of all six pulled the whole of recharts into the initial
// bundle for every visitor, including those who never leave the first tab.
// next/dynamic with ssr:false splits recharts into a chunk fetched when a
// tab is actually opened. The skeleton keeps the panel from collapsing
// while that chunk arrives.
const chartLoading = () => <Skeleton className="h-72 w-full" />
const ComparisonChart = dynamic(() => import('./components/ComparisonChart'), { ssr: false, loading: chartLoading })
const DroughtScoreChart = dynamic(() => import('./components/DroughtScoreChart'), { ssr: false, loading: chartLoading })
const LSTChart = dynamic(() => import('./components/LSTChart'), { ssr: false, loading: chartLoading })
const NDVIChart = dynamic(() => import('./components/NDVIChart'), { ssr: false, loading: chartLoading })
const RainfallChart = dynamic(() => import('./components/RainfallChart'), { ssr: false, loading: chartLoading })
const SPIChart = dynamic(() => import('./components/SPIChart'), { ssr: false, loading: chartLoading })

import DateRangeSelector from './components/DateRangeSelector'

type Tab = 'drought' | 'ndvi' | 'spi' | 'lst' | 'rain' | 'compare'

const TABS: Array<{ key: Tab; label: string }> = [
  { key: 'ndvi', label: 'NDVI' },
  { key: 'lst', label: 'Land surface temp.' },
  { key: 'rain', label: 'Rainfall' },
  { key: 'drought', label: 'Drought score' },
  { key: 'spi', label: 'SPI' },
  { key: 'compare', label: 'Compare districts' },
]

function Trends() {
  const params = useSearchParams()
  const hierarchy = useHierarchy()
  const regions = useMemo(() => hierarchy.data?.regions ?? [], [hierarchy.data])

  const [province, setProvince] = useState<string>('')
  const [regionId, setRegionId] = useState<string>('')
  const [range, setRange] = useState<DateRange>(DEFAULT_RANGE)
  const [tab, setTab] = useState<Tab>('ndvi')

  // Apply ?region= once the region list has loaded.
  useEffect(() => {
    const wanted = params.get('region')
    if (!wanted || regions.length === 0) return
    const match = regions.find((r) => r.region_id === wanted)
    if (match) {
      setRegionId(match.region_id)
      setProvince(match.province ?? '')
    }
  }, [params, regions])

  const provinces = useMemo(
    () => Array.from(new Set(regions.map((r) => r.province).filter(Boolean) as string[])).sort(),
    [regions]
  )
  const districts = useMemo(
    () =>
      regions
        .filter((r) => !province || r.province === province)
        .sort((a, b) => (a.district ?? a.name).localeCompare(b.district ?? b.name)),
    [regions, province]
  )
  const options: DistrictOption[] = useMemo(
    () =>
      regions
        .map((r) => ({ regionId: r.region_id, label: `${r.district ?? r.name}${r.province ? ` (${r.province})` : ''}` }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [regions]
  )

  const selected = regions.find((r) => r.region_id === regionId)
  const placeName = selected
    ? `${selected.district ?? selected.name}${selected.province ? `, ${selected.province}` : ''}`
    : province
      ? `${province} (all districts)`
      : 'Pakistan (all monitored districts)'
  const region = regionId || null

  return (
    <AppShell title="Trend analytics">
      <PageBody>
        <Panel className="space-y-4">
          {hierarchy.isError ? (
            <ErrorState
              title="Unable to load the district list."
              message={apiErrorMessage(hierarchy.error)}
              onRetry={() => hierarchy.refetch()}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[14rem_18rem_1fr]">
              <Field label="Province">
                {({ id }) => (
                  <Select
                    id={id}
                    value={province}
                    disabled={hierarchy.isLoading}
                    onChange={(e) => {
                      setProvince(e.target.value)
                      setRegionId('')
                    }}
                  >
                    <option value="">All provinces</option>
                    {provinces.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="District" hint="The district is the finest unit the data holds.">
                {({ id, describedBy }) => (
                  <Select
                    id={id}
                    aria-describedby={describedBy}
                    value={regionId}
                    disabled={hierarchy.isLoading}
                    onChange={(e) => setRegionId(e.target.value)}
                  >
                    <option value="">{province ? `All districts in ${province}` : 'All districts'}</option>
                    {districts.map((r) => (
                      <option key={r.region_id} value={r.region_id}>
                        {r.district ?? r.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <div className="sm:col-span-2 lg:col-span-1">
                <p className="mb-1.5 text-label font-medium text-content-muted">Period</p>
                <DateRangeSelector value={range} onChange={setRange} />
              </div>
            </div>
          )}
        </Panel>

        <div role="tablist" aria-label="Metric" className="flex flex-wrap gap-1 border-b border-line">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-label font-medium',
                tab === t.key ? 'border-content text-content' : 'border-transparent text-content-muted hover:text-content'
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div role="tabpanel">
          {tab === 'drought' && <DroughtScoreChart regionId={region} placeName={placeName} range={range} />}
          {tab === 'ndvi' && <NDVIChart regionId={region} province={province || null} placeName={placeName} range={range} />}
          {tab === 'spi' && <SPIChart regionId={region} placeName={placeName} range={range} />}
          {tab === 'rain' && <RainfallChart regionId={region} province={province || null} placeName={placeName} range={range} />}
          {tab === 'lst' && <LSTChart regionId={region} province={province || null} placeName={placeName} range={range} />}
          {tab === 'compare' && (
            <ComparisonChart options={options} range={range} initial={region ? [region] : []} key={region ?? 'none'} />
          )}
        </div>
      </PageBody>
    </AppShell>
  )
}

export default function TrendsPage() {
  return (
    <ProtectedRoute>
      {/* useSearchParams needs a Suspense boundary in a static export. */}
      <Suspense fallback={null}>
        <Trends />
      </Suspense>
    </ProtectedRoute>
  )
}
