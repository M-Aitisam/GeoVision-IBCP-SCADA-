// packages/dashboard/src/app/officer/agriculture/page.tsx
'use client'

// Agricultural stress for the assigned district: the crop-stress score and the
// vegetation, rainfall and temperature anomalies behind it, plus the stored
// vegetation records. Values come from the analytics cycle and the satellite
// observations table; a missing input is named, never filled in.
import { Sprout, Thermometer } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { MetricChart } from '@/components/officer/charts'
import { ContributorList } from '@/components/officer/insights'
import { DatasetList, HazardTile, NotAssigned, SectionTitle } from '@/components/officer/parts'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictDetail } from '@/hooks/useOfficer'
import { districtName } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

/** Inputs relevant to crop condition, in the order they are listed. */
const AGRI_DATASETS = ['mod13q1', 'sentinel2', 'chirps', 'mod11a2']

function Agriculture() {
  const { regionId, profile } = useSelectedDistrict()
  const detail = useDistrictDetail(regionId)
  if (profile.isLoading || (regionId && detail.isLoading)) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!regionId) return <NotAssigned />
  if (detail.isError) return <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
  const d = detail.data!
  const crop = d.hazards?.hazards.find((h) => h.hazard === 'crop_stress')
  const heat = d.hazards?.hazards.find((h) => h.hazard === 'heat_stress')
  const datasets = d.datasets.filter((x) => AGRI_DATASETS.includes(x.dataset))

  return (
    <div className="space-y-5">
      <p className="text-caption text-content-muted">
        Agricultural monitoring for <span className="font-medium text-content">{districtName(d.region)}</span>
      </p>
      <div className="gv-stagger grid gap-3 md:grid-cols-2">
        <HazardTile
          title="Crop stress"
          icon={<Sprout className="h-4 w-4" />}
          hazard={crop}
          referenceDate={d.hazards?.reference_date ?? null}
        />
        <HazardTile
          title="Heat stress on crops"
          icon={<Thermometer className="h-4 w-4" />}
          hazard={heat}
          referenceDate={d.hazards?.reference_date ?? null}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle>What drives the crop-stress score</SectionTitle>
          <ContributorList
            items={crop?.contributors}
            empty={crop?.reason ?? 'No contributor breakdown is stored for this cycle.'}
          />
          <p className="mt-3 text-caption text-content-subtle">
            Each input is compared with this district&apos;s own seasonal normal for the same month.
          </p>
        </Panel>
        <Panel>
          <SectionTitle>Vegetation and climate inputs</SectionTitle>
          <DatasetList datasets={datasets} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <MetricChart regionId={regionId} metric="ndvi" dataset="mod13q1" title="Vegetation NDVI (MODIS, 16-day)" days={730} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="evi" dataset="mod13q1" title="Enhanced vegetation index EVI (MODIS)" days={730} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="ndvi" dataset="sentinel2" title="Vegetation NDVI (Sentinel-2)" days={1095} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="lst_day_c" title="Daytime land surface temperature" unit="°C" colour="hsl(var(--gv-domain-disaster))" />
      </div>
    </div>
  )
}

export default function OfficerAgriculturePage() {
  return (
    <OfficerShell title="Agricultural Stress">
      <Agriculture />
    </OfficerShell>
  )
}
