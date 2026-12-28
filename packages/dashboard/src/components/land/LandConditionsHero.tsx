// packages/dashboard/src/components/land/LandConditionsHero.tsx
'use client'

// Home page: "which land, in which district, is in drought or flood
// condition". A map of districts that opens a district's 1 km farmland
// squares in place, with the risky area outlined, and a short side panel.
// Every number comes from the published land-level results (gv_drought_* /
// gv_flood_nowcast_*); nothing is computed or filled in here.
import type { FeatureCollection } from 'geojson'
import Link from 'next/link'
import { ArrowRight, MapPin, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import LandConditionsMapLazy from '@/components/land/LandConditionsMapLazy'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useRegionGeometry } from '@/hooks/useGeovision'
import { useWheatDistricts, useWheatSquares } from '@/hooks/useLandDrought'
import { useFloodDistricts, useFloodSquares } from '@/hooks/useLandFlood'
import { cn } from '@/lib/cn'
import {
  atRiskShare, droughtSquares, floodSquares, fromDrought, fromFlood, headline,
  rankDistricts, type LandDistrictView, type LandHazard,
} from '@/lib/landConditions'
import { LAND_LEVELS, landLevelColour, landLevelLabel, pct } from '@/lib/landDrought'
import type { LandDroughtBase } from '@/services/api/landDroughtApi'
import { apiErrorMessage } from '@/utils/axios'

function LevelDot({ level, className }: { level: string; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-full', className)} style={{ background: landLevelColour(level) }} />
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-md border border-line-subtle bg-surface-sunken/60 px-3 py-2">
      <div className="text-micro uppercase tracking-wide text-content-subtle">{label}</div>
      <div className="mt-0.5 text-label font-semibold text-content">{value}</div>
    </div>
  )
}

function DistrictCard({ d, hazard, onClose, detailsHref }: {
  d: LandDistrictView; hazard: LandHazard; onClose?: () => void; detailsHref: string
}) {
  return (
    <div className="gv-enter flex h-full flex-col gap-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="inline-flex items-center gap-1 text-micro uppercase tracking-[0.18em] text-content-subtle">
            <MapPin className="h-3 w-3" aria-hidden="true" /> {d.province ?? 'District'}
          </p>
          <h3 className="mt-0.5 truncate text-xl font-semibold tracking-tight">{d.name}</h3>
        </div>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Back to all districts"
            className="rounded-md p-1 text-content-subtle hover:bg-surface-sunken hover:text-content">
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="rounded-lg border p-3" style={{ borderColor: landLevelColour(d.level), background: `${landLevelColour(d.level)}14` }}>
        <div className="flex items-center gap-2">
          <LevelDot level={d.level} className="h-3 w-3" />
          <span className="text-label font-semibold">{landLevelLabel(d.level)}</span>
          <span className="text-caption text-content-muted">· {hazard === 'drought' ? 'wheat drought' : 'flood risk'}</span>
        </div>
        <p className="mt-1.5 text-sm text-content">{headline(d, hazard)}</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Stat label="Main reason" value={d.level === 'normal' || !d.main_driver ? '—' : d.main_driver} />
        {hazard === 'drought' ? (
          <Stat label="Chance of wheat loss" value={pct(d.p)} />
        ) : (
          <Stat label="Rain forecast" value={d.rain_mm === null || d.rain_mm === undefined ? '—' : `${Math.round(d.rain_mm)} mm`} />
        )}
      </div>

      <Link href={detailsHref} className="mt-auto inline-flex items-center gap-1.5 text-label font-medium text-brand hover:underline">
        Full {hazard} detail and history <ArrowRight className="h-4 w-4" aria-hidden="true" />
      </Link>
    </div>
  )
}

function Ranking({ items, hazard, onPick }: { items: LandDistrictView[]; hazard: LandHazard; onPick: (id: string) => void }) {
  const top = rankDistricts(items).filter((d) => d.level !== 'normal').slice(0, 7)
  return (
    <div className="flex h-full flex-col gap-3">
      <h3 className="text-label font-semibold">Districts to watch</h3>
      {top.length === 0 ? (
        <EmptyState title="All clear" description={hazard === 'drought'
          ? 'No district shows wheat drought risk this season.'
          : 'No district is expected to flood in the next 8 days.'} />
      ) : (
        <ul className="gv-stagger -mx-1 space-y-1">
          {top.map((d) => (
            <li key={d.region_id}>
              <button type="button" onClick={() => onPick(d.region_id)}
                className="group flex w-full items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-surface-sunken">
                <LevelDot level={d.level} className="h-3 w-3" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-label font-medium">{d.name}</span>
                  <span className="block text-caption text-content-subtle">{pct(atRiskShare(d))} of farmland at risk · {landLevelLabel(d.level)}</span>
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-content-subtle opacity-0 transition group-hover:opacity-100" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export interface LandConditionsHeroProps {
  base: LandDroughtBase
  /** Officer view: lock to one district (no district map, squares only). */
  regionId?: string | null
  /** Where "full detail" goes for a district. */
  detailsHref: (regionId: string, hazard: LandHazard) => string
  /** Which hazard to show (chosen from the summary cards above). */
  hazard: LandHazard
}

export default function LandConditionsHero({
  base, regionId = null, detailsHref, hazard,
}: LandConditionsHeroProps) {
  const locked = regionId !== null
  const [picked, setPicked] = useState<string | null>(null)
  const selectedId = locked ? regionId : picked

  const geometry = useRegionGeometry(!locked)
  const wheat = useWheatDistricts(base)
  const flood = useFloodDistricts(base)
  const wheatSq = useWheatSquares(base, hazard === 'drought' ? selectedId : null)
  const floodSq = useFloodSquares(base, hazard === 'flood' ? selectedId : null)

  const list = hazard === 'drought' ? wheat : flood
  const views = useMemo<LandDistrictView[]>(
    () => (hazard === 'drought' ? (wheat.data?.items ?? []).map(fromDrought) : (flood.data?.items ?? []).map(fromFlood)),
    [hazard, wheat.data, flood.data],
  )
  const byId = useMemo(() => new Map(views.map((v) => [v.region_id, v])), [views])
  const squares = useMemo(
    () => (hazard === 'drought' ? droughtSquares(wheatSq.data?.items ?? []) : floodSquares(floodSq.data?.items ?? [])),
    [hazard, wheatSq.data, floodSq.data],
  )
  const sqQuery = hazard === 'drought' ? wheatSq : floodSq
  const selected = selectedId ? byId.get(selectedId) ?? null : null
  const geojson = locked ? null : ((geometry.data as unknown as FeatureCollection | undefined) ?? null)

  return (
    <section id="land-map" className="gv-enter scroll-mt-20 overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        {/* Map */}
        <div className="relative h-[28rem] border-b border-line-subtle lg:h-[34rem] lg:border-b-0 lg:border-r">
          {list.isError ? (
            <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
          ) : (!locked && geometry.isLoading) || list.isLoading ? (
            <PanelLoading rows={8} />
          ) : (
            <LandConditionsMapLazy
              geojson={geojson}
              levelFor={(id) => byId.get(id)?.level ?? null}
              nameFor={(id) => byId.get(id)?.name ?? id}
              selectedId={selectedId}
              onSelect={(id) => { if (!locked) setPicked(id) }}
              squares={squares}
              styleKey={`${hazard}:${views.length}`}
            />
          )}
          {selectedId && sqQuery.isLoading && (
            <div className="absolute left-1/2 top-3 z-[500] -translate-x-1/2 rounded-full border border-line bg-surface/95 px-3 py-1 text-caption shadow-sm">
              Loading 1 km squares…
            </div>
          )}
          {selectedId && !sqQuery.isLoading && !sqQuery.isError && squares.length === 0 && (
            <div className="absolute left-1/2 top-3 z-[500] -translate-x-1/2 rounded-full border border-line bg-surface/95 px-3 py-1 text-caption shadow-sm">
              No 1 km results published for this district yet
            </div>
          )}
          <div className="absolute bottom-3 left-3 z-[500] rounded-lg border border-line bg-surface/95 px-3 py-2 shadow-sm backdrop-blur">
            <div className="mb-1 text-micro font-semibold uppercase tracking-wide text-content-subtle">
              {hazard === 'drought' ? 'Wheat drought' : 'Flood, next 8 days'}
            </div>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-caption">
              {LAND_LEVELS.map((l) => (
                <li key={l} className="inline-flex items-center gap-1.5"><LevelDot level={l} />{landLevelLabel(l)}</li>
              ))}
            </ul>
            {selectedId ? (
              <div className="mt-1 inline-flex items-center gap-1.5 text-caption">
                <span aria-hidden="true" className="h-2.5 w-4 rounded-sm border-2" style={{ borderColor: '#7f1d1d' }} />
                Risky area boundary
              </div>
            ) : !locked && <div className="mt-1 text-micro text-content-subtle">Click a district to see its risky land</div>}
          </div>
        </div>

        {/* Side panel */}
        <div className="p-5">
          {list.isLoading ? (
            <PanelLoading rows={6} />
          ) : selected ? (
            <DistrictCard d={selected} hazard={hazard} detailsHref={detailsHref(selected.region_id, hazard)}
              onClose={locked ? undefined : () => setPicked(null)} />
          ) : locked ? (
            <EmptyState title="No result yet" description={`No land-level ${hazard} result is published for this district.`} />
          ) : (
            <Ranking items={views} hazard={hazard} onPick={setPicked} />
          )}
        </div>
      </div>
    </section>
  )
}
