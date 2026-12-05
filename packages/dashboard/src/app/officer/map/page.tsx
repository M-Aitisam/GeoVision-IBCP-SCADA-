// packages/dashboard/src/app/officer/map/page.tsx
'use client'

// Risk map of the officer's districts, on the same Leaflet map component the
// national GIS view uses. Boundaries, hazard levels and flood polygons all come
// from Supabase through /officer/map. The header says how old the figures are;
// it is called "live" nowhere, because the inputs are periodic satellite
// products, and is marked outdated when the newest analytics cycle is.
import type { FeatureCollection } from 'geojson'
import { useMemo, useState } from 'react'
import { AlertTriangle, Layers } from 'lucide-react'
import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import type { MapOverlay } from '@/components/map/ChoroplethMap'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import Link from 'next/link'
import { HAZARD_NAME } from '@/components/officer/insights'
import { AsOf, NotAssigned, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useOfficerMap } from '@/hooks/useOfficer'
import Button from '@/components/ui/Button'
import { cn } from '@/lib/cn'
import { MAX_AGE_DAYS, floodCheckResult, formatDate, freshness, levelLabel, levelTone } from '@/lib/officer'
import { STEP_COLOURS, severityColour } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'

const LAYERS = [
  { key: 'multi_hazard', label: 'Combined risk' },
  { key: 'drought', label: 'Drought' },
  { key: 'flood', label: 'Flood' },
  { key: 'crop_stress', label: 'Agricultural stress' },
] as const
type LayerKey = (typeof LAYERS)[number]['key']

const LEGEND = [
  { label: 'Normal / low', colour: STEP_COLOURS[0] },
  { label: 'Watch / medium', colour: STEP_COLOURS[1] },
  { label: 'Moderate', colour: STEP_COLOURS[2] },
  { label: 'Severe / high', colour: STEP_COLOURS[3] },
  { label: 'Extreme / critical', colour: STEP_COLOURS[4] },
  { label: 'Not assessed', colour: STEP_COLOURS.unknown },
]

function RiskMap() {
  const { regionId, select, profile } = useSelectedDistrict()
  const map = useOfficerMap()
  const [layer, setLayer] = useState<LayerKey>('multi_hazard')
  const [showFlood, setShowFlood] = useState(true)

  const overlay = useMemo<MapOverlay | null>(() => {
    if (!map.data || !showFlood || map.data.flood.features.length === 0) return null
    return {
      geojson: map.data.flood as unknown as FeatureCollection,
      key: `flood:${map.data.flood.features.length}`,
      colour: '#2563eb',
    }
  }, [map.data, showFlood])

  if (profile.isLoading || map.isLoading) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!profile.data?.assigned) return <NotAssigned />
  if (map.isError) return <ErrorState message={apiErrorMessage(map.error)} onRetry={() => map.refetch()} />
  const data = map.data!

  const cycle = Object.values(data.hazards)
    .map((h) => h.reference_date)
    .filter(Boolean)
    .sort()
    .pop() ?? null
  const age = freshness(cycle, MAX_AGE_DAYS.hazards)
  const levelOf = (id: string) => data.hazards[id]?.by_hazard[layer]?.level ?? null

  return (
    <div className="space-y-4">
      <div
        className={cn(
          'flex flex-wrap items-center gap-3 rounded border px-4 py-2.5 text-caption',
          age.stale ? 'border-sev-watch/40 bg-sev-watch-soft text-content' : 'border-line bg-surface text-content-muted'
        )}
        role="status"
      >
        {age.stale && <AlertTriangle className="h-4 w-4 text-sev-watch" aria-hidden="true" />}
        <span>
          {cycle
            ? age.stale
              ? `Not current: the newest analytics cycle is from ${formatDate(cycle)} (${age.label}). Colours show that cycle, not today.`
              : `Risk levels from the analytics cycle of ${formatDate(cycle)} (${age.label}).`
            : 'No analytics cycle has scored these districts yet; every district is shown as not assessed.'}
        </span>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Panel flush className="relative">
          <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
            <Layers className="h-4 w-4 text-content-subtle" aria-hidden="true" />
            <div role="radiogroup" aria-label="Map layer" className="flex flex-wrap gap-1">
              {LAYERS.map((l) => (
                <button
                  key={l.key}
                  role="radio"
                  aria-checked={layer === l.key}
                  onClick={() => setLayer(l.key)}
                  className={cn(
                    'gv-press rounded-sm px-2.5 py-1 text-caption font-medium',
                    layer === l.key ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content'
                  )}
                >
                  {l.label}
                </button>
              ))}
            </div>
            <label className="ml-auto flex items-center gap-2 text-caption text-content-muted">
              <input type="checkbox" checked={showFlood} onChange={(e) => setShowFlood(e.target.checked)} />
              Flood extent ({data.flood.features.length} polygons)
            </label>
          </div>
          <div className="h-[60vh] min-h-[360px]">
            {data.boundaries.features.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="max-w-md text-caption text-content-subtle">
                  District boundaries are unavailable{data.boundary_note ? `: ${data.boundary_note}` : '.'}
                </p>
                <Button variant="secondary" size="sm" onClick={() => map.refetch()} disabled={map.isFetching}>
                  {map.isFetching ? 'Loading…' : 'Reload map'}
                </Button>
              </div>
            ) : (
              <ChoroplethMapLazy
                geojson={data.boundaries as unknown as FeatureCollection}
                colourFor={(id) => (levelOf(id) ? severityColour(levelOf(id)) : null)}
                labelFor={(p) => `${p.district ?? p.name ?? p.region_id}: ${levelLabel(levelOf(p.region_id))}`}
                selectedId={regionId}
                onSelect={(id) => id && select(id)}
                styleKey={layer}
                ariaLabel="Risk map of your assigned districts"
                overlay={overlay}
              />
            )}
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line-subtle px-3 py-2" aria-label="Legend">
            {LEGEND.map((item) => (
              <span key={item.label} className="inline-flex items-center gap-1.5 text-micro text-content-muted">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.colour }} aria-hidden="true" />
                {item.label}
              </span>
            ))}
            {overlay && (
              <span className="inline-flex items-center gap-1.5 text-micro text-content-muted">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#2563eb]" aria-hidden="true" /> New inundation (Sentinel-1)
              </span>
            )}
          </div>
        </Panel>

        <div className="space-y-4">
          {regionId && data.hazards[regionId] && (
            <Panel className="gv-panel-right" aria-live="polite">
              <SectionTitle action={<Link href={`/officer/district?region=${encodeURIComponent(regionId)}`} className="text-caption font-medium text-brand hover:underline">District page</Link>}>
                {(data.boundaries.features.find((f) => f.properties.region_id === regionId)?.properties.district as string) ?? regionId}
              </SectionTitle>
              <ul className="divide-y divide-line-subtle">
                {['multi_hazard', 'drought', 'flood', 'crop_stress', 'heat_stress'].map((k) => {
                  const h = data.hazards[regionId].by_hazard[k]
                  return (
                    <li key={k} className="py-1.5">
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-label">{HAZARD_NAME[k]}</span>
                        <span className="flex items-center gap-2">
                          <span className="gv-numeric text-caption">{h?.score == null ? '—' : Math.round(h.score)}</span>
                          <Badge tone={levelTone(h?.level)}>{levelLabel(h?.level)}</Badge>
                        </span>
                      </span>
                      {h?.reason && <span className="block text-micro text-content-subtle">{h.reason}</span>}
                    </li>
                  )
                })}
              </ul>
              <div className="mt-2"><AsOf date={data.hazards[regionId].reference_date} maxDays={MAX_AGE_DAYS.hazards} prefix="cycle" /></div>
            </Panel>
          )}

          <Panel className="gv-panel-right">
            <SectionTitle>Districts</SectionTitle>
            <ul className="space-y-2">
              {data.region_ids.map((id) => {
                const h = data.hazards[id]
                const name = (data.boundaries.features.find((f) => f.properties.region_id === id)?.properties.district as string) ?? id
                return (
                  <li key={id}>
                    <button
                      onClick={() => select(id)}
                      className={cn(
                        'w-full rounded border px-3 py-2 text-left transition-colors duration-gv',
                        id === regionId ? 'border-brand bg-brand/5' : 'border-line hover:bg-surface-sunken'
                      )}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-label font-medium">{name}</span>
                        <Badge tone={levelTone(h?.by_hazard[layer]?.level)}>{levelLabel(h?.by_hazard[layer]?.level)}</Badge>
                      </span>
                      <AsOf date={h?.reference_date} maxDays={MAX_AGE_DAYS.hazards} prefix="cycle" />
                    </button>
                  </li>
                )
              })}
            </ul>
          </Panel>

          <Panel className="gv-panel-right">
            <SectionTitle>Open alerts</SectionTitle>
            {data.alerts.length === 0 ? (
              <p className="text-caption text-content-subtle">No open alerts for your districts.</p>
            ) : (
              <ul className="space-y-2">
                {data.alerts.map((a) => (
                  <li key={a.alert_id} className="rounded border border-line px-3 py-2">
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-label font-medium">{a.hazard.replace('_', ' ')}</span>
                      <Badge tone={levelTone(a.severity)}>{a.severity}</Badge>
                    </span>
                    <span className="text-caption text-content-subtle">{a.district ?? a.region_id} · {formatDate(a.reference_date)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          {data.flood_regions.length > 0 && (
            <Panel>
              <SectionTitle>Radar flood checks</SectionTitle>
              <ul className="space-y-1 text-caption">
                {data.flood_regions.map((f) => (
                  <li key={`${f.region_id}:${f.observation_date}`} className="flex justify-between gap-2">
                    <span>{formatDate(f.observation_date)}</span>
                    <span className="flex items-center gap-2">
                      <span className="gv-numeric">{f.inundation_area_km2 != null ? `${f.inundation_area_km2.toFixed(1)} km²` : '—'}</span>
                      <Badge tone={floodCheckResult(f).tone}>{floodCheckResult(f).label}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-micro text-content-subtle">On cropland in June–August, paddy irrigation can look like flooding to radar.</p>
            </Panel>
          )}
        </div>
      </div>
    </div>
  )
}

export default function OfficerMapPage() {
  return (
    <OfficerShell title="Risk Map">
      <RiskMap />
    </OfficerShell>
  )
}
