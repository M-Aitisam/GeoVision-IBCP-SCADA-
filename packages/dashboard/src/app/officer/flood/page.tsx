// packages/dashboard/src/app/officer/flood/page.tsx
'use client'

// Flood for the assigned district: the flood hazard level, every mapped
// flood extent with its areas and the paddy-irrigation caveat, the radar
// water-fraction record, and the hazard history.
import Link from 'next/link'
import { Waves } from 'lucide-react'
import LandFloodPanel from '@/components/flood/LandFloodPanel'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HazardHistoryChart, MetricChart } from '@/components/officer/charts'
import { AsOf, HazardTile, NotAssigned, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictDetail } from '@/hooks/useOfficer'
import { MAX_AGE_DAYS, districtName, floodCheckResult, formatDate } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

const km2 = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)} km²`)

function Flood() {
  const { regionId, profile } = useSelectedDistrict()
  const detail = useDistrictDetail(regionId)
  if (profile.isLoading || (regionId && detail.isLoading)) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!regionId) return <NotAssigned />
  if (detail.isError) return <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  const d = detail.data!
  const flood = d.hazards?.hazards.find((h) => h.hazard === 'flood')

  return (
    <div className="space-y-5">
      <p className="text-caption text-content-muted">Flood monitoring for <span className="font-medium text-content">{districtName(d.region)}</span></p>
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <HazardTile
          title="Flood hazard"
          icon={<Waves className="h-4 w-4" />}
          hazard={flood}
          referenceDate={d.hazards?.reference_date ?? null}
          note={flood ? undefined : 'Not scored: no processed radar for this district in the latest cycle. Not an all-clear.'}
        />
        <Panel>
          <SectionTitle action={<Link href={`/officer/map?region=${encodeURIComponent(regionId)}`} className="text-caption font-medium text-brand hover:underline">Show on map</Link>}>
            Mapped flood extent (Sentinel-1 radar)
          </SectionTitle>
          {d.flood.regions.length === 0 ? (
            <p className="text-caption text-content-subtle">
              {d.flood.detail ?? 'No flood extent has been mapped for this district.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <p className="mb-2 text-caption text-content-muted">
                Last radar check: <AsOf date={d.flood.regions[0]?.observation_date} maxDays={MAX_AGE_DAYS.flood} prefix="on" />
              </p>
              <table className="w-full min-w-[34rem] text-caption">
                <thead className="text-left text-content-subtle">
                  <tr>
                    <th className="py-1 font-medium">Observed</th>
                    <th className="font-medium">New inundation</th>
                    <th className="font-medium">On cropland</th>
                    <th className="font-medium">Recurs each season</th>
                    <th className="font-medium">Severity</th>
                  </tr>
                </thead>
                <tbody>
                  {d.flood.regions.map((f) => (
                    <tr key={f.observation_date} className="border-t border-line-subtle">
                      <td className="py-1.5">{formatDate(f.observation_date)}</td>
                      <td className="gv-numeric">{km2(f.inundation_area_km2)}</td>
                      <td className="gv-numeric">{km2(f.inundation_cropland_km2)}</td>
                      <td className="gv-numeric">{km2(f.inundation_seasonal_km2)}</td>
                      <td><Badge tone={floodCheckResult(f).tone}>{floodCheckResult(f).label}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-micro text-content-subtle">
                Water that recurs in the same season in most of the previous five years is likely paddy irrigation, not flooding.
              </p>
            </div>
          )}
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <HazardHistoryChart regionId={regionId} hazard="flood" title="Flood hazard history" />
        <MetricChart regionId={regionId} metric="water_fraction" dataset="sentinel1" title="Radar open-water fraction" days={730} colour="hsl(var(--gv-domain-water))" />
        <MetricChart regionId={regionId} metric="rainfall_mm" title="Daily rainfall (CHIRPS)" unit="mm" colour="hsl(var(--gv-domain-water))" />
      </div>

      <LandFloodPanel regionId={regionId} base="officer" districtName={districtName(d.region)} />
    </div>
  )
}

export default function OfficerFloodPage() {
  return (
    <OfficerShell title="Flood Monitoring">
      <Flood />
    </OfficerShell>
  )
}
