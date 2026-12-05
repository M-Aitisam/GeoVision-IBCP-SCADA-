'use client'

// The post-sign-in landing surface.
//
// An operator opening the console wants to know whether anything needs their
// attention before they pick a destination, so the state of the pipeline comes
// first and the navigation follows.
//
// Every figure here is read from the existing /geovision overview endpoint —
// one request, already cached by the hook. The redesign surfaces three parts of
// that response the page used to fetch and throw away (`freshness`,
// `datasets`, `period`); it adds no API surface, and nothing is displayed
// unless the backend actually returned it. Where a field is null the Metric
// renders an em dash, never a zero.
import Link from 'next/link'
import {
  AlertTriangle,
  ArrowRight,
  Database,
  Droplets,
  Globe2,
  Layers,
  MapPin,
  Satellite,
  Sprout,
} from 'lucide-react'

import HealthChecks from '@/components/geovision/HealthChecks'
import ActivityFeed from '@/components/intelligence/ActivityFeed'
import NationalSituation from '@/components/intelligence/NationalSituation'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import PageHero from '@/components/shell/PageHero'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import Metric from '@/components/ui/Metric'
import ModuleCard from '@/components/ui/ModuleCard'
import { ErrorState, NoDataState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useOverview } from '@/hooks/useGeovision'
import { formatDateTime } from '@/lib/dateRange'
import { isAdmin } from '@/lib/roles'

const DESTINATIONS = [
  {
    name: 'GIS Command Centre',
    href: '/geovision',
    icon: Globe2,
    accentText: 'text-domain-water',
    accentBg: 'bg-domain-water',
    description:
      'District-level hazard conditions, active events, satellite coverage and ingestion health on one map.',
    status: 'live' as const,
  },
  {
    name: 'Flood SCADA',
    href: '/flood',
    icon: Droplets,
    accentText: 'text-domain-disaster',
    accentBg: 'bg-domain-disaster',
    description:
      'Barrage gate control and water level telemetry. Awaiting a SCADA endpoint.',
    status: 'pending' as const,
  },
  {
    name: 'Soil & Crop',
    href: '/soil',
    icon: Sprout,
    accentText: 'text-domain-agriculture',
    accentBg: 'bg-domain-agriculture',
    description:
      'Salinity and land degradation from ground stations. Awaiting an in-situ feed.',
    status: 'pending' as const,
  },
]

/** One figure in the hero's bottom strip. Light-on-dark, so not a Metric. */
function HeroStat({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Database
  label: string
  value: string
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <Icon className="h-4 w-4 shrink-0 text-cyan-300/80" aria-hidden="true" />
      <div className="min-w-0">
        <div className="text-micro font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </div>
        <div className="gv-numeric truncate text-label font-medium text-slate-100">{value}</div>
      </div>
    </div>
  )
}

const NO_VALUE = '—'

function DashboardContent() {
  const { user } = useAuth()
  const overview = useOverview()

  const coverage = overview.data?.coverage
  const freshness = overview.data?.freshness
  const datasets = overview.data?.datasets
  const period = overview.data?.period

  // Formatted only when present. A missing value stays an em dash rather than
  // becoming "Invalid Date" or an implied zero.
  const count = (n: number | null | undefined) =>
    n === null || n === undefined ? NO_VALUE : n.toLocaleString('en-US')

  return (
    <AppShell title="Overview">
      <PageBody>
        <PageHero
          eyebrow="Environmental intelligence"
          title={`Welcome, ${user?.full_name || user?.username}`}
          description="The national situation first: severity levels, active events, alerts and priority districts, then the health of the data behind them. Press Ctrl+K to find any district."
          actions={
            <>
              <Link href="/geovision">
                <Button size="sm">
                  Open command centre
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </Link>
              <Link href="/geovision/alerts">
                <Button variant="secondary" size="sm">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  Alerts
                </Button>
              </Link>
            </>
          }
          footer={
            <div className="gv-stagger grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <HeroStat
                icon={MapPin}
                label="Districts monitored"
                value={count(coverage?.regions_monitored)}
              />
              <HeroStat
                icon={Satellite}
                label="Observations stored"
                value={count(coverage?.observations)}
              />
              <HeroStat
                icon={Layers}
                label="Datasets healthy"
                value={
                  datasets
                    ? `${count(datasets.healthy)} of ${count(datasets.total)}`
                    : NO_VALUE
                }
              />
              <HeroStat
                icon={Database}
                label="Last ingested"
                value={
                  freshness?.last_ingested_at
                    ? formatDateTime(freshness.last_ingested_at)
                    : NO_VALUE
                }
              />
            </div>
          }
        />

        <NationalSituation />

        {/* Coverage and pipeline health side by side: both come from the one
            overview response, and reading them together is what tells an
            operator whether a low count means "quiet" or "not ingesting". */}
        <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <Panel flush>
            <PanelHeader
              title="Observation coverage"
              subtitle={
                period
                  ? `Across all ingested collections · ${period.start} to ${period.end}`
                  : 'Across all ingested satellite collections'
              }
            />
            {overview.isLoading ? (
              <PanelLoading rows={3} />
            ) : overview.isError ? (
              <ErrorState
                message="The overview endpoint did not respond."
                onRetry={() => overview.refetch()}
              />
            ) : !coverage ? (
              <NoDataState reason="The overview endpoint returned no coverage block." />
            ) : (
              <div className="grid gap-6 p-4 sm:grid-cols-3">
                {/* Counts, so higherIsBetter is left at its default: more stored
                    observations is unambiguously better coverage. */}
                <Metric
                  label="Observations stored"
                  value={coverage.observations ?? null}
                  hint="Rows in the timestamp store"
                />
                <Metric
                  label="Districts monitored"
                  value={coverage.regions_monitored ?? null}
                  hint="GAUL level 2 regions with data"
                />
                <Metric
                  label="Provinces"
                  value={coverage.provinces ?? null}
                  hint="Distinct provinces covered"
                />
              </div>
            )}
          </Panel>

          <Panel flush>
            <PanelHeader title="Pipeline health" subtitle="Dataset states and freshness" />
            {overview.isLoading ? (
              <PanelLoading rows={3} />
            ) : overview.isError ? (
              <ErrorState
                message="The overview endpoint did not respond."
                onRetry={() => overview.refetch()}
              />
            ) : !datasets ? (
              <NoDataState reason="The overview endpoint returned no dataset block." />
            ) : (
              <div className="space-y-4 p-4">
                <div className="grid grid-cols-3 gap-4">
                  <Metric label="Datasets" value={datasets.total ?? null} />
                  <Metric label="Healthy" value={datasets.healthy ?? null} />
                  {/* A failure count: fewer is better, so the delta colouring
                      convention is inverted for this one. */}
                  <Metric
                    label="Failed"
                    value={datasets.failed ?? null}
                    higherIsBetter={false}
                  />
                </div>
                <div className="gv-rule" aria-hidden="true" />
                <dl className="space-y-2 text-caption">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-content-subtle">Latest observation</dt>
                    <dd className="gv-numeric truncate text-content">
                      {freshness?.latest_observation
                        ? formatDateTime(freshness.latest_observation)
                        : NO_VALUE}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-content-subtle">Age</dt>
                    <dd className="gv-numeric text-content">
                      {freshness?.age_days === null || freshness?.age_days === undefined
                        ? NO_VALUE
                        : `${freshness.age_days} day${freshness.age_days === 1 ? '' : 's'}`}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-content-subtle">Reported as of</dt>
                    <dd className="gv-numeric truncate text-content">
                      {freshness?.as_of ? formatDateTime(freshness.as_of) : NO_VALUE}
                    </dd>
                  </div>
                </dl>
                {/* The live checks behind the healthy count, with their reasons.
                    Administrators only; the endpoint enforces the same rule. */}
                {isAdmin(user?.role) && (
                  <>
                    <div className="gv-rule" aria-hidden="true" />
                    <HealthChecks />
                  </>
                )}
              </div>
            )}
          </Panel>
        </div>

        {/* Administrators only: the audit log names who did what, and the
            endpoint behind it is require_admin. */}
        {isAdmin(user?.role) && <ActivityFeed />}

        <section>
          <div className="mb-3 flex items-baseline justify-between gap-3">
            <h3 className="text-label font-semibold uppercase tracking-wider text-content-muted">
              Subsystems
            </h3>
            <p className="text-caption text-content-subtle">
              Connection state shown per module
            </p>
          </div>
          <div className="gv-stagger grid gap-4 md:grid-cols-3">
            {DESTINATIONS.map((d) => (
              <ModuleCard key={d.name} {...d} />
            ))}
          </div>
        </section>
      </PageBody>
    </AppShell>
  )
}

export default function DashboardPage() {
  return (
    <ProtectedRoute>
      <DashboardContent />
    </ProtectedRoute>
  )
}
