// packages/dashboard/src/components/land/LandOverview.tsx
'use client'

// Top of the admin and operator dashboards: the land-level (1 km farmland)
// drought and flood picture. Two short cards, one per hazard, pick what the
// map below shows. Every figure is counted from the published district rows
// (gv_drought_wheat_* / gv_flood_nowcast_*): each 1 km square is 1 km².
import { Waves, Wheat } from 'lucide-react'
import { useMemo, useState } from 'react'

import LandConditionsHero from '@/components/land/LandConditionsHero'
import { useWheatDistricts } from '@/hooks/useLandDrought'
import { useFloodDistricts } from '@/hooks/useLandFlood'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { atRiskShare, fromDrought, fromFlood, rankDistricts, type LandDistrictView, type LandHazard } from '@/lib/landConditions'
import { landLevelColour, landLevelLabel, pct } from '@/lib/landDrought'
import type { LandDroughtBase } from '@/services/api/landDroughtApi'

const nf = (v: number) => Math.round(v).toLocaleString('en-US')

function summarise(views: LandDistrictView[]) {
  let atRisk = 0
  for (const d of views) if (d.squares) atRisk += atRiskShare(d) * d.squares
  const ranked = rankDistricts(views).filter((d) => d.level !== 'normal')
  return { atRisk, districts: ranked.length, worst: ranked[0] ?? null }
}

function HazardCard({ hazard, active, onShow, loading, error, summary, when, single }: {
  hazard: LandHazard
  active: boolean
  onShow: () => void
  loading: boolean
  error: boolean
  summary: ReturnType<typeof summarise>
  when: string | null
  /** One district (officer view): say its own level, not a count of districts. */
  single: LandDistrictView | null
}) {
  const drought = hazard === 'drought'
  const Icon = drought ? Wheat : Waves
  const { worst } = summary
  return (
    <button
      type="button"
      onClick={onShow}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-4 rounded-xl border bg-surface p-5 text-left shadow-sm transition',
        'hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand',
        active ? 'border-brand ring-1 ring-brand' : 'border-line',
      )}
    >
      <span className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-xl',
        drought ? 'bg-amber-500/10 text-amber-600' : 'bg-sky-500/10 text-sky-600')}>
        <Icon className="h-6 w-6" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold text-content">{drought ? 'Drought' : 'Flood'}</span>
          {when && <span className="truncate text-caption text-content-subtle">{when}</span>}
        </span>
        {error ? (
          <span className="mt-1 block text-sm text-sev-high">Could not load.</span>
        ) : (
          <>
            <span className="gv-numeric mt-1 block text-2xl font-bold leading-tight tracking-tight text-content">
              {loading ? '…' : `${nf(summary.atRisk)} km²`}
              <span className="ml-1.5 text-sm font-normal text-content-muted">farmland at risk</span>
            </span>
            <span className="mt-1 block truncate text-caption text-content-muted">
              {loading ? '\u00a0' : single ? (
                <span className="font-medium" style={{ color: landLevelColour(single.level) }}>
                  {landLevelLabel(single.level)} · {pct(atRiskShare(single))} of the district&apos;s farmland
                </span>
              ) : worst ? (
                <>
                  {summary.districts} {summary.districts === 1 ? 'district' : 'districts'} · worst:{' '}
                  <span className="font-medium" style={{ color: landLevelColour(worst.level) }}>
                    {worst.name.replace(/ District$/, '')} ({landLevelLabel(worst.level).toLowerCase()})
                  </span>
                </>
              ) : 'No district at risk'}
            </span>
          </>
        )}
      </span>
    </button>
  )
}

const ADMIN_DETAILS = (id: string, h: LandHazard) => `/geovision/risk-index?hazard=${h}&region=${encodeURIComponent(id)}`

export interface LandOverviewProps {
  /** 'officer' for field officers: the server returns only their districts. */
  base?: LandDroughtBase
  /** Show one district only (a field officer's selected district). */
  regionId?: string | null
  detailsHref?: (regionId: string, hazard: LandHazard) => string
}

export default function LandOverview({ base = 'features', regionId = null, detailsHref = ADMIN_DETAILS }: LandOverviewProps) {
  const [hazard, setHazard] = useState<LandHazard>('drought')
  const wheat = useWheatDistricts(base)
  const flood = useFloodDistricts(base)

  const droughtViews = useMemo(
    () => (wheat.data?.items ?? []).filter((d) => !regionId || d.region_id === regionId).map(fromDrought),
    [wheat.data, regionId],
  )
  const floodViews = useMemo(
    () => (flood.data?.items ?? []).filter((d) => !regionId || d.region_id === regionId).map(fromFlood),
    [flood.data, regionId],
  )
  const drought = useMemo(() => summarise(droughtViews), [droughtViews])
  const water = useMemo(() => summarise(floodViews), [floodViews])

  const season = wheat.data?.harvest_year ? `${wheat.data.harvest_year - 1}–${String(wheat.data.harvest_year).slice(2)} wheat` : null
  const issued = flood.data?.issued_on ? `Next 8 days · ${formatDay(flood.data.issued_on)}` : null

  return (
    <section aria-label="Land-level drought and flood risk" className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <HazardCard hazard="drought" active={hazard === 'drought'} onShow={() => setHazard('drought')}
          loading={wheat.isLoading} error={wheat.isError} summary={drought} when={season}
          single={regionId ? droughtViews[0] ?? null : null} />
        <HazardCard hazard="flood" active={hazard === 'flood'} onShow={() => setHazard('flood')}
          loading={flood.isLoading} error={flood.isError} summary={water} when={issued}
          single={regionId ? floodViews[0] ?? null : null} />
      </div>

      <LandConditionsHero
        base={base}
        hazard={hazard}
        regionId={regionId}
        detailsHref={detailsHref}
      />
    </section>
  )
}
