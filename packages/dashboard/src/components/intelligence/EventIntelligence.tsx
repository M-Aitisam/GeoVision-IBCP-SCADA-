// packages/dashboard/src/components/intelligence/EventIntelligence.tsx
'use client'

// Phase 5 — one hazard event, walked through in the order an investigator asks:
// event → location → hazard & evidence → impact (before / during / after, and
// building damage) → risk → alerts → verification.
//
// Events are opened by the backend's event engine (gv_hazard_events); nothing
// here creates one. Every section reads an existing /events or /intelligence
// endpoint and states its own gap.
import { ArrowRight, ChevronRight } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import {
  useDamageAssessments,
  useEventDetail,
  useEventImpact,
  useEventTimeline,
  useRegionHazards,
  useVerifyEvent,
} from '@/hooks/useGeovision'
import { formatDateTime, formatDay } from '@/lib/dateRange'
import { links } from '@/lib/intelligence'
import { canOperate } from '@/lib/roles'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { openRegion } from '@/store/intelligenceDrawer'
import { apiErrorMessage } from '@/utils/axios'
import FieldVerification from './FieldVerification'
import { DamageBlock } from './RegionIntelligence'
import { leadingHazard } from './RiskExplain'
import { Row, Section, Unavailable } from './Sheet'

const METRIC_LABEL: Record<string, string> = {
  ndvi: 'NDVI',
  evi: 'EVI',
  rainfall_mm: 'Rainfall (mm)',
  lst_day_c: 'LST day (°C)',
  water_fraction: 'Water fraction (S1)',
}

const fmt = (v: number | null) =>
  v === null ? <Unavailable>–</Unavailable> : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(3)

function evidenceValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : value.toFixed(3)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export default function EventIntelligence({ eventId }: { eventId: string }) {
  const { user } = useAuth()
  const operator = canOperate(user?.role)
  const toast = useToast()
  const detail = useEventDetail(eventId)
  const event = detail.data?.event
  const timeline = useEventTimeline(event ? eventId : null)
  const impact = useEventImpact(event ? eventId : null)
  const damage = useDamageAssessments(event?.region_id ?? null)
  const risk = useRegionHazards(event?.region_id ?? null)
  const verify = useVerifyEvent()
  const [note, setNote] = useState('')

  if (detail.isLoading) return <PanelLoading rows={8} />
  if (detail.isError || !event) {
    return (
      <ErrorState
        title="Unable to load this event."
        message={detail.isError ? apiErrorMessage(detail.error) : 'The event was not returned.'}
        onRetry={() => detail.refetch()}
      />
    )
  }

  // Prefer the assessment run for this event; else the district's latest.
  const assessments = damage.data?.assessments ?? []
  const eventAssessment = assessments.find((a) => a.event_id === eventId) ?? assessments[0]
  const evidence = Object.entries(event.evidence ?? {})
  const riskLead = leadingHazard(risk.data?.hazards ?? [])
  const multi = risk.data?.hazards.find((h) => h.hazard === 'multi_hazard')
  const comparison = impact.data?.comparison ?? []
  const anyImpact = comparison.some((c) => c.before !== null || c.during !== null || c.after !== null)

  async function adjudicate(status: 'CONFIRMED' | 'REJECTED' | 'NEEDS_INVESTIGATION') {
    try {
      await verify.mutateAsync({ eventId, status, note: note.trim() || undefined })
      toast.success(`Event marked ${severityLabel(status)}`)
      setNote('')
    } catch (error) {
      toast.error('Verification failed', apiErrorMessage(error))
    }
  }

  return (
    <>
      <Section title="Event">
        <dl>
          <Row label="Hazard" value={hazardLabel(event.hazard_type)} />
          <Row label="Lifecycle" value={event.status} />
          <Row label="Severity" value={<SeverityBadge level={event.severity} />} hint={event.peak_severity ? `peak ${event.peak_severity}` : undefined} />
          <Row
            label="Score"
            value={event.current_score === null ? <Unavailable /> : `${Math.round(event.current_score)}/100`}
            hint={event.peak_score !== null ? `peak ${Math.round(event.peak_score)}` : undefined}
          />
          <Row label="First detected" value={formatDateTime(event.first_detected_at)} />
          <Row label="Last updated" value={formatDateTime(event.last_updated_at)} />
          <Row label="Duration" value={`${event.duration_days} day(s)`} hint={`${event.observation_count} observation cycle(s)`} />
          <Row label="Verification" value={severityLabel(event.verification_status)} hint={event.verified_by ? `by ${event.verified_by}` : undefined} />
        </dl>
      </Section>

      <Section title="Location">
        <ol className="flex flex-wrap items-center gap-1 text-caption" aria-label="Administrative hierarchy">
          <li className="text-content-muted">Pakistan</li>
          <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
          <li className="text-content-muted">{event.province ?? <Unavailable>Province unknown</Unavailable>}</li>
          <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
          <li className="font-medium text-content">{event.district ?? event.region_name ?? event.region_id}</li>
          <ChevronRight className="h-3 w-3 text-content-subtle" aria-hidden="true" />
          <li>
            <Unavailable>Tehsil: boundaries unavailable</Unavailable>
          </li>
        </ol>
        <Button size="sm" variant="ghost" className="mt-1.5 -ml-2" onClick={() => openRegion(event.region_id)}>
          District intelligence <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </Section>

      <Section title="Hazard evidence">
        <dl>
          <Row label="Reason" value={event.reason ?? <Unavailable />} />
          <Row
            label="Affected area"
            value={event.affected_area_km2 === null ? <Unavailable /> : `${event.affected_area_km2.toFixed(1)} km²`}
            hint={event.peak_area_km2 ? `peak ${event.peak_area_km2.toFixed(1)} km²` : undefined}
          />
          <Row
            label="Source datasets"
            value={event.source_datasets.length ? event.source_datasets.join(', ') : <Unavailable />}
          />
          <Row
            label="Data quality"
            value={event.data_quality === null ? <Unavailable /> : `${Math.round(event.data_quality * 100)}%`}
          />
        </dl>
        {evidence.length > 0 && (
          <dl className="mt-1 border-t border-line-subtle pt-1">
            {evidence.map(([k, v]) => (
              <Row key={k} label={k.replace(/_/g, ' ')} value={evidenceValue(v)} />
            ))}
          </dl>
        )}
      </Section>

      <Section title="Before / during / after" aside={impact.data ? 'satellite means per window' : undefined}>
        {impact.isLoading ? (
          <PanelLoading rows={3} />
        ) : impact.isError ? (
          <ErrorState message={apiErrorMessage(impact.error)} onRetry={() => impact.refetch()} />
        ) : !anyImpact ? (
          <p className="text-caption text-content-subtle">
            No observation falls in the before, during or after windows for this district. Required satellite
            observations are unavailable.
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-caption">
                <caption className="sr-only">Mean value per window</caption>
                <thead>
                  <tr className="text-micro uppercase tracking-wider text-content-subtle">
                    <th scope="col" className="py-1 text-left font-medium">Metric</th>
                    {(['before', 'during', 'after'] as const).map((w) => (
                      <th key={w} scope="col" className="py-1 text-right font-medium">
                        {w === 'before' ? 'Pre' : w === 'during' ? 'During' : 'Post'}
                        {impact.data?.windows?.[w] && (
                          <span className="block normal-case tracking-normal">
                            {formatDay(impact.data.windows[w][0])}
                          </span>
                        )}
                      </th>
                    ))}
                    <th scope="col" className="py-1 text-right font-medium">Recovery</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line-subtle">
                  {comparison.map((c) => (
                    <tr key={c.metric}>
                      <th scope="row" className="py-1 text-left font-normal text-content-muted">{METRIC_LABEL[c.metric] ?? c.metric}</th>
                      <td className="gv-numeric py-1 text-right text-content">{fmt(c.before)}</td>
                      <td className="gv-numeric py-1 text-right text-content">{fmt(c.during)}</td>
                      <td className="gv-numeric py-1 text-right text-content">{fmt(c.after)}</td>
                      <td className="gv-numeric py-1 text-right text-content-muted">
                        {c.recovery_pct === null ? '–' : `${c.recovery_pct}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-1 text-micro text-content-subtle">{impact.data?.note}</p>
          </>
        )}
      </Section>

      <Section title="Building damage (9.5)">
        <DamageBlock
          assessment={eventAssessment}
          loading={damage.isLoading}
          error={damage.isError ? damage.error : null}
          onRetry={() => damage.refetch()}
        />
        {eventAssessment && eventAssessment.event_id !== eventId && (
          <p className="mt-1 text-micro text-content-subtle">
            Latest assessment for the district; none was run for this event specifically.
          </p>
        )}
      </Section>

      <Section title="Risk">
        {risk.isLoading ? (
          <PanelLoading rows={2} />
        ) : risk.isError ? (
          <ErrorState message={apiErrorMessage(risk.error)} onRetry={() => risk.refetch()} />
        ) : (
          <dl>
            <Row
              label="Multi-hazard risk"
              value={multi && multi.score !== null ? <SeverityBadge level={multi.level} label={`${Math.round(multi.score)} · ${multi.level}`} /> : <Unavailable>Not scored</Unavailable>}
            />
            {riskLead && riskLead.hazard !== 'multi_hazard' && (
              <Row
                label={`Strongest: ${hazardLabel(riskLead.hazard)}`}
                value={<SeverityBadge level={riskLead.level} label={`${Math.round(riskLead.score as number)} · ${riskLead.level}`} />}
              />
            )}
          </dl>
        )}
        <Link href={links.risk(event.region_id)} className="mt-1 inline-flex items-center gap-1 text-caption text-brand hover:underline">
          Why is this district at risk? <ArrowRight className="h-3 w-3" aria-hidden="true" />
        </Link>
      </Section>

      <Section title="Linked alerts" aside={`${detail.data?.alerts.length ?? 0}`}>
        {(detail.data?.alerts.length ?? 0) === 0 ? (
          <p className="text-caption text-content-subtle">No alert has been raised for this event.</p>
        ) : (
          <ul className="space-y-1">
            {detail.data!.alerts.map((a) => (
              <li key={a.alert_id}>
                <Link
                  href={links.alerts({ alert: a.alert_id })}
                  className="flex items-center justify-between gap-2 rounded px-1.5 py-1 text-caption hover:bg-surface-sunken"
                >
                  <span className="font-mono text-content">{a.alert_id}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-content-subtle">{severityLabel(a.status)}</span>
                    <SeverityBadge level={a.severity} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Timeline" aside={timeline.data ? `${timeline.data.count} cycle(s)` : undefined}>
        {timeline.isLoading ? (
          <PanelLoading rows={2} />
        ) : timeline.isError ? (
          <ErrorState message={apiErrorMessage(timeline.error)} onRetry={() => timeline.refetch()} />
        ) : (timeline.data?.count ?? 0) === 0 ? (
          <EmptyState title="No recorded cycles" description="The event engine has not recorded an observation cycle for this event." />
        ) : (
          <ol className="space-y-1 border-l border-line pl-3">
            {(timeline.data?.timeline ?? []).map((frame, i) => {
              const f = frame as Record<string, unknown>
              return (
                <li key={i} className="flex items-baseline justify-between gap-2 text-caption">
                  <span className="text-content-subtle">{formatDay(String(f.reference_date))}</span>
                  <span className="text-content">{String(f.status)}</span>
                  <span className="gv-numeric text-content-muted">
                    {f.score === null || f.score === undefined ? '–' : Number(f.score).toFixed(0)}
                  </span>
                </li>
              )
            })}
          </ol>
        )}
      </Section>

      {operator && (
        <Section title="Operator verification">
          <label htmlFor="event-verify-note" className="sr-only">
            Verification note
          </label>
          <input
            id="event-verify-note"
            value={note}
            maxLength={1000}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Note (optional, audited)"
            className="mb-2 h-8 w-full rounded border border-line bg-surface px-2 text-caption text-content placeholder:text-content-subtle"
          />
          <div className="flex flex-wrap gap-1.5">
            {(['CONFIRMED', 'NEEDS_INVESTIGATION', 'REJECTED'] as const).map((s) => (
              <Button
                key={s}
                size="sm"
                variant={s === 'REJECTED' ? 'outline' : 'secondary'}
                disabled={verify.isPending || event.verification_status === s}
                loading={verify.isPending && verify.variables?.status === s}
                onClick={() => adjudicate(s)}
              >
                {severityLabel(s)}
              </Button>
            ))}
          </div>
        </Section>
      )}

      <FieldVerification regionId={event.region_id} eventId={eventId} hazard={event.hazard_type} />
    </>
  )
}
