// packages/dashboard/src/components/intelligence/FieldVerification.tsx
'use client'

// Ground truth for a district or an event (§20, backend /field).
//
// Any signed-in user may submit what they saw — that is the field officer's
// job, and the backend deliberately does not require operator rights for it.
// Reviewers get a link to the Incident Review page, where the triage and
// escalation workflow is enforced by the server.
import { ClipboardCheck, LocateFixed, MapPin, Send } from 'lucide-react'
import Link from 'next/link'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Field, Input, Select } from '@/components/ui/Field'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useFieldReports, useSubmitFieldReport } from '@/hooks/useGeovision'
import { formatDateTime } from '@/lib/dateRange'
import { incidentReviewHref, reportStateLabel } from '@/lib/reportWorkflow'
import { canOperate } from '@/lib/roles'
import { hazardLabel, severityLabel } from '@/lib/severity'
import { apiErrorMessage } from '@/utils/axios'
import { Section } from './Sheet'


export default function FieldVerification({
  regionId,
  eventId,
  alertId,
  hazard,
}: {
  regionId: string
  eventId?: string | null
  alertId?: string | null
  hazard?: string | null
}) {
  const { user } = useAuth()
  const operator = canOperate(user?.role)
  const toast = useToast()
  const reports = useFieldReports(eventId ? { event_id: eventId } : { region_id: regionId })
  const submit = useSubmitFieldReport()

  const [open, setOpen] = useState(false)
  const [observation, setObservation] = useState('')
  const [severity, setSeverity] = useState('')
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null)
  const [locating, setLocating] = useState(false)

  function locate() {
    if (!('geolocation' in navigator)) {
      toast.error('Location unavailable', 'This browser does not provide a location.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ latitude: pos.coords.latitude, longitude: pos.coords.longitude })
        setLocating(false)
      },
      (err) => {
        setLocating(false)
        toast.error('Could not read your location', err.message)
      },
      { enableHighAccuracy: true, timeout: 15_000 }
    )
  }

  async function send() {
    try {
      await submit.mutateAsync({
        region_id: regionId,
        observation: observation.trim(),
        event_id: eventId ?? undefined,
        alert_id: alertId ?? undefined,
        hazard_type: hazard ?? undefined,
        severity: severity || undefined,
        ...(coords ?? {}),
      })
      toast.success('Field report submitted', 'It is pending operator review.')
      setObservation('')
      setSeverity('')
      setCoords(null)
      setOpen(false)
    } catch (error) {
      toast.error('Field report not submitted', apiErrorMessage(error))
    }
  }

  const list = reports.data?.reports ?? []

  return (
    <Section title="Field verification" aside={list.length ? `${list.length} report(s)` : undefined}>
      {reports.isLoading ? (
        <PanelLoading rows={2} />
      ) : reports.isError ? (
        <ErrorState message={apiErrorMessage(reports.error)} onRetry={() => reports.refetch()} />
      ) : list.length === 0 ? (
        <p className="text-caption text-content-subtle">No ground observation has been reported here yet.</p>
      ) : (
        <ul className="space-y-2">
          {list.map((r) => (
            <li key={r.report_id} className="rounded border border-line p-2 text-caption">
              <div className="flex items-start justify-between gap-2">
                <span className="text-content">{r.observation}</span>
                <span className="shrink-0 rounded-sm bg-surface-sunken px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider text-content-muted">
                  {reportStateLabel(r.verification_status)}
                </span>
              </div>
              <p className="mt-1 text-micro text-content-subtle">
                {r.reported_by} · {formatDateTime(r.reported_at)}
                {r.hazard_type ? ` · ${hazardLabel(r.hazard_type)}` : ''}
                {r.latitude !== null && r.longitude !== null ? ` · ${r.latitude.toFixed(4)}, ${r.longitude.toFixed(4)}` : ''}
                {r.reviewed_by ? ` · reviewed by ${r.reviewed_by}` : ''}
              </p>
              {/* Moves are made on the Incident Review page, where the chain
                  of command (operator triage, administrator decision) applies. */}
              {operator && (
                <Link
                  href={incidentReviewHref(r.report_id)}
                  className="mt-1.5 inline-flex items-center gap-1 text-micro font-semibold text-brand hover:underline"
                >
                  <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Open incident review
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      {!open ? (
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => setOpen(true)}>
          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
          Submit field observation
        </Button>
      ) : (
        <div className="mt-2 space-y-2 rounded border border-line p-2.5">
          <Field label="What did you observe?" required hint="At least 3 characters. Recorded with your username.">
            {({ id, describedBy }) => (
              <Input
                id={id}
                aria-describedby={describedBy}
                value={observation}
                maxLength={4000}
                onChange={(e) => setObservation(e.target.value)}
              />
            )}
          </Field>
          <Field label="Observed severity (optional)">
            {({ id }) => (
              <Select id={id} value={severity} onChange={(e) => setSeverity(e.target.value)}>
                <option value="">Not stated</option>
                {['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].map((s) => (
                  <option key={s} value={s}>
                    {severityLabel(s)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={locate} loading={locating}>
              <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
              {coords ? 'Update location' : 'Attach my location'}
            </Button>
            {coords && (
              <span className="gv-numeric text-micro text-content-subtle">
                {coords.latitude.toFixed(4)}, {coords.longitude.toFixed(4)}
              </span>
            )}
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)} disabled={submit.isPending}>
              Cancel
            </Button>
            <Button size="sm" onClick={send} loading={submit.isPending} disabled={observation.trim().length < 3}>
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              Submit
            </Button>
          </div>
        </div>
      )}
    </Section>
  )
}
