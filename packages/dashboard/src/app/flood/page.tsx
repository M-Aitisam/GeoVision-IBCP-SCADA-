// packages/dashboard/src/app/flood/page.tsx
'use client'

import Link from 'next/link'
import { Droplets, Satellite } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import BuildingDamageSummary from '@/components/geovision/BuildingDamageSummary'
import { Panel, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useFloodExtent } from '@/hooks/useGeovision'
import { formatDay } from '@/lib/dateRange'
import type { FloodExtentRegion } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'

const area = (v: number | null | undefined) =>
  v === null || v === undefined ? '–' : v.toLocaleString(undefined, { maximumFractionDigits: 1 })

const STATUS_TEXT: Record<string, string> = {
  no_pre_reference: 'No pre-flood pass',
  no_during_scenes: 'No pass in window',
}

/** Module 9.3 — the latest Sentinel-1 change detection per district. */
function SatelliteFloodPanel() {
  const extent = useFloodExtent()
  const rows: FloodExtentRegion[] = [...(extent.data?.regions ?? [])].sort(
    (a, b) => (b.inundation_area_km2 ?? -1) - (a.inundation_area_km2 ?? -1)
  )

  return (
    <Panel flush>
      <PanelHeader
        title="Satellite flood detection"
        subtitle="Sentinel-1 SAR · new inundation = water during the event that was dry in the pre-flood reference (VV below −15 dB on flat ground)"
      />
      {extent.isLoading ? (
        <PanelLoading rows={4} />
      ) : extent.isError ? (
        <ErrorState message={apiErrorMessage(extent.error)} onRetry={() => extent.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<Satellite className="h-8 w-8" aria-hidden="true" />}
          title="No flood extent has been computed"
          description={
            <>
              Change detection runs nightly for districts the flood engine flags or, until it has a
              Sentinel-1 baseline, districts with heavy recent CHIRPS rainfall; operators can also name
              districts (GEE daily ingestion workflow, mode <code>flood-extent</code>). Nothing is shown
              until it has run, rather than sample polygons.
            </>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-caption">
            <thead className="border-b border-line text-micro uppercase tracking-wider text-content-subtle">
              <tr>
                <th scope="col" className="px-4 py-2 font-semibold">District</th>
                <th scope="col" className="px-4 py-2 font-semibold">Observed to</th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">New inundation km²</th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">Permanent water km²</th>
                <th scope="col" className="px-4 py-2 text-right font-semibold">On low-lying ground</th>
                <th
                  scope="col"
                  className="px-4 py-2 text-right font-semibold"
                  title="Share of new water on ESA WorldCover cropland. In June–August, paddy irrigation can look like flooding to radar."
                >
                  On cropland
                </th>
                <th
                  scope="col"
                  className="px-4 py-2 text-right font-semibold"
                  title="Share of new water that Sentinel-1 also saw in the same weeks of most of the previous five years, as seasonal paddy or irrigation does. Reported beside the flood, never subtracted from it."
                >
                  Recurs each season
                </th>
                <th scope="col" className="px-4 py-2 font-semibold">Severity</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((r) => {
                const share =
                  r.inundation_area_km2 && r.inundation_low_lying_km2 != null
                    ? `${Math.round((r.inundation_low_lying_km2 / r.inundation_area_km2) * 100)}%`
                    : '–'
                const cropShare =
                  r.inundation_area_km2 && r.inundation_cropland_km2 != null
                    ? `${Math.round((r.inundation_cropland_km2 / r.inundation_area_km2) * 100)}%`
                    : '–'
                const seasonalShare =
                  r.inundation_area_km2 && r.inundation_seasonal_km2 != null
                    ? `${Math.round((r.inundation_seasonal_km2 / r.inundation_area_km2) * 100)}%`
                    : '–'
                const unassessable = r.status && r.status !== 'ok'
                return (
                  <tr key={`${r.region_id}:${r.observation_date}`}>
                    <td className="px-4 py-2">
                      <span className="font-medium text-content">{r.district ?? r.name ?? r.region_id}</span>
                      {r.province && <span className="block text-micro text-content-subtle">{r.province}</span>}
                    </td>
                    <td className="px-4 py-2 text-content-muted">{formatDay(r.observation_date)}</td>
                    {unassessable ? (
                      <td colSpan={5} className="px-4 py-2 text-content-subtle">
                        Not assessable: {STATUS_TEXT[r.status as string] ?? r.status}
                      </td>
                    ) : (
                      <>
                        <td className="gv-numeric px-4 py-2 text-right text-content">{area(r.inundation_area_km2)}</td>
                        <td className="gv-numeric px-4 py-2 text-right text-content-muted">{area(r.permanent_water_area_km2)}</td>
                        <td className="gv-numeric px-4 py-2 text-right text-content-muted">{share}</td>
                        <td className="gv-numeric px-4 py-2 text-right text-content-muted">{cropShare}</td>
                        <td className="gv-numeric px-4 py-2 text-right text-content-muted">{seasonalShare}</td>
                      </>
                    )}
                    <td className="px-4 py-2">
                      {r.severity ? <SeverityBadge level={r.severity} /> : <span className="text-content-subtle">–</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="border-t border-line-subtle px-4 py-2 text-micro text-content-subtle">
            Low-lying ground (SRTM) is context, not flood evidence. &ldquo;Recurs each season&rdquo; is
            water also seen in the same weeks of earlier years (likely paddy or irrigation); it is shown,
            not subtracted.{' '}
            <Link href="/geovision#map" className="font-medium text-brand hover:underline">
              View extents on the district map
            </Link>{' '}
            (Flood layer).
          </p>
        </div>
      )}
    </Panel>
  )
}

function FloodContent() {
  return (
    <AppShell title="Flood SCADA">
      <PageBody width="narrow">
        <div className="space-y-4">
          <SatelliteFloodPanel />
          {/* Flood event → affected area → building damage (Module 9.5). */}
          <BuildingDamageSummary />
          <Panel flush>
            <PanelHeader
              title="Barrage gate control"
              subtitle="Automated flood diversion and telemetry"
            />
            {/* Says what is missing and where the working capability lives,
                rather than a bare "coming soon" with no next step. */}
            <EmptyState
              icon={<Droplets className="h-8 w-8" aria-hidden="true" />}
              title="SCADA telemetry is not yet connected"
              description={
                <>
                  This surface will carry live barrage gate state and water level
                  telemetry. No SCADA endpoint is configured, so there is nothing to
                  display. It is deliberately blank rather than filled with sample readings.
                  Satellite-derived flood conditions are already available in the{' '}
                  <Link href="/geovision" className="font-medium text-brand hover:underline">
                    GIS command centre
                  </Link>
                  .
                </>
              }
            />
          </Panel>
        </div>
      </PageBody>
    </AppShell>
  )
}

export default function FloodPage() {
  return (
    <ProtectedRoute>
      <FloodContent />
    </ProtectedRoute>
  )
}
