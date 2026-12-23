// packages/dashboard/src/app/officer/drought/page.tsx
'use client'

// Drought for the assigned district: the current drought hazard and what is
// driving it, the 7-day AI forecast with its class probabilities, and the
// vegetation, rainfall and temperature records behind both.
import { CloudSun } from 'lucide-react'
import LandDroughtPanel from '@/components/drought/LandDroughtPanel'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HazardHistoryChart, MetricChart } from '@/components/officer/charts'
import { ContributorList, ForecastPanel } from '@/components/officer/insights'
import { AsOf, HazardTile, NotAssigned, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictDetail } from '@/hooks/useOfficer'
import { MAX_AGE_DAYS, districtName, levelLabel, levelTone } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

function Drought() {
  const { regionId, profile } = useSelectedDistrict()
  const detail = useDistrictDetail(regionId)
  if (profile.isLoading || (regionId && detail.isLoading)) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!regionId) return <NotAssigned />
  if (detail.isError) return <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  const d = detail.data!
  const drought = d.hazards?.hazards.find((h) => h.hazard === 'drought')
  const crop = d.hazards?.hazards.find((h) => h.hazard === 'crop_stress')

  return (
    <div className="space-y-5">
      <p className="text-caption text-content-muted">Drought monitoring for <span className="font-medium text-content">{districtName(d.region)}</span></p>
      <div className="gv-stagger grid gap-3 md:grid-cols-2">
        <HazardTile title="Drought hazard" icon={<CloudSun className="h-4 w-4" />} hazard={drought} referenceDate={d.hazards?.reference_date ?? null} />
        <HazardTile title="Agricultural stress" icon={<CloudSun className="h-4 w-4" />} hazard={crop} referenceDate={d.hazards?.reference_date ?? null} />
      </div>

      <Panel>
        <SectionTitle>Weekly drought index (rainfall SPI, vegetation and temperature)</SectionTitle>
        {d.drought_score ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="gv-numeric text-3xl font-semibold">
              {Math.round(d.drought_score.drought_score)}
              <span className="ml-1 text-sm font-normal text-content-subtle">/ 100</span>
            </span>
            <Badge tone={levelTone(d.drought_score.severity)}>{levelLabel(d.drought_score.severity)}</Badge>
            <AsOf date={d.drought_score.score_date} maxDays={MAX_AGE_DAYS.hazards} prefix="week ending" />
          </div>
        ) : (
          <p className="text-caption text-content-subtle">{d.drought_score_note ?? 'No weekly drought index is stored for this district.'}</p>
        )}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle>What drives the drought score</SectionTitle>
          <ContributorList items={drought?.contributors} empty={drought?.reason ?? 'No contributor breakdown is stored for this cycle.'} />
        </Panel>

        <Panel>
          <SectionTitle>7-day AI forecast</SectionTitle>
          <ForecastPanel forecast={d.forecast} note={d.forecast_note} history={d.forecast_history} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <HazardHistoryChart regionId={regionId} hazard="drought" title="Drought hazard history" />
        <MetricChart regionId={regionId} metric="ndvi" dataset="mod13q1" title="Vegetation NDVI (MODIS)" days={730} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="rainfall_mm" title="Daily rainfall (CHIRPS)" unit="mm" colour="hsl(var(--gv-domain-water))" />
        <MetricChart regionId={regionId} metric="lst_day_c" title="Daytime land surface temperature" unit="°C" colour="hsl(var(--gv-domain-disaster))" />
      </div>

      <LandDroughtPanel regionId={regionId} base="officer" districtName={districtName(d.region)} />
    </div>
  )
}

export default function OfficerDroughtPage() {
  return (
    <OfficerShell title="Drought Monitoring">
      <Drought />
    </OfficerShell>
  )
}
