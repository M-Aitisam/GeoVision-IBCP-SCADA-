// packages/dashboard/src/components/land/LandConditionsHero.tsx
'use client'

// Home page: "which land, in which district, is in drought or flood
// condition". A hazard switch, a map of districts that opens a district's
// 1 km farmland squares in place, and a side panel that says it in words.
// Every number comes from the published land-level results (gv_drought_* /
// gv_flood_nowcast_*); nothing is computed or filled in here.
import type { FeatureCollection } from 'geojson'
import Link from 'next/link'
import { ArrowRight, CalendarDays, Info, MapPin, Waves, Wheat, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import LandConditionsMapLazy from '@/components/land/LandConditionsMapLazy'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useRegionGeometry } from '@/hooks/useGeovision'
import { useWheatDistricts, useWheatSquares } from '@/hooks/useLandDrought'
import { useFloodDistricts, useFloodSquares } from '@/hooks/useLandFlood'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import {
  atRiskShare, countByLevel, droughtSquares, floodSquares, fromDrought, fromFlood, headline,
  levelSegments, rankDistricts, type LandDistrictView, type LandHazard,
} from '@/lib/landConditions'
import { LAND_LEVELS, LEVEL_OBSERVED_LOSS_RATE, landLevelColour, landLevelLabel, pct } from '@/lib/landDrought'
import { FLOOD_LEVEL_HIT_RATE } from '@/lib/landFlood'
import type { LandDroughtBase, LandRiskLevel } from '@/services/api/landDroughtApi'
import { apiErrorMessage } from '@/utils/axios'

const HAZARDS: { id: LandHazard; label: string; sub: string; icon: typeof Wheat }[] = [
  { id: 'drought', label: 'Drought', sub: 'Wheat season', icon: Wheat },
  { id: 'flood', label: 'Flood', sub: 'Next 8 days', icon: Waves },
]

function LevelDot({ level, className }: { level: string; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-full', className)} style={{ background: landLevelColour(level) }} />
}

function LevelBar({ d }: { d: LandDistrictView }) {
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-surface-sunken" role="img"
      aria-label={levelSegments(d).map((s) => `${landLevelLabel(s.level)} ${pct(s.share)}`).join(', ')}>
      {levelSegments(d).map((s) => (
        <span key={s.level} style={{ width: `${s.share * 100}%`, background: landLevelColour(s.level), opacity: s.level === 'normal' ? 0.45 : 1 }} />
      ))}
    </div>
  )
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
  const rate = hazard === 'drought' ? LEVEL_OBSERVED_LOSS_RATE : FLOOD_LEVEL_HIT_RATE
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

      <div>
        <div className="mb-1.5 flex items-center justify-between text-caption text-content-muted">
          <span>Farmland by level</span>
          {d.squares ? <span>{d.squares.toLocaleString('en-US')} squares of 1 km</span> : null}
        </div>
        <LevelBar d={d} />
        <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-caption">
          {[...LAND_LEVELS].reverse().map((l) => {
            const share = l === 'normal' ? Math.max(0, 1 - atRiskShare(d)) : d.share[l as Exclude<LandRiskLevel, 'normal'>]
            return (
              <li key={l} className="flex items-center gap-1.5">
                <LevelDot level={l} /> <span className="text-content-muted">{landLevelLabel(l)}</span>
                <span className="ml-auto font-medium tabular-nums">{pct(share, share > 0 && share < 0.01 ? 1 : 0)}</span>
              </li>
            )
          })}
        </ul>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Stat label="Main reason" value={d.level === 'normal' || !d.main_driver ? '—' : d.main_driver} />
        {hazard === 'drought' ? (
          <Stat label="Chance of wheat loss" value={pct(d.p)} />
        ) : (
          <Stat label="Rain forecast" value={d.rain_mm === null || d.rain_mm === undefined ? '—' : `${Math.round(d.rain_mm)} mm`} />
        )}
        {hazard === 'flood' && <Stat label="Under water now" value={pct(d.wet_now ?? null, 1)} />}
        {hazard === 'flood' && <Stat label="Average chance" value={pct(d.p, 1)} />}
      </div>

      <p className="flex gap-1.5 text-caption text-content-subtle">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {hazard === 'drought'
          ? <>Tested on past seasons the model never saw: districts rated {landLevelLabel(d.level).toLowerCase()} really lost their wheat {pct(rate[d.level])} of the time.</>
          : <>Tested on the 2022 floods in districts the model never saw: squares rated {landLevelLabel(d.level).toLowerCase()} were really under water {pct(rate[d.level], rate[d.level] < 0.01 ? 1 : 0)} of the time.</>}
      </p>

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
      <div>
        <h3 className="text-label font-semibold">Districts to watch</h3>
        <p className="text-caption text-content-muted">Click one here or on the map to see its land square by square.</p>
      </div>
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
                <span className="w-20"><LevelBar d={d} /></span>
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
}

export default function LandConditionsHero({ base, regionId = null, detailsHref }: LandConditionsHeroProps) {
  const locked = regionId !== null
  const [hazard, setHazard] = useState<LandHazard>('drought')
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
  const counts = countByLevel(views)
  const selected = selectedId ? byId.get(selectedId) ?? null : null
  const asOf = hazard === 'drought'
    ? (wheat.data?.harvest_year ? `${wheat.data.harvest_year - 1}–${String(wheat.data.harvest_year).slice(2)} wheat season` : null)
    : (flood.data?.issued_on ? `Issued ${formatDay(flood.data.issued_on)}` : null)

  const geojson = locked ? null : ((geometry.data as unknown as FeatureCollection | undefined) ?? null)

  return (
    <section className="gv-enter overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
      {/* Header: title, hazard switch, data date */}
      <div className="flex flex-col gap-4 border-b border-line-subtle bg-gradient-to-r from-accent-soft/70 via-surface to-surface px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <p className="text-micro font-semibold uppercase tracking-[0.2em] text-brand">Land conditions · 1 km farmland</p>
          <h2 className="mt-1 text-xl font-semibold tracking-tight">
            {locked && selected ? `${selected.name}: where the land is at risk` : 'Which land is at risk, district by district'}
          </h2>
          {asOf && (
            <p className="mt-1.5 inline-flex items-center gap-1.5 text-caption text-content-muted">
              <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" /> {asOf}
            </p>
          )}
        </div>
        <div role="tablist" aria-label="Hazard" className="inline-flex rounded-lg border border-line bg-surface p-1 shadow-sm">
          {HAZARDS.map((h) => {
            const on = h.id === hazard
            return (
              <button key={h.id} type="button" role="tab" aria-selected={on} onClick={() => setHazard(h.id)}
                className={cn('flex items-center gap-2 rounded-md px-3.5 py-2 text-left transition',
                  on ? 'bg-brand text-white shadow-sm' : 'text-content-muted hover:bg-surface-sunken hover:text-content')}>
                <h.icon className="h-4 w-4" aria-hidden="true" />
                <span>
                  <span className="block text-label font-semibold leading-tight">{h.label}</span>
                  <span className={cn('block text-micro leading-tight', on ? 'text-white/80' : 'text-content-subtle')}>{h.sub}</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Level counts (country view only) */}
      {!locked && (
        <div className="grid grid-cols-2 gap-px border-b border-line-subtle bg-line-subtle sm:grid-cols-4">
          {[...LAND_LEVELS].reverse().map((l) => (
            <div key={l} className="flex items-center gap-3 bg-surface px-5 py-3">
              <LevelDot level={l} className="h-3.5 w-3.5" />
              <div>
                <div className="text-lg font-semibold tabular-nums leading-tight">{list.isLoading ? '…' : counts[l]}</div>
                <div className="text-caption text-content-subtle">{landLevelLabel(l)} {counts[l] === 1 ? 'district' : 'districts'}</div>
              </div>
            </div>
          ))}
        </div>
      )}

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
            {!selectedId && !locked && <div className="mt-1 text-micro text-content-subtle">Click a district to see its 1 km squares</div>}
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
