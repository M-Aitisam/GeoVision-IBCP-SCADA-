// packages/dashboard/src/app/officer/page.tsx
'use client'

// The field officer's dashboard. The four figures cover every assigned
// district; the trend, breakdown and forecast are for the district chosen in
// the top bar. Every figure is stored on the server; a missing one is a dash.
import Link from 'next/link'
import { Bell, ClipboardList, Compass, FilePlus2, MapPin, Wheat } from 'lucide-react'
import { useMemo } from 'react'

import { ChartEmpty, DayLine, Donut } from '@/components/charts/DashboardCharts'
import ForecastDays from '@/components/officer/ForecastDays'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HAZARD_NAME } from '@/components/officer/insights'
import { NotAssigned, ReportStatus } from '@/components/officer/parts'
import { ReportsByStatusChart } from '@/app/admin/components/OverviewCharts'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import StatCard from '@/components/ui/StatCard'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useWheatDistricts } from '@/hooks/useLandDrought'
import { useDistrictTimeseries, useMyReports, useOfficerOverview } from '@/hooks/useOfficer'
import { atRiskShare, fromDrought } from '@/lib/landConditions'
import { districtName, formatDate } from '@/lib/officer'
import { normaliseState } from '@/lib/reportWorkflow'
import { last30Days } from '@/lib/series'
import { CATEGORY_LABEL, type HazardSummary } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const DASH = '—'
/** Fixed colours per hazard (see DashboardCharts.Slice). */
const HAZARDS = ['flood', 'heat_stress', 'crop_stress', 'drought']
const km2 = (v: number) => Math.round(v).toLocaleString('en-US')

/**
 * Daily rainfall, the one input to the drought score measured every day. The
 * score itself is stored once per forecast run, too seldom to draw as a trend.
 */
function DroughtTrend({ regionId }: { regionId: string }) {
  const q = useDistrictTimeseries(regionId, 'rainfall_mm')
  const days = useMemo(
    () => last30Days((q.data?.series ?? []).map((p) => ({ date: p.observation_date, value: p.value === null ? null : Math.round(p.value * 10) / 10 }))),
    [q.data]
  )
  if (q.isLoading) return <div className="h-64"><PanelLoading rows={4} /></div>
  if (q.isError) return <div className="h-64"><ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} /></div>
  if (days.length === 0) return <ChartEmpty>No rainfall is stored for this district yet.</ChartEmpty>
  const total = days.reduce((sum, d) => sum + (d.value ?? 0), 0)
  return (
    <>
      <DayLine title="Rainfall per day" unit="Rainfall, mm" days={days} />
      <p className="mt-2 text-caption text-content-subtle">
        Rainfall in mm a day. {Math.round(total)} mm in the 30 days to {formatDate(days[days.length - 1].date)}.
      </p>
    </>
  )
}

function HazardBreakdown({ hazards }: { hazards: HazardSummary }) {
  const slices = HAZARDS.map((h, i) => ({ key: h, label: HAZARD_NAME[h], value: hazards.breakdown?.[h] ?? 0, colour: i + 1 })).filter((s) => s.value > 0)
  const score = hazards.by_hazard.multi_hazard?.score
  if (slices.length === 0 || score == null) return <ChartEmpty>No combined risk score is stored for this district yet.</ChartEmpty>
  return (
    <>
      <Donut title="Points each hazard adds to the combined risk" total={String(Math.round(score))} caption="of 100" slices={slices} />
      <p className="mt-2 text-caption text-content-subtle">Points each hazard adds to the combined risk, {formatDate(hazards.reference_date)}.</p>
    </>
  )
}

function Overview() {
  const { regionId } = useSelectedDistrict()
  const overview = useOfficerOverview()
  const reports = useMyReports()
  const land = useWheatDistricts('officer')

  if (overview.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (overview.isError)
    return <ErrorState title="Could not load your district" message={apiErrorMessage(overview.error)} onRetry={() => overview.refetch()} />
  const data = overview.data!
  if (!data.assigned) return <NotAssigned />

  const card = data.districts.find((d) => d.region_id === regionId) ?? data.districts[0]
  const name = districtName(card)
  const q = `?region=${encodeURIComponent(card.region_id)}`
  const openAlerts = data.districts.reduce((n, d) => n + d.alerts.open, 0)
  const unread = data.districts.reduce((n, d) => n + d.alerts.unread, 0)

  const mine = reports.data?.reports
  const byStatus: Record<string, number> = {}
  for (const r of mine ?? []) byStatus[normaliseState(r.verification_status)] = (byStatus[normaliseState(r.verification_status)] ?? 0) + 1

  const measured = (land.data?.items ?? []).map(fromDrought).filter((d) => d.squares)
  const farmland = measured.reduce((n, d) => n + d.squares!, 0)
  const atRisk = measured.reduce((n, d) => n + atRiskShare(d) * d.squares!, 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-section text-content">{name}</h2>
          <Link href={`/officer/district${q}`} className="text-label font-medium text-brand hover:underline">District details</Link>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick actions">
          <Link href={`/officer/reports${q}&new=1`} className="contents"><Button><FilePlus2 className="h-4 w-4" /> New report</Button></Link>
          <Link href={`/officer/explore${q}`} className="contents"><Button variant="secondary"><Compass className="h-4 w-4" /> Explore</Button></Link>
          <Link href={`/officer/alerts${q}`} className="contents"><Button variant="secondary"><Bell className="h-4 w-4" /> Alerts</Button></Link>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={MapPin} tone="brand" value={String(data.districts.length)} label="My districts" href={`/officer/district${q}`} hint={data.districts.map(districtName).join(', ')} />
        <StatCard icon={Bell} tone={openAlerts ? 'critical' : 'ok'} value={String(openAlerts)} label="Active alerts" href="/officer/alerts" hint={`${unread} unread`} />
        <StatCard icon={ClipboardList} tone="watch" value={mine ? String(mine.length) : DASH} label="My reports" href="/officer/reports" hint={mine ? `${byStatus.pending_operator ?? 0} awaiting an operator` : undefined} />
        <StatCard icon={Wheat} tone={atRisk ? 'watch' : 'ok'} value={farmland ? `${km2(atRisk)} km²` : DASH} label="Farmland at risk" href={`/officer/drought${q}`}
          hint={farmland ? `of ${km2(farmland)} km², wheat drought ${land.data?.harvest_year ?? ''}`.trim() : land.isLoading ? 'Loading' : 'No land result stored'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Panel flush>
          <PanelHeader title="My reports by status" />
          <PanelBody>
            {reports.isLoading ? <div className="h-64"><PanelLoading rows={4} /></div>
              : reports.isError ? <div className="h-64"><ErrorState message={apiErrorMessage(reports.error)} onRetry={() => reports.refetch()} /></div>
              : mine!.length === 0 ? <ChartEmpty>You have not filed a report yet.</ChartEmpty>
              : <ReportsByStatusChart byStatus={byStatus} />}
          </PanelBody>
        </Panel>
        <Panel flush>
          <PanelHeader title="Drought trend, 30 days" subtitle={`Rainfall, ${name}`} />
          <PanelBody><DroughtTrend regionId={card.region_id} /></PanelBody>
        </Panel>
        <Panel flush>
          <PanelHeader title="Hazard breakdown" subtitle={name} />
          <PanelBody><HazardBreakdown hazards={card.hazards} /></PanelBody>
        </Panel>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Panel flush>
          <PanelHeader title="7-day drought forecast" subtitle={name}
            actions={<Link href={`/officer/drought${q}`} className="text-label font-medium text-brand hover:underline">Details</Link>} />
          <PanelBody>
            {card.forecast ? (
              <ForecastDays days={card.forecast_days ?? []}
                current={{ date: card.forecast.data_as_of, class_name: card.forecast.current_class_name, score: card.forecast.current_score }} />
            ) : (
              <p className="text-sm text-content-muted">No forecast is stored for this district.</p>
            )}
          </PanelBody>
        </Panel>
        <Panel flush>
          <PanelHeader title="Recent reports" actions={<Link href="/officer/reports" className="text-label font-medium text-brand hover:underline">View all</Link>} />
          {!mine ? (
            reports.isLoading ? <PanelLoading rows={4} /> : <p className="px-5 py-4 text-sm text-content-muted">{DASH}</p>
          ) : mine.length === 0 ? (
            <p className="px-5 py-4 text-sm text-content-muted">You have not filed a report yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <caption className="sr-only">Your newest reports</caption>
                <thead className="border-b border-line text-caption text-content-subtle">
                  <tr>
                    <th scope="col" className="px-5 py-2.5 font-medium">Report</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Severity</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-5 py-2.5 text-right font-medium">Submitted</th>
                  </tr>
                </thead>
                <tbody>
                  {mine.slice(0, 7).map((r) => (
                    <tr key={r.report_id} className="border-b border-line-subtle last:border-0">
                      <td className="px-5 py-2.5">
                        <Link href={`/officer/reports?report=${encodeURIComponent(r.report_id)}`} className="font-medium text-brand hover:underline">{r.title || r.observation.slice(0, 60)}</Link>
                        <span className="block text-caption text-content-subtle">{CATEGORY_LABEL[r.category ?? ''] ?? DASH}</span>
                      </td>
                      <td className="px-3 py-2.5">{r.severity ? <SeverityBadge level={r.severity} /> : DASH}</td>
                      <td className="px-3 py-2.5"><ReportStatus status={r.verification_status} /></td>
                      <td className="gv-numeric whitespace-nowrap px-5 py-2.5 text-right text-content-muted">{formatDate(r.reported_at, true)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
