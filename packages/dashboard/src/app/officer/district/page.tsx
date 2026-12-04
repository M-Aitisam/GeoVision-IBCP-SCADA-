// packages/dashboard/src/app/officer/district/page.tsx
'use client'

// Everything stored about the assigned district, newest first, each with its date.
import { Gauge } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HazardHistoryChart, MetricChart } from '@/components/officer/charts'
import { CombinedRiskPanel, ForecastPanel } from '@/components/officer/insights'
import { DatasetList, NotAssigned, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictDetail } from '@/hooks/useOfficer'
import { districtName, floodCheckResult, formatDate } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

function District() {
  const { regionId, profile } = useSelectedDistrict()
  const detail = useDistrictDetail(regionId)

  if (profile.isLoading || (regionId && detail.isLoading)) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!regionId) return <NotAssigned />
  if (detail.isError) return <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  const d = detail.data!
  const r = d.region
  const hazards = d.hazards?.hazards ?? []

  return (
    <div className="space-y-5">
      <section className="gv-enter grid gap-4 rounded border border-line bg-surface p-5 md:grid-cols-[minmax(0,1fr)_auto]">
        <div>
          <p className="text-micro font-semibold uppercase tracking-[0.2em] text-content-subtle">District</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">{districtName(r)}</h2>
          <p className="mt-1 text-caption text-content-muted">{r.province ?? 'Province unknown'} · GAUL code {r.region_id}</p>
        </div>
        <dl className="gv-stagger grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">
          <Metric label="Area" value={r.area_km2 != null ? Math.round(r.area_km2) : null} unit="km²" />
          <Metric label="Centroid lat" value={r.centroid_lat != null ? Number(r.centroid_lat.toFixed(3)) : null} unit="°N" />
          <Metric label="Centroid lon" value={r.centroid_lon != null ? Number(r.centroid_lon.toFixed(3)) : null} unit="°E" />
        </dl>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle>
            <span className="inline-flex items-center gap-2"><Gauge className="h-4 w-4" /> Combined risk assessment</span>
          </SectionTitle>
          <CombinedRiskPanel hazards={hazards} referenceDate={d.hazards?.reference_date} />
        </Panel>

        <Panel>
          <SectionTitle>Latest satellite observations</SectionTitle>
          <DatasetList datasets={d.datasets} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle>7-day AI drought forecast</SectionTitle>
          <ForecastPanel forecast={d.forecast} note={d.forecast_note} history={d.forecast_history} />
        </Panel>

        <Panel>
          <SectionTitle>Flood monitoring</SectionTitle>
          {d.flood.regions.length === 0 ? (
            <p className="text-caption text-content-subtle">
              No flood extent has been mapped for this district. Radar change detection runs for districts flagged by the flood hazard score.
            </p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {d.flood.regions.slice(0, 5).map((f) => (
                <li key={f.observation_date} className="flex items-center justify-between gap-3 py-2 text-caption">
                  <span>{formatDate(f.observation_date)}</span>
                  <span className="gv-numeric">{f.inundation_area_km2 != null ? `${f.inundation_area_km2.toFixed(1)} km² new water` : '—'}</span>
                  <Badge tone={floodCheckResult(f).tone}>{floodCheckResult(f).label}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <h2 className="pt-2 text-label font-semibold uppercase tracking-wider text-content-muted">Historical charts</h2>
      <div className="grid gap-4 lg:grid-cols-2">
        <HazardHistoryChart regionId={regionId} hazard="drought" title="Drought hazard score (weekly cycles)" />
        <HazardHistoryChart regionId={regionId} hazard="multi_hazard" title="Combined risk score (weekly cycles)" />
        <MetricChart regionId={regionId} metric="ndvi" dataset="mod13q1" title="Vegetation NDVI (MODIS)" days={730} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="rainfall_mm" title="Daily rainfall (CHIRPS)" unit="mm" days={365} colour="hsl(var(--gv-domain-water))" />
      </div>
    </div>
  )
}

export default function OfficerDistrictPage() {
  return (
    <OfficerShell title="My District">
      <District />
    </OfficerShell>
  )
}
