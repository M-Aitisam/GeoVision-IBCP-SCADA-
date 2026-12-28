// packages/dashboard/src/app/officer/page.tsx
'use client'

// The field officer's dashboard. The four figures cover every assigned
// district; the trend, breakdown and forecast are for the district chosen in
// the top bar. Every figure is stored on the server; a missing one is a dash.
import Link from 'next/link'
import { Bell, ClipboardList, Compass, FilePlus2, MapPin, Wheat } from 'lucide-react'
import { useMemo, useState } from 'react'

import ChartCard from '@/components/charts/ChartCard'
import { ChartEmpty, DayLine, Donut } from '@/components/charts/DashboardCharts'
import LandOverview from '@/components/land/LandOverview'
import ForecastDays from '@/components/officer/ForecastDays'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { HAZARD_NAME } from '@/components/officer/insights'
import { NotAssigned, ReportStatus } from '@/components/officer/parts'
import { ReportsByStatusCard } from '@/app/admin/components/OverviewCharts'
import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import DashboardSkeleton from '@/components/ui/DashboardSkeleton'
import { TableSkeleton } from '@/components/ui/SortableTable'
import StatCard from '@/components/ui/StatCard'
import { ErrorState } from '@/components/ui/States'
import { useWheatDistricts } from '@/hooks/useLandDrought'
import { useDistrictTimeseries, useMyReports, useOfficerAlerts, useOfficerOverview } from '@/hooks/useOfficer'
import { average, completeFrom, countByDay, daysBetween, rangeWindow, weekTrend, type ChartRange } from '@/lib/chartRange'
import { atRiskShare, fromDrought } from '@/lib/landConditions'
import { districtName, formatDate } from '@/lib/officer'
import { normaliseState } from '@/lib/reportWorkflow'
import { CATEGORY_LABEL, type HazardSummary } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const DASH = '—'
/** The most reports and alerts the server returns when no limit is given. */
const LIST_LIMIT = 100
/** Fixed colours per hazard (see DashboardCharts.Slice). */
const HAZARDS = ['flood', 'heat_stress', 'crop_stress', 'drought']
const km2 = (v: number) => Math.round(v).toLocaleString('en-US')

/**
 * Daily rainfall, the one input to the drought score measured every day. The
 * score itself is stored once per forecast run, too seldom to draw as a trend.
 * Ranges end on the newest measured day: satellite rainfall arrives late, and
 * counting back from today would show an empty chart.
 */
function DroughtTrend({ regionId, name }: { regionId: string; name: string }) {
  const q = useDistrictTimeseries(regionId, 'rainfall_mm')
  const [range, setRange] = useState<ChartRange>({ kind: '30d' })
  const measured = useMemo(
    () => new Map((q.data?.series ?? []).flatMap((p) => (p.value === null ? [] : [[p.observation_date.slice(0, 10), Math.round(p.value * 10) / 10] as const]))),
    [q.data]
  )
  const newest = useMemo(() => Array.from(measured.keys()).sort().pop(), [measured])
  const window = newest ? rangeWindow(range, newest) : null
  // A day that was not measured stays empty rather than becoming 0 mm.
  const days = window ? countByDay([], window).map(({ date }) => ({ date, value: measured.get(date) ?? null })) : []
  const known = days.filter((d) => d.value !== null)
  const total = known.reduce((sum, d) => sum + d.value!, 0)
  const mean = average(days)
  return (
    <ChartCard
      title="Drought trend"
      subtitle={`Rainfall, ${name}`}
      range={newest ? range : undefined}
      onRange={setRange}
      loading={q.isLoading}
      error={q.isError ? apiErrorMessage(q.error) : null}
      onRetry={() => void q.refetch()}
      data={known.length ? { headers: ['Date', 'Rainfall, mm'], rows: days.map((d) => [d.date, d.value]) } : null}
      footnote={known.length > 0 && window && `${Math.round(total)} mm in the ${daysBetween(window.from, window.to) + 1} days to ${formatDate(window.to)}.`}
    >
      {!newest ? (
        <ChartEmpty>No rainfall is stored for this district yet.</ChartEmpty>
      ) : known.length === 0 ? (
        <ChartEmpty>No rainfall was measured in this period.</ChartEmpty>
      ) : (
        <DayLine title="Rainfall per day" unit="Rainfall, mm" days={days} thresholds={mean ? [{ value: mean, label: `Average ${mean.toFixed(1)} mm a day` }] : []} />
      )}
    </ChartCard>
  )
}

function HazardBreakdown({ hazards, name }: { hazards: HazardSummary; name: string }) {
  const slices = HAZARDS.map((h, i) => ({ key: h, label: HAZARD_NAME[h], value: hazards.breakdown?.[h] ?? 0, colour: i + 1 })).filter((s) => s.value > 0)
  const score = hazards.by_hazard.multi_hazard?.score
  const known = slices.length > 0 && score != null
  return (
    <ChartCard
      title="Hazard breakdown"
      subtitle={name}
      data={known ? {
        headers: ['Hazard', 'Points of the combined risk'],
        rows: slices.map((s) => [s.label, s.value]),
        legend: slices.map((s) => ({ colour: `var(--gv-chart-${s.colour})`, label: `${s.label}: ${s.value}` })),
      } : null}
      footnote={known && `Points each hazard adds to the combined risk, ${formatDate(hazards.reference_date)}.`}
    >
      {known ? (
        <Donut title="Points each hazard adds to the combined risk" total={String(Math.round(score))} caption="of 100" slices={slices} />
      ) : (
        <ChartEmpty>No combined risk score is stored for this district yet.</ChartEmpty>
      )}
    </ChartCard>
  )
}

function Overview() {
  const { regionId } = useSelectedDistrict()
  const overview = useOfficerOverview()
  const reports = useMyReports()
  const alerts = useOfficerAlerts('all')
  const land = useWheatDistricts('officer')

  if (overview.isLoading) return <DashboardSkeleton />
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

  const month = rangeWindow({ kind: '30d' })
  const filed = mine?.map((r) => r.reported_at)
  const filedFrom = completeFrom(filed ?? [], LIST_LIMIT)
  const raised = alerts.data?.alerts.map((a) => a.first_detected)
  const raisedFrom = completeFrom(raised ?? [], LIST_LIMIT)

  const measured = (land.data?.items ?? []).map(fromDrought).filter((d) => d.squares)
  const farmland = measured.reduce((n, d) => n + d.squares!, 0)
  const atRisk = measured.reduce((n, d) => n + atRiskShare(d) * d.squares!, 0)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-h3 text-content">{name}</h2>
          <Link href={`/officer/district${q}`} className="text-label font-medium text-brand hover:underline">District details</Link>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick actions">
          <Link href={`/officer/reports${q}&new=1`} className="contents"><Button><FilePlus2 className="h-4 w-4" /> New report</Button></Link>
          <Link href={`/officer/explore${q}`} className="contents"><Button variant="secondary"><Compass className="h-4 w-4" /> Explore</Button></Link>
          <Link href={`/officer/alerts${q}`} className="contents"><Button variant="secondary"><Bell className="h-4 w-4" /> Alerts</Button></Link>
        </div>
      </div>

      {/* Land-level drought and flood risk for this district, 1 km by 1 km.
          The officer API returns only the officer's assigned districts. */}
      <LandOverview
        key={card.region_id}
        base="officer"
        regionId={card.region_id}
        detailsHref={(id, h) => `/officer/${h}?region=${encodeURIComponent(id)}`}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={MapPin} tone="brand" value={data.districts.length} label="My districts" href={`/officer/district${q}`} hint={data.districts.map(districtName).join(', ')} />
        <StatCard icon={Bell} tone={openAlerts ? 'critical' : 'ok'} value={openAlerts} label="Active alerts" href="/officer/alerts" hint={`${unread} unread`}
          trend={raised && weekTrend(raised, { moreIs: 'bad', knownFrom: raisedFrom })} series={raised && countByDay(raised, month, raisedFrom)} loading={alerts.isLoading} />
        <StatCard icon={ClipboardList} tone="watch" value={mine ? mine.length : DASH} label="My reports" href="/officer/reports" hint={mine ? `${byStatus.pending_operator ?? 0} awaiting an operator` : undefined}
          trend={filed && weekTrend(filed, { knownFrom: filedFrom })} series={filed && countByDay(filed, month, filedFrom)} loading={reports.isLoading} />
        <StatCard icon={Wheat} tone={atRisk ? 'watch' : 'ok'} value={farmland ? `${km2(atRisk)} km²` : DASH} label="Farmland at risk" href={`/officer/drought${q}`}
          hint={farmland ? `of ${km2(farmland)} km², wheat drought ${land.data?.harvest_year ?? ''}`.trim() : land.isLoading ? 'Loading' : 'No land result stored'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <ReportsByStatusCard
          title="My reports by status"
          noneYet="You have not filed a report yet."
          reports={{ rows: mine ?? [], loading: reports.isLoading, error: reports.isError ? apiErrorMessage(reports.error) : null, retry: () => void reports.refetch(), knownFrom: filedFrom }}
        />
        <DroughtTrend key={card.region_id} regionId={card.region_id} name={name} />
        <HazardBreakdown hazards={card.hazards} name={name} />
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
            reports.isLoading ? <TableSkeleton columns={4} rows={4} /> : <p className="px-5 py-4 text-sm text-content-muted">{DASH}</p>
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
