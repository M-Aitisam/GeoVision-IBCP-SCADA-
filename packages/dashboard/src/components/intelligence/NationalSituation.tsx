// packages/dashboard/src/components/intelligence/NationalSituation.tsx
'use client'

// Phases 3–4 — "what is happening right now?", answered before anything about
// the pipeline: severity tiers, active events by hazard, the alerts that need a
// decision, the districts to look at first, building damage and data freshness.
//
// Scope is national by default; choosing a province narrows every block to it
// (an NDMA user reads the country, a PDMA user their province). The choice
// lives in the shared GeoVision filter store, so the command centre opens on
// the same province.
//
// Every count is computed from rows the API returned. When the multi-hazard
// index has no scores, the tiers show the hazard that does — and say so.
import { AlertTriangle, ArrowRight, Building2, Droplets, Flame, Layers, Siren, Sun } from 'lucide-react'
import Link from 'next/link'
import { useMemo } from 'react'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import {
  useBuildingDamageSummary,
  useHazardCoverage,
  useHazardEvents,
  useHazards,
  useHierarchy,
} from '@/hooks/useGeovision'
import { useAlertList } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { formatDay } from '@/lib/dateRange'
import { links } from '@/lib/intelligence'
import { defaultHazard, levelsFor, RISK_HAZARDS, scoredCount, type RiskHazard } from '@/lib/riskIndex'
import { ALERT_SEVERITIES, hazardLabel, severityColour, severityLabel } from '@/lib/severity'
import { useGeovisionFilters } from '@/store/geovisionFilters'
import { openEvent, openRegion } from '@/store/intelligenceDrawer'
import { apiErrorMessage } from '@/utils/axios'
import FreshnessList from './FreshnessList'
import HazardCoverage from './HazardCoverage'

/** Event cards, in the order the brief lists them; other hazards are appended if present. */
const EVENT_HAZARDS: Array<{ key: string; label: string; icon: typeof Siren }> = [
  { key: 'flood', label: 'Flood', icon: Droplets },
  { key: 'drought', label: 'Drought', icon: Sun },
  { key: 'building_damage', label: 'Building damage', icon: Building2 },
  { key: 'multi_hazard', label: 'Multi-hazard', icon: Layers },
  { key: 'heat_stress', label: 'Heat stress', icon: Flame },
]

const SEVERITY_RANK: Record<string, number> = Object.fromEntries(
  ALERT_SEVERITIES.map((s, i) => [s, ALERT_SEVERITIES.length - i])
)

export default function NationalSituation() {
  const province = useGeovisionFilters((s) => s.province)
  const setProvince = useGeovisionFilters((s) => s.setProvince)
  const hierarchy = useHierarchy()
  const coverage = useHazardCoverage()

  const hazardQueries = {
    multi_hazard: useHazards('multi_hazard'),
    drought: useHazards('drought'),
    flood: useHazards('flood'),
    building_damage: useHazards('building_damage'),
    heat_stress: useHazards('heat_stress'),
    crop_stress: useHazards('crop_stress'),
  } satisfies Record<RiskHazard, ReturnType<typeof useHazards>>
  const events = useHazardEvents('open')
  const alerts = useAlertList({ status: 'active', limit: 500 })
  const damage = useBuildingDamageSummary(province ? { province } : {})

  const inScope = <T extends { province?: string | null }>(rows: T[]) =>
    province ? rows.filter((r) => r.province === province) : rows

  const settled = RISK_HAZARDS.every((h) => !hazardQueries[h].isLoading)
  const counts = Object.fromEntries(
    RISK_HAZARDS.map((h) => [h, scoredCount(inScope(hazardQueries[h].data?.regions ?? []))])
  ) as Record<RiskHazard, number>
  const tierHazard: RiskHazard = (settled ? defaultHazard(counts) : null) ?? 'multi_hazard'
  const tierQuery = hazardQueries[tierHazard]
  const tierRows = useMemo(
    () => inScope(tierQuery.data?.regions ?? []).filter((r) => r.score !== null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tierQuery.data, province]
  )
  const levels = [...levelsFor(tierHazard)].reverse()
  // Score bands come from the backend's classification block (multi-hazard
  // carries one); a level without a served band simply shows no range.
  const bands = tierQuery.data?.classification?.bands ?? []
  const sortedTier = [...tierRows].sort((a, b) => (b.score as number) - (a.score as number))
  const top = sortedTier[0]
  const tierCounts = levels.map((level) => {
    const inLevel = sortedTier.filter((r) => r.level === level)
    const band = bands.find((b) => b.level.toUpperCase() === level)
    return { level, count: inLevel.length, districts: inLevel.slice(0, 3), band }
  })
  const priority = [...tierRows].sort((a, b) => (b.score as number) - (a.score as number)).slice(0, 8)

  const openEvents = inScope(events.data?.events ?? [])
  const eventCards = [
    ...EVENT_HAZARDS,
    ...Array.from(new Set(openEvents.map((e) => e.hazard_type)))
      .filter((h) => !EVENT_HAZARDS.some((c) => c.key === h))
      .map((h) => ({ key: h, label: hazardLabel(h), icon: Siren })),
  ]

  const activeAlerts = inScope(alerts.data?.alerts ?? [])
  const alertCounts = ALERT_SEVERITIES.map((s) => ({ s, n: activeAlerts.filter((a) => a.severity === s).length }))
  const topAlerts = [...activeAlerts]
    .sort(
      (a, b) =>
        (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
        (b.score ?? -1) - (a.score ?? -1)
    )
    .slice(0, 6)

  const provinces = hierarchy.data?.provinces.map((p) => p.province).sort() ?? []
  const fellBack = settled && tierHazard !== 'multi_hazard'

  // Per hazard: the most severe scored districts in that hazard's latest scored
  // cycle. Each hazard keeps its own cycle date — they are not the same day
  // when an input went stale for one hazard and not another.
  const BY_HAZARD: RiskHazard[] = ['multi_hazard', 'drought', 'crop_stress', 'heat_stress', 'flood']
  const worstByHazard = BY_HAZARD.map((h) => {
    const q = hazardQueries[h]
    const rows = inScope(q.data?.regions ?? [])
      .filter((r) => r.score !== null)
      .sort((a, b) => (b.score as number) - (a.score as number))
      .slice(0, 3)
    return { hazard: h, cycle: q.data?.reference_date ?? null, rows, loading: q.isLoading, error: q.isError }
  })

  return (
    <section aria-labelledby="situation-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="situation-heading" className="text-sm font-semibold text-content">
            {province ? `${province} situation` : 'National situation'}
          </h2>
          <p className="text-caption text-content-subtle">
            What is happening right now. Satellite-derived indicators, not official warnings.
          </p>
        </div>
        <label className="flex items-center gap-2 text-caption text-content-muted">
          Scope
          <select
            value={province ?? ''}
            onChange={(e) => setProvince(e.target.value || null)}
            className="h-8 rounded border border-line-strong bg-surface px-2 text-caption text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <option value="">Pakistan (national)</option>
            {provinces.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </label>
      </div>

      <Panel flush>
        <PanelHeader title="Hazard coverage" subtitle="Which hazards are scored on current data, and why the others are not" />
        <PanelBody>
          <HazardCoverage />
        </PanelBody>
      </Panel>

      {/* Severity tiers */}
      <Panel flush>
        <PanelHeader
          title={`${hazardLabel(tierHazard)} levels`}
          subtitle={
            tierQuery.data?.reference_date
              ? `Districts per level · cycle ${formatDay(tierQuery.data.reference_date)}`
              : 'Districts per level'
          }
          actions={
            <Link href={links.risk(null, tierHazard)} className="inline-flex items-center gap-1 text-caption text-brand hover:underline">
              Risk index <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          }
        />
        <PanelBody>
          {!settled ? (
            <PanelLoading rows={2} />
          ) : tierQuery.isError ? (
            <ErrorState title="Unable to load intelligence." message={apiErrorMessage(tierQuery.error)} onRetry={() => tierQuery.refetch()} />
          ) : tierRows.length === 0 ? (
            <EmptyState
              title="No observations available for this region."
              description="No hazard has been scored for any district in scope. Scoring needs seasonal baselines; nothing is estimated in their place."
            />
          ) : (
            <>
              {coverage.data?.latest_cycle &&
                tierQuery.data?.reference_date &&
                tierQuery.data.reference_date < coverage.data.latest_cycle && (
                  <p className="mb-3 rounded border border-line bg-surface-sunken/60 px-3 py-2 text-caption text-content-muted">
                    Latest assessment with current inputs: cycle {formatDay(tierQuery.data.reference_date)}. Later cycles
                    (to {formatDay(coverage.data.latest_cycle)}) could not score {hazardLabel(tierHazard).toLowerCase()}{' '}
                    because the satellite inputs had gone stale — see Hazard coverage above.
                  </p>
                )}
              {fellBack && (
                <p className="mb-3 text-caption text-content-muted">
                  The multi-hazard index has no scores in the latest cycle (it needs at least two scored hazards per
                  district), so this shows <strong className="text-content">{hazardLabel(tierHazard).toLowerCase()}</strong>,
                  the hazard with scores.
                </p>
              )}
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
                {tierCounts.map(({ level, count, districts, band }) => (
                  <li key={level}>
                    <Link
                      href={links.risk(null, tierHazard)}
                      className="block rounded border border-line p-3 transition-colors hover:border-line-strong hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                      style={{ borderLeftColor: severityColour(level), borderLeftWidth: 3 }}
                    >
                      <span className="text-micro font-semibold uppercase tracking-wider text-content-subtle">
                        {severityLabel(level)}
                      </span>
                      <span className="gv-numeric block text-xl font-semibold text-content">{count}</span>
                      <span className="text-micro text-content-subtle">
                        district{count === 1 ? '' : 's'}
                        {band ? ` · score ${band.min_score}–${band.max_score}` : ''}
                      </span>
                      {count > 0 ? (
                        <span className="mt-1.5 block space-y-0.5">
                          {districts.map((r) => (
                            <span key={r.region_id} className="flex justify-between gap-2 text-micro">
                              <span className="truncate text-content-muted">{r.district ?? r.name ?? r.region_id}</span>
                              <span className="gv-numeric text-content">{(r.score as number).toFixed(1)}</span>
                            </span>
                          ))}
                          {count > districts.length && (
                            <span className="block text-micro text-content-subtle">+{count - districts.length} more</span>
                          )}
                        </span>
                      ) : band && top && (top.score as number) < band.min_score ? (
                        // An empty band says how close the nearest district is,
                        // from the same scores — never a placeholder district.
                        <span className="mt-1.5 block text-micro text-content-subtle">
                          No district reached {band.min_score}. Highest:{' '}
                          <span className="text-content-muted">{top.district ?? top.name ?? top.region_id}</span>{' '}
                          <span className="gv-numeric text-content">{(top.score as number).toFixed(1)}</span> (
                          {(band.min_score - (top.score as number)).toFixed(1)} below)
                        </span>
                      ) : null}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </PanelBody>
      </Panel>

      {/* Most severe districts per hazard */}
      <Panel flush>
        <PanelHeader
          title="Most severe districts by hazard"
          subtitle="Top 3 scored districts per hazard, from each hazard's latest scored cycle"
        />
        <PanelBody>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            {worstByHazard.map(({ hazard, cycle, rows, loading, error }) => (
              <li key={hazard} className="rounded border border-line p-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Link
                    href={links.risk(null, hazard)}
                    className="text-caption font-semibold text-content hover:underline"
                  >
                    {hazardLabel(hazard)}
                  </Link>
                  <span className="text-micro text-content-subtle">{cycle ? formatDay(cycle) : ''}</span>
                </div>
                {loading ? (
                  <p className="mt-1 text-micro text-content-subtle">Loading…</p>
                ) : error ? (
                  <p className="mt-1 text-micro text-sev-critical">Could not load.</p>
                ) : rows.length === 0 ? (
                  <p className="mt-1 text-micro text-content-subtle">No district scored — see Hazard coverage.</p>
                ) : (
                  <ol className="mt-1.5 space-y-1">
                    {rows.map((r) => (
                      <li key={r.region_id}>
                        <button
                          type="button"
                          onClick={() => openRegion(r.region_id)}
                          className="flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left text-caption hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          <span className="min-w-0 truncate text-content">{r.district ?? r.name ?? r.region_id}</span>
                          <SeverityBadge level={r.level} label={`${Math.round(r.score as number)} ${severityLabel(r.level)}`} />
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
              </li>
            ))}
          </ul>
        </PanelBody>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Active events */}
        <Panel flush>
          <PanelHeader
            title="Active events"
            subtitle="Open hazard events from the event engine"
            actions={
              <Link href={links.situation()} className="inline-flex items-center gap-1 text-caption text-brand hover:underline">
                All events <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            }
          />
          <PanelBody>
            {events.isLoading ? (
              <PanelLoading rows={3} />
            ) : events.isError ? (
              <ErrorState title="Unable to load events." message={apiErrorMessage(events.error)} onRetry={() => events.refetch()} />
            ) : (
              <>
                <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {eventCards.map(({ key, label, icon: Icon }) => {
                    const n = openEvents.filter((e) => e.hazard_type === key).length
                    return (
                      <li key={key} className="rounded border border-line p-2.5">
                        <span className="flex items-center gap-1.5 text-micro font-semibold uppercase tracking-wider text-content-subtle">
                          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                          {label}
                        </span>
                        <span className={cn('gv-numeric block text-lg font-semibold', n > 0 ? 'text-content' : 'text-content-subtle')}>
                          {n}
                        </span>
                      </li>
                    )
                  })}
                </ul>
                {openEvents.length === 0 ? (
                  <p className="mt-3 text-caption text-content-subtle">
                    {events.data?.detail ??
                      'No open hazard event. Events open automatically when the analytics cycle detects one.'}
                  </p>
                ) : (
                  <ul className="mt-3 space-y-1">
                    {openEvents.slice(0, 5).map((e) => (
                      <li key={e.event_id}>
                        <button
                          type="button"
                          onClick={() => openEvent(e.event_id)}
                          className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-caption hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        >
                          <span className="min-w-0 truncate text-content">
                            {hazardLabel(e.hazard_type)} · {e.district ?? e.region_name ?? e.region_id}
                          </span>
                          <SeverityBadge level={e.severity} label={`${e.status} · ${severityLabel(e.severity)}`} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </PanelBody>
        </Panel>

        {/* Alerts */}
        <Panel flush>
          <PanelHeader
            title="Alerts needing attention"
            subtitle={alerts.data ? `${activeAlerts.length} active` : 'Active alerts'}
            actions={
              <Link href={links.alerts()} className="inline-flex items-center gap-1 text-caption text-brand hover:underline">
                Alert center <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            }
          />
          <PanelBody>
            {alerts.isLoading ? (
              <PanelLoading rows={3} />
            ) : alerts.isError ? (
              <ErrorState title="Unable to load alerts." message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
            ) : activeAlerts.length === 0 ? (
              <p className="text-caption text-content-subtle">No active alert in scope.</p>
            ) : (
              <>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {alertCounts.map(({ s, n }) => (
                    <Link key={s} href={links.alerts({ severity: s })}>
                      <SeverityBadge level={s} label={`${severityLabel(s)} ${n}`} />
                    </Link>
                  ))}
                </div>
                <ul className="divide-y divide-line-subtle">
                  {topAlerts.map((a) => (
                    <li key={a.alert_id} className="flex items-center justify-between gap-2 py-1.5">
                      <button
                        type="button"
                        onClick={() => openRegion(a.region_id)}
                        className="min-w-0 text-left text-caption focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                        title="Open district intelligence"
                      >
                        <span className="block truncate text-content hover:underline">
                          {hazardLabel(a.hazard)} · {a.region_name ?? a.district ?? a.region_id}
                        </span>
                        <span className="block truncate text-micro text-content-subtle">
                          {a.province ?? '—'} · since {formatDay(a.first_detected)}
                        </span>
                      </button>
                      <Link href={links.alerts({ alert: a.alert_id })} aria-label={`Open alert ${a.alert_id}`}>
                        <SeverityBadge level={a.severity} />
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </PanelBody>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Priority districts */}
        <Panel flush className="lg:col-span-1">
          <PanelHeader title="Priority districts" subtitle={`Highest ${hazardLabel(tierHazard).toLowerCase()} score first`} />
          <PanelBody>
            {!settled ? (
              <PanelLoading rows={4} />
            ) : priority.length === 0 ? (
              <p className="text-caption text-content-subtle">No scored district in scope.</p>
            ) : (
              <ol className="space-y-0.5">
                {priority.map((r, i) => (
                  <li key={r.region_id}>
                    <button
                      type="button"
                      onClick={() => openRegion(r.region_id)}
                      className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-caption hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    >
                      <span className="gv-numeric w-4 shrink-0 text-content-subtle">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-content">{r.district ?? r.name ?? r.region_id}</span>
                      <span className="gv-numeric text-content-muted">{Math.round(r.score as number)}</span>
                      <SeverityBadge level={r.level} />
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </PanelBody>
        </Panel>

        {/* Building damage */}
        <Panel flush>
          <PanelHeader
            title="Building damage (9.5)"
            subtitle="Latest Sentinel-1 assessment per district"
            actions={
              <Link href={links.map(null, 'damage')} className="inline-flex items-center gap-1 text-caption text-brand hover:underline">
                Map <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </Link>
            }
          />
          <PanelBody>
            {damage.isLoading ? (
              <PanelLoading rows={3} />
            ) : damage.isError ? (
              <ErrorState title="Unable to load damage." message={apiErrorMessage(damage.error)} onRetry={() => damage.refetch()} />
            ) : !damage.data?.totals ? (
              <p className="text-caption text-content-subtle">
                {damage.data?.detail ??
                  'No building damage assessment has completed. It runs after a Sentinel-1 flood extent exists.'}
              </p>
            ) : (
              <dl className="grid grid-cols-2 gap-3">
                {(
                  [
                    ['Destroyed', damage.data.totals.destroyed, 'DESTROYED'],
                    ['Partial', damage.data.totals.partial, 'PARTIAL'],
                    ['Safe', damage.data.totals.safe, 'SAFE'],
                    ['Insufficient data', damage.data.totals.insufficient_data, null],
                  ] as const
                ).map(([label, n, level]) => (
                  <div key={label}>
                    <dt className="text-micro uppercase tracking-wider text-content-subtle">{label}</dt>
                    <dd className="gv-numeric text-lg font-semibold text-content" style={level ? { color: severityColour(level) } : undefined}>
                      {n.toLocaleString()}
                    </dd>
                  </div>
                ))}
                <div className="col-span-2 text-micro text-content-subtle">
                  {damage.data.totals.districts_affected} of {damage.data.totals.districts_assessed} assessed districts affected
                </div>
              </dl>
            )}
          </PanelBody>
        </Panel>

        {/* Freshness */}
        <Panel flush>
          <PanelHeader title="Data freshness" subtitle="Last observation and ingestion per dataset" />
          <PanelBody>
            <FreshnessList compact />
          </PanelBody>
        </Panel>
      </div>

      {activeAlerts.some((a) => a.severity === 'CRITICAL') && (
        <p role="status" className="flex items-center gap-2 text-caption text-sev-critical">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
          Critical alerts are active in scope. Open each district to review evidence before acting.
        </p>
      )}
    </section>
  )
}
