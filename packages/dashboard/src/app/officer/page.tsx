// packages/dashboard/src/app/officer/page.tsx
'use client'

// Field officer overview: the assigned district at a glance. Every tile is a
// stored figure with its date; nothing here is computed in the browser.
import Link from 'next/link'
import { Bell, FilePlus2, CloudSun, Gauge, Satellite, Siren, Sprout, Waves } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import DistrictGlance3D from '@/components/officer/DistrictGlance3D'
import LandConditionsHero from '@/components/land/LandConditionsHero'
import { MetricChart } from '@/components/officer/charts'
import { AsOf, DatasetList, HazardTile, NotAssigned, QuickLink, ReportStatus, SectionTitle } from '@/components/officer/parts'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useOfficerOverview } from '@/hooks/useOfficer'
import { CATEGORY_LABEL } from '@/services/api/officerApi'
import { MAX_AGE_DAYS, districtName, formatDate, levelTone } from '@/lib/officer'
import { apiErrorMessage } from '@/utils/axios'

function Overview() {
  const { regionId, select } = useSelectedDistrict()
  const overview = useOfficerOverview()

  if (overview.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (overview.isError)
    return <ErrorState title="Could not load your district" message={apiErrorMessage(overview.error)} onRetry={() => overview.refetch()} />
  const data = overview.data!
  if (!data.assigned) return <NotAssigned />

  const card = data.districts.find((d) => d.region_id === regionId) ?? data.districts[0]
  const h = card.hazards.by_hazard
  const q = `?region=${encodeURIComponent(card.region_id)}`

  return (
    <div className="space-y-6">
      <section className="gv-enter flex flex-col gap-4 rounded border border-line bg-surface p-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-micro font-semibold uppercase tracking-[0.2em] text-content-subtle">Assigned district</p>
          <h2 className="mt-1 text-2xl font-semibold tracking-tight">{districtName(card)}</h2>
          <p className="mt-1 text-caption text-content-muted">
            {card.province ?? 'Province unknown'} · {card.region_id}
            {card.area_km2 ? ` · ${Math.round(card.area_km2).toLocaleString('en-US')} km²` : ''}
          </p>
        </div>
        {/* Field-app sized: the two actions an officer takes most, big
            enough to hit with a thumb, full width on a phone. */}
        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
          <Link href={`/officer/reports${q}&new=1`} className="contents">
            <Button size="lg" className="w-full sm:w-auto"><FilePlus2 className="h-5 w-5" /> New field report</Button>
          </Link>
          <Link href={`/officer/incidents${q}`} className="contents">
            <Button size="lg" variant="secondary" className="w-full sm:w-auto"><Siren className="h-5 w-5" /> Report incident</Button>
          </Link>
        </div>
      </section>

      {/* Land-level drought and flood for this district, square by square. */}
      <LandConditionsHero
        base="officer"
        regionId={card.region_id}
        detailsHref={(id, h) => `/officer/${h}?region=${encodeURIComponent(id)}`}
      />

      {/* What the satellites see: the districts in 3D, and the vegetation
          trend behind the drought and crop scores. */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
        <DistrictGlance3D regionId={card.region_id} onSelect={select} mapHref={`/officer/map${q}`} />
        <MetricChart
          regionId={card.region_id}
          metric="ndvi"
          dataset="mod13q1"
          title="Vegetation health (NDVI, MODIS 16-day)"
          days={730}
          colour="hsl(var(--gv-domain-agriculture))"
        />
      </div>

      <section>
        <SectionTitle action={<QuickLink href={`/officer/map${q}`}>Open risk map</QuickLink>}>Current risk</SectionTitle>
        <div className="gv-stagger grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <HazardTile title="Combined risk" icon={<Gauge className="h-4 w-4" />} hazard={h.multi_hazard} referenceDate={card.hazards.reference_date} />
          <HazardTile title="Drought" icon={<CloudSun className="h-4 w-4" />} hazard={h.drought} referenceDate={card.hazards.reference_date} />
          <HazardTile title="Flood" icon={<Waves className="h-4 w-4" />} hazard={h.flood} referenceDate={card.hazards.reference_date}
            note={h.flood ? undefined : 'Flood is scored only where radar has been processed for this district.'} />
          <HazardTile title="Agricultural stress" icon={<Sprout className="h-4 w-4" />} hazard={h.crop_stress} referenceDate={card.hazards.reference_date} />
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Panel>
          <SectionTitle action={<QuickLink href={`/officer/drought${q}`}>Drought detail</QuickLink>}>AI drought forecast</SectionTitle>
          {card.forecast ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-3">
                <Badge tone={levelTone(card.forecast.class_name)}>{card.forecast.class_name}</Badge>
                <span className="text-sm text-content-muted">
                  expected for {formatDate(card.forecast.prediction_date)} ({card.forecast.horizon_days}-day horizon)
                </span>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <Metric label="Confidence" value={card.forecast.confidence != null ? Math.round(card.forecast.confidence * 100) : null} unit="%" />
                <Metric label="Current class" value={card.forecast.current_class_name ?? null} />
              </div>
              <AsOf date={card.forecast.data_as_of} maxDays={MAX_AGE_DAYS.forecast} prefix="inputs as of" />
              <p className="text-caption text-content-subtle">Satellite-derived model output, not an official warning.</p>
            </div>
          ) : (
            <p className="text-caption text-content-subtle">No forecast is stored for this district: {card.forecast_note ?? 'the daily batch has not produced one.'}</p>
          )}
        </Panel>

        <Panel>
          <SectionTitle>
            <span className="inline-flex items-center gap-2"><Satellite className="h-4 w-4" /> Latest satellite observations</span>
          </SectionTitle>
          <DatasetList datasets={card.datasets} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <SectionTitle action={<QuickLink href={`/officer/alerts${q}`}>All alerts</QuickLink>}>
            <span className="inline-flex items-center gap-2"><Bell className="h-4 w-4" /> Active alerts</span>
          </SectionTitle>
          <div className="grid grid-cols-2 gap-4">
            <Metric label="Open alerts" value={card.alerts.open} />
            <Metric label="Unread" value={card.alerts.unread} />
          </div>
          {card.alerts.open === 0 && (
            <p className="mt-3 text-caption text-content-subtle">
              No open satellite alerts for this district. This is not an all-clear: alerts are raised only when a signal persists with enough confidence.
            </p>
          )}
        </Panel>

        <Panel>
          <SectionTitle action={<QuickLink href={`/officer/reports${q}`}>My reports</QuickLink>}>Recent field reports</SectionTitle>
          {data.recent_reports.length === 0 ? (
            <p className="text-caption text-content-subtle">You have not submitted any reports yet.</p>
          ) : (
            <ul className="divide-y divide-line-subtle">
              {data.recent_reports.map((r) => (
                <li key={r.report_id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate text-label font-medium">{r.title || r.observation}</span>
                    <span className="text-caption text-content-subtle">
                      {CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? 'Report'} · {formatDate(r.reported_at, true)}
                    </span>
                  </span>
                  <ReportStatus status={r.verification_status} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}

export default function OfficerOverviewPage() {
  return (
    <OfficerShell title="Overview">
      <Overview />
    </OfficerShell>
  )
}
