// packages/dashboard/src/components/intelligence/RegionIntelligence.tsx
'use client'

// Phase 8 — everything known about one district, in one drawer.
//
// The spatial unit is the DISTRICT (FAO GAUL level 2). The project holds no
// tehsil boundaries, so the tehsil level is shown as unavailable rather than
// invented. Every section reads an existing endpoint and states its own gap.
import { ChevronRight, Siren } from 'lucide-react'
import Link from 'next/link'

import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import {
  useDamageAssessments,
  useFloodProgression,
  useHazardEvents,
  useHierarchy,
  useRegionHazards,
} from '@/hooks/useGeovision'
import { useForecast } from '@/hooks/useForecasts'
import { useAlertList, useDroughtDetail } from '@/hooks/useOperations'
import { formatDay } from '@/lib/dateRange'
import { horizonText } from '@/lib/forecast'
import { ageLabel, links, type EvidenceInput } from '@/lib/intelligence'
import { hazardLabel } from '@/lib/severity'
import { assessmentStatusText, type Assessment } from '@/services/api/buildingDamageApi'
import { openEvent } from '@/store/intelligenceDrawer'
import { apiErrorMessage } from '@/utils/axios'
import DataConfidence from './DataConfidence'
import FieldVerification from './FieldVerification'
import FreshnessList from './FreshnessList'
import RiskExplain, { leadingHazard } from './RiskExplain'
import { Row, Section, Unavailable } from './Sheet'

export function useRegionIdentity(regionId: string) {
  const hierarchy = useHierarchy()
  const region = hierarchy.data?.regions.find((r) => r.region_id === regionId)
  return { hierarchy, region }
}

/** Building-damage block shared by the district and event drawers (Module 9.5). */
export function DamageBlock({ assessment, loading, error, onRetry }: {
  assessment: Assessment | undefined
  loading: boolean
  error: unknown
  onRetry: () => void
}) {
  if (loading) return <PanelLoading rows={2} />
  if (error) return <ErrorState message={apiErrorMessage(error)} onRetry={onRetry} />
  if (!assessment) {
    return (
      <p className="text-caption text-content-subtle">
        No building damage assessment has been run here. It needs a Sentinel-1 flood extent (Module 9.3) first.
      </p>
    )
  }
  const c = assessment.counts
  return (
    <>
      <dl>
        <Row label="Assessment" value={assessment.status} hint={formatDay(assessment.flood_extent_date ?? assessment.started_at)} />
        {c ? (
          <>
            <Row label="Destroyed (>50% change)" value={c.destroyed.toLocaleString()} />
            <Row label="Partial (25–50%)" value={c.partial.toLocaleString()} />
            <Row label="Safe (<25%)" value={c.safe.toLocaleString()} />
            <Row label="Insufficient data" value={c.insufficient_data.toLocaleString()} hint="never counted as safe" />
            <Row
              label="Damage density"
              value={c.damage_density_pct === null ? <Unavailable /> : `${c.damage_density_pct.toFixed(1)}%`}
            />
            <Row
              label="Affected population"
              value={assessment.affected_population === null ? <Unavailable /> : assessment.affected_population.toLocaleString()}
              hint={assessment.affected_population === null ? assessment.population_status ?? 'no population dataset' : undefined}
            />
          </>
        ) : (
          <p className="py-1 text-caption text-content-subtle">
            {assessmentStatusText(assessment.status, assessment.status_detail)}
          </p>
        )}
      </dl>
    </>
  )
}

const PHASE_TEXT: Record<string, string> = {
  no_inundation: 'No new inundation',
  initial: 'Initial inundation',
  expanding: 'Expanding',
  peak: 'Peak',
  receding: 'Receding',
  receded: 'Receded',
  unavailable: 'Not assessable',
}

export default function RegionIntelligence({ regionId }: { regionId: string }) {
  const { hierarchy, region } = useRegionIdentity(regionId)
  const hazards = useRegionHazards(regionId)
  const alerts = useAlertList({ status: 'active', limit: 500 })
  const events = useHazardEvents('open')
  const drought = useDroughtDetail(regionId)
  const flood = useFloodProgression(regionId)
  const damage = useDamageAssessments(regionId)
  const forecast = useForecast(regionId)
  // 404 = no stored forecast for this district from the loaded model: an
  // answer, not a failure.
  const forecastMissing =
    forecast.isError && (forecast.error as { response?: { status?: number } })?.response?.status === 404

  const regionAlerts = (alerts.data?.alerts ?? []).filter((a) => a.region_id === regionId)
  const regionEvents = (events.data?.events ?? []).filter((e) => e.region_id === regionId)
  const floodPoints = flood.data?.points ?? []
  const floodLatest = floodPoints[floodPoints.length - 1]
  const latestAssessment = damage.data?.assessments?.[0]
  const lead = leadingHazard(hazards.data?.hazards ?? [])

  const inputs: EvidenceInput[] = [
    {
      label: 'Administrative boundary',
      available: hierarchy.isLoading ? null : Boolean(region),
      detail: region ? 'FAO GAUL level 2 district' : undefined,
    },
    { label: 'Tehsil boundaries', available: false, detail: 'Not in the GAUL source used by the platform' },
    {
      label: 'Satellite observations',
      available: hierarchy.isLoading ? null : Boolean(region?.latest_observation),
      detail: region?.latest_observation
        ? `latest ${formatDay(region.latest_observation)}`
        : 'none stored for this district',
    },
    {
      label: 'Drought score (9.2)',
      available: drought.isLoading || drought.isError ? null : Boolean(drought.data),
      detail: drought.data ? `week ending ${formatDay(drought.data.score_date)}` : 'not computed for this district',
    },
    {
      label: 'Pre-flood Sentinel-1',
      available: flood.isLoading || flood.isError ? null : floodLatest ? floodLatest.status !== 'no_pre_reference' : false,
      detail: floodLatest ? undefined : 'flood change detection not run here',
    },
    {
      label: 'Post-flood Sentinel-1',
      available: flood.isLoading || flood.isError ? null : floodLatest ? floodLatest.status !== 'no_during_scenes' : false,
      detail: floodLatest ? undefined : 'flood change detection not run here',
    },
    {
      label: 'Building footprints',
      // Not checkable until an assessment has looked for footprints here.
      available:
        damage.isLoading || damage.isError || !latestAssessment
          ? null
          : latestAssessment.status !== 'footprints_unavailable',
      detail: latestAssessment?.footprint_source ?? (latestAssessment ? undefined : 'not checked: no damage assessment run here'),
    },
    {
      label: 'Population dataset',
      available: latestAssessment?.affected_population != null,
      detail: latestAssessment?.population_status ?? 'no population source configured',
    },
  ]

  return (
    <>
      <Section title="Location">
        {hierarchy.isError ? (
          <ErrorState message={apiErrorMessage(hierarchy.error)} onRetry={() => hierarchy.refetch()} />
        ) : (
          <ol className="flex flex-wrap items-center gap-1 text-caption" aria-label="Administrative hierarchy">
            <li className="text-content-muted">Pakistan</li>
            <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
            <li className="text-content-muted">{region?.province ?? <Unavailable>Province unknown</Unavailable>}</li>
            <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
            <li className="font-medium text-content">{region?.district ?? region?.name ?? regionId}</li>
            <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
            <li>
              <Unavailable>Tehsil: boundaries unavailable</Unavailable>
            </li>
          </ol>
        )}
      </Section>

      <Section title="Active alerts" aside={alerts.data ? `${regionAlerts.length}` : undefined}>
        {alerts.isLoading ? (
          <PanelLoading rows={2} />
        ) : alerts.isError ? (
          <ErrorState message={apiErrorMessage(alerts.error)} onRetry={() => alerts.refetch()} />
        ) : regionAlerts.length === 0 ? (
          <p className="text-caption text-content-subtle">No active alert for this district.</p>
        ) : (
          <ul className="space-y-1">
            {regionAlerts.slice(0, 5).map((a) => (
              <li key={a.alert_id}>
                <Link
                  href={links.alerts({ alert: a.alert_id })}
                  className="flex items-start justify-between gap-2 rounded px-1.5 py-1 text-caption hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <span className="min-w-0">
                    <span className="text-content">{hazardLabel(a.hazard)}</span>
                    <span className="block truncate text-micro text-content-subtle">
                      {a.reason ?? a.rule_id ?? a.alert_id} · since {formatDay(a.first_detected)}
                    </span>
                  </span>
                  <SeverityBadge level={a.severity} />
                </Link>
              </li>
            ))}
          </ul>
        )}
        {regionEvents.length > 0 && (
          <ul className="mt-2 space-y-1">
            {regionEvents.map((e) => (
              <li key={e.event_id}>
                <button
                  type="button"
                  onClick={() => openEvent(e.event_id)}
                  className="flex w-full items-center justify-between gap-2 rounded border border-line px-2 py-1 text-left text-caption hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <span className="inline-flex items-center gap-1.5 text-content">
                    <Siren className="h-3.5 w-3.5 text-sev-critical" aria-hidden="true" />
                    {hazardLabel(e.hazard_type)} event · {e.status}
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 text-content-subtle" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <RiskExplain regionId={regionId} />

      <Section title="Drought (9.2)">
        {drought.isLoading ? (
          <PanelLoading rows={2} />
        ) : drought.isError ? (
          <ErrorState message={apiErrorMessage(drought.error)} onRetry={() => drought.refetch()} />
        ) : drought.data ? (
          <dl>
            <Row label="Severity" value={<SeverityBadge level={drought.data.severity} />} />
            <Row label="Drought score" value={`${drought.data.drought_score}/100`} hint="higher = healthier" />
            <Row label="Week ending" value={formatDay(drought.data.score_date)} />
          </dl>
        ) : (
          <p className="text-caption text-content-subtle">
            No drought score computed for this district. The drought job skips a district rather than scoring incomplete
            inputs.
          </p>
        )}
      </Section>

      <Section
        title={forecast.data ? `Drought forecast, ${horizonText(forecast.data.horizon_days)} ahead (ML)` : 'Drought forecast (ML)'}
        aside={forecast.data ? `model ${forecast.data.model}` : undefined}
      >
        {forecast.isLoading ? (
          <PanelLoading rows={2} />
        ) : forecastMissing ? (
          <p className="text-caption text-content-subtle">
            No forecast stored for this district from the loaded model version yet. Forecasts are written by the daily
            batch job.
          </p>
        ) : forecast.isError ? (
          <ErrorState message={apiErrorMessage(forecast.error)} onRetry={() => forecast.refetch()} />
        ) : forecast.data ? (
          <dl>
            <Row
              label="Predicted class"
              value={<SeverityBadge level={forecast.data.class_name?.toUpperCase()} label={forecast.data.class_name} />}
              hint={`for ${formatDay(forecast.data.prediction_date)} · data as of ${formatDay(forecast.data.data_as_of)}`}
            />
            <Row
              label="Confidence"
              value={forecast.data.confidence == null ? <Unavailable /> : `${Math.round(forecast.data.confidence * 100)}%`}
            />
            <Row label="Current class" value={forecast.data.current_class_name ?? <Unavailable />} />
            <p className="pt-1 text-micro text-content-subtle">
              A model forecast shown beside the current hazard state; it does not change the risk score.
            </p>
          </dl>
        ) : null}
        <Link href={links.forecast(regionId)} className="mt-1 inline-flex text-caption text-brand hover:underline">
          Forecast page
        </Link>
      </Section>

      <Section title="Flood (9.3)">
        {flood.isLoading ? (
          <PanelLoading rows={2} />
        ) : flood.isError ? (
          <ErrorState message={apiErrorMessage(flood.error)} onRetry={() => flood.refetch()} />
        ) : !floodLatest ? (
          <p className="text-caption text-content-subtle">
            No Sentinel-1 flood change detection has been run for this district.
          </p>
        ) : floodLatest.status && floodLatest.status !== 'ok' ? (
          <p className="text-caption text-content-subtle">
            {formatDay(floodLatest.observation_date)}: not assessable ({floodLatest.status.replace(/_/g, ' ')}).
          </p>
        ) : (
          <dl>
            <Row label="Status" value={PHASE_TEXT[floodLatest.phase] ?? floodLatest.phase} hint={formatDay(floodLatest.observation_date)} />
            <Row
              label="New inundation"
              value={floodLatest.inundation_area_km2 === null ? <Unavailable /> : `${floodLatest.inundation_area_km2.toFixed(1)} km²`}
            />
          </dl>
        )}
      </Section>

      <Section title="Building damage (9.5)">
        <DamageBlock
          assessment={latestAssessment}
          loading={damage.isLoading}
          error={damage.isError ? damage.error : null}
          onRetry={() => damage.refetch()}
        />
      </Section>

      <Section
        title="Data freshness"
        aside={region?.latest_observation ? `district observed ${ageLabel(region.latest_observation) ?? ''}` : undefined}
      >
        <FreshnessList compact />
      </Section>

      <DataConfidence
        inputs={inputs}
        backendConfidence={lead?.confidence ?? null}
        scoreLabel={lead ? `${hazardLabel(lead.hazard)} score` : 'Score'}
      />

      <FieldVerification regionId={regionId} hazard={lead?.hazard ?? null} />
    </>
  )
}
