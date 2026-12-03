// packages/dashboard/src/app/officer/drought/page.tsx
'use client'

// Drought for the assigned district: the current drought hazard and what is
// driving it, the 7-day AI forecast with its class probabilities, and the
// vegetation, rainfall and temperature records behind both.
import { CloudSun } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HazardHistoryChart, MetricChart } from '@/components/officer/charts'
import { AsOf, HazardTile, NotAssigned, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictDetail } from '@/hooks/useOfficer'
import { MAX_AGE_DAYS, districtName, formatDate, levelTone } from '@/lib/officer'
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
  const probs = d.forecast?.probabilities ?? null

  return (
    <div className="space-y-5">
      <p className="text-caption text-content-muted">Drought monitoring for <span className="font-medium text-content">{districtName(d.region)}</span></p>
      <div className="gv-stagger grid gap-3 md:grid-cols-2">
        <HazardTile title="Drought hazard" icon={<CloudSun className="h-4 w-4" />} hazard={drought} referenceDate={d.hazards?.reference_date ?? null} />
        <HazardTile title="Agricultural stress" icon={<CloudSun className="h-4 w-4" />} hazard={crop} referenceDate={d.hazards?.reference_date ?? null} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle>What drives the drought score</SectionTitle>
          {drought?.contributors?.length ? (
            <ul className="space-y-2">
              {drought.contributors.map((c, i) => (
                <li key={i} className="flex items-center justify-between gap-3 text-caption">
                  <span>
                    {c.label ?? c.name ?? 'input'}
                    {c.detail && <span className="block text-content-subtle">{c.detail}</span>}
                  </span>
                  <span className="gv-numeric text-content-muted">{c.contribution != null ? `${c.contribution > 0 ? '+' : ''}${c.contribution.toFixed(1)}` : 'not available'}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-caption text-content-subtle">No contributor breakdown is stored for this cycle.</p>
          )}
        </Panel>

        <Panel>
          <SectionTitle>7-day AI forecast</SectionTitle>
          {d.forecast ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={levelTone(d.forecast.class_name)}>{d.forecast.class_name}</Badge>
                <span className="text-sm text-content-muted">expected for {formatDate(d.forecast.prediction_date)}</span>
              </div>
              {probs && (
                <ul className="space-y-1.5">
                  {Object.entries(probs).map(([cls, p]) => (
                    <li key={cls} className="grid grid-cols-[6rem_1fr_3rem] items-center gap-2 text-caption">
                      <span>{cls}</span>
                      <span className="h-1.5 overflow-hidden rounded-full bg-surface-sunken">
                        <span className="block h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${Math.round((p ?? 0) * 100)}%` }} />
                      </span>
                      <span className="gv-numeric text-right">{Math.round((p ?? 0) * 100)}%</span>
                    </li>
                  ))}
                </ul>
              )}
              <AsOf date={d.forecast.data_as_of} maxDays={MAX_AGE_DAYS.forecast} prefix="inputs as of" />
              <p className="text-caption text-content-subtle">Model output from satellite inputs; not an official warning.</p>
            </div>
          ) : (
            <p className="text-caption text-content-subtle">No stored forecast: {d.forecast_note ?? 'none produced yet.'}</p>
          )}
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <HazardHistoryChart regionId={regionId} hazard="drought" title="Drought hazard history" />
        <MetricChart regionId={regionId} metric="ndvi" dataset="mod13q1" title="Vegetation NDVI (MODIS)" days={730} colour="hsl(var(--gv-domain-agriculture))" />
        <MetricChart regionId={regionId} metric="rainfall_mm" title="Daily rainfall (CHIRPS)" unit="mm" colour="hsl(var(--gv-domain-water))" />
        <MetricChart regionId={regionId} metric="lst_day_c" title="Daytime land surface temperature" unit="°C" colour="hsl(var(--gv-domain-disaster))" />
      </div>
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
