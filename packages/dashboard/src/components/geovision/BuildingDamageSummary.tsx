// packages/dashboard/src/components/geovision/BuildingDamageSummary.tsx
'use client'

// Module 9.5 — building damage summary: totals over each district's latest
// assessment and the district breakdown. Counts are summed, never averaged;
// with no assessment it says so instead of showing zeros.
import Link from 'next/link'
import { Building2 } from 'lucide-react'

import { Panel, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useBuildingDamageSummary } from '@/hooks/useGeovision'
import { formatDay } from '@/lib/dateRange'
import { CLASS_COLOUR } from '@/services/api/buildingDamageApi'
import { apiErrorMessage } from '@/utils/axios'

const n = (v: number | null | undefined) => (v === null || v === undefined ? '–' : v.toLocaleString())
const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${v.toFixed(1)}%`)

function Kpi({ label, value, colour, hint }: { label: string; value: string; colour?: string; hint?: string }) {
  return (
    <div className="bg-surface p-4">
      <div className="flex items-center gap-1.5 text-micro font-semibold uppercase tracking-wider text-content-subtle">
        {colour && <span aria-hidden="true" className="h-2 w-2 rounded-sm" style={{ background: colour }} />}
        {label}
      </div>
      <div className="gv-numeric mt-1 text-xl font-semibold text-content">{value}</div>
      {hint && <div className="mt-0.5 text-micro text-content-subtle">{hint}</div>}
    </div>
  )
}

export default function BuildingDamageSummary({ province }: { province?: string }) {
  const summary = useBuildingDamageSummary(province ? { province } : {})
  const t = summary.data?.totals

  return (
    <Panel flush>
      <PanelHeader
        title="Building damage"
        subtitle="Module 9.5 · per-building Sentinel-1 backscatter change, pre vs post flood (>50% destroyed, 25–50% partial, <25% safe)"
      />
      {summary.isLoading ? (
        <>
          <p className="px-4 pt-3 text-caption text-content-muted">Processing building damage assessment...</p>
          <PanelLoading rows={4} />
        </>
      ) : summary.isError ? (
        <ErrorState
          title="Damage assessment could not be completed."
          message={apiErrorMessage(summary.error)}
          onRetry={() => summary.refetch()}
        />
      ) : !t ? (
        <EmptyState
          icon={<Building2 className="h-8 w-8" aria-hidden="true" />}
          title="No building damage assessment is available for this event."
          description={
            <>
              Assessments run on a district&apos;s flood extent once post-flood Sentinel-1 passes exist
              (operators: GEE daily ingestion workflow, mode <code>building-damage</code>).
            </>
          }
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-px border-b border-line bg-line sm:grid-cols-4 lg:grid-cols-7">
            <Kpi label="Assessed" value={n(t.assessed)} hint={`of ${n(t.total_buildings)} footprints`} />
            <Kpi label="Destroyed" value={n(t.destroyed)} colour={CLASS_COLOUR.DESTROYED} hint={pct(t.destroyed_share_pct)} />
            <Kpi label="Partial" value={n(t.partial)} colour={CLASS_COLOUR.PARTIAL} hint={pct(t.partial_share_pct)} />
            <Kpi label="Safe" value={n(t.safe)} colour={CLASS_COLOUR.SAFE} />
            <Kpi label="Insufficient data" value={n(t.insufficient_data)} colour={CLASS_COLOUR.INSUFFICIENT_DATA} hint="not counted as safe" />
            <Kpi label="Damage density" value={pct(t.damage_density_pct)} hint="damaged / assessed" />
            <Kpi
              label="Affected population"
              value={summary.data?.affected_population != null ? n(summary.data.affected_population) : '—'}
              hint={summary.data?.affected_population != null ? undefined : summary.data?.population_status}
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-caption">
              <thead className="border-b border-line text-micro uppercase tracking-wider text-content-subtle">
                <tr>
                  <th scope="col" className="px-4 py-2 font-semibold">District</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Assessed</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Destroyed</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Partial</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Safe</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Insufficient</th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">Damage density</th>
                  <th scope="col" className="px-4 py-2 font-semibold">Post-flood to</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line-subtle">
                {summary.data!.districts.map((d) => (
                  <tr key={d.assessment_id}>
                    <td className="px-4 py-2">
                      <span className="font-medium text-content">{d.district ?? d.region_id}</span>
                      <span className="block text-micro text-content-subtle">
                        {d.province}
                        {d.status === 'partial' ? ' · capped run' : ''}
                      </span>
                    </td>
                    <td className="gv-numeric px-4 py-2 text-right">{n(d.assessed)}</td>
                    <td className="gv-numeric px-4 py-2 text-right">{n(d.destroyed)}</td>
                    <td className="gv-numeric px-4 py-2 text-right">{n(d.partial)}</td>
                    <td className="gv-numeric px-4 py-2 text-right">{n(d.safe)}</td>
                    <td className="gv-numeric px-4 py-2 text-right text-content-subtle">{n(d.insufficient_data)}</td>
                    <td className="gv-numeric px-4 py-2 text-right font-medium">{pct(d.damage_density_pct)}</td>
                    <td className="px-4 py-2 text-content-muted">{d.post_window_end ? formatDay(d.post_window_end) : '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-line-subtle px-4 py-2 text-micro text-content-subtle">
              {summary.data?.tehsil_note}{' '}
              <Link href="/geovision#map" className="font-medium text-brand hover:underline">
                View buildings on the district map
              </Link>{' '}
              (Building damage layer) ·{' '}
              <Link href="/geovision/risk-index" className="font-medium text-brand hover:underline">
                Risk index
              </Link>{' '}
              ·{' '}
              <Link href="/geovision/alerts" className="font-medium text-brand hover:underline">
                Alerts
              </Link>
            </p>
          </div>
        </>
      )}
    </Panel>
  )
}
