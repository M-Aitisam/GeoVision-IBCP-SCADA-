// packages/dashboard/src/app/admin/field-reports/components/ReportReview.tsx
'use client'

//   operator   Start review -> Analyze on Map / Street View -> Escalate to Admin
//                                                         or Resolve Internally
//   admin      Confirm (raises the public alert) / Reject / Return to Operator
//
// The buttons are the moves GET /field/{id} lists for this reviewer in this
// state, so the page never offers a move the server would refuse.
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Footprints, History, Map as MapIcon } from 'lucide-react'

import { ReportDocuments } from '@/components/officer/documents'
import ExportPdfButton from '@/components/officer/ExportPdfButton'
import PhotoGallery from '@/components/officer/PhotoGallery'
import { ReportStatus } from '@/components/officer/parts'
import ReportTimeline from '@/components/officer/ReportTimeline'
import StreetViewPanel from '@/components/map/StreetViewPanel'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Field, Textarea } from '@/components/ui/Field'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useReport } from '@/hooks/useOfficer'
import { useIncident, useMarkReportRead, useTransitionReport } from '@/hooks/useReportWorkflow'
import { analyzeOnMapHref, incidentPoint } from '@/lib/incidentFocus'
import { formatDate, levelTone } from '@/lib/officer'
import { actionVariant, normaliseState, reportStateLabel } from '@/lib/reportWorkflow'
import type { ReportActionOption } from '@/services/api/geovisionApi'
import { CATEGORY_LABEL } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import AssignReport from './AssignReport'

const ACTION_DONE: Record<string, string> = {
  start_review: 'Review started',
  escalate: 'Escalated to an administrator',
  resolve: 'Resolved internally',
  confirm: 'Confirmed',
  reject: 'Rejected',
  return: 'Returned to the operators',
}

/** These panels are padded already, so their headers add none of their own. */
const HEADER = 'mb-4 px-0 pb-3 pt-0'

const CLOSED = new Set(['confirmed', 'rejected', 'resolved'])

function Decision({ reportId, status, actions }: { reportId: string; status: string; actions: ReportActionOption[] }) {
  const toast = useToast()
  const move = useTransitionReport()
  const [note, setNote] = useState('')
  const [missing, setMissing] = useState<string | null>(null)

  async function take(option: ReportActionOption) {
    const text = note.trim()
    if (option.note_required && !text) {
      setMissing(`'${option.label}' needs a note explaining the decision.`)
      return
    }
    setMissing(null)
    try {
      const result = await move.mutateAsync({ reportId, action: option.action, note: text || undefined })
      toast.success(
        ACTION_DONE[option.action] ?? option.label,
        result.alert_id
          ? `${reportId} is ${reportStateLabel(result.report.verification_status).toLowerCase()}. Alert ${result.alert_id} raised for the district.`
          : `${reportId} is now ${reportStateLabel(result.report.verification_status).toLowerCase()}.`
      )
      setNote('')
    } catch (error) {
      toast.error(`Could not ${option.label.toLowerCase()}`, apiErrorMessage(error))
    }
  }

  if (actions.length === 0) {
    return (
      <p className="text-caption text-content-subtle">
        {CLOSED.has(String(normaliseState(status)))
          ? 'This report is closed. No further action is needed.'
          : status === 'escalated_to_admin'
            ? 'Waiting for an administrator to confirm, reject or return it.'
            : 'With the operator of this district, who can escalate it. An administrator decides after that.'}
      </p>
    )
  }
  const needsNote = actions.some((a) => a.note_required)
  return (
    <div className="space-y-3">
      {needsNote && (
        <Field
          label="Decision note"
          error={missing ?? undefined}
          hint="Required to escalate, resolve, reject or return. Recorded in the audit trail and shown to the officer."
        >
          {({ id, describedBy, invalid }) => (
            <Textarea
              id={id}
              rows={3}
              maxLength={2000}
              aria-describedby={describedBy}
              aria-invalid={invalid}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          )}
        </Field>
      )}
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <Button
            key={a.action}
            variant={actionVariant(a.action)}
            loading={move.isPending && move.variables?.action === a.action}
            disabled={move.isPending}
            onClick={() => void take(a)}
          >
            {a.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

/** One report in full, with the decisions open to this reviewer. Used by the review page and the queue's dialog. */
export default function ReportReview({ reportId }: { reportId: string | null }) {
  const router = useRouter()
  const incident = useIncident(reportId)
  // Photos come from the officer report endpoint, which serves reviewers too.
  const withPhotos = useReport(reportId)
  const markRead = useMarkReportRead()
  const move = useTransitionReport()
  const [streetView, setStreetView] = useState(false)

  // Opening the page reads the notification, whichever way the reviewer came.
  const { mutate: markReadMutate } = markRead
  useEffect(() => {
    if (reportId) markReadMutate(reportId)
  }, [reportId, markReadMutate])

  if (!reportId) {
    return <EmptyState title="No report selected" description="Open a report from the queue or the notification bell." />
  }
  if (incident.isLoading) return <PanelLoading rows={8} />
  if (incident.isError || !incident.data) {
    return <ErrorState message={apiErrorMessage(incident.error)} onRetry={() => incident.refetch()} />
  }

  const { report: r, district, actions, history } = incident.data
  const point = incidentPoint(r, district)
  const place = district.district ? `${district.district}${district.province ? `, ${district.province}` : ''}` : r.region_id
  const photos = withPhotos.data?.report.photos ?? []

  // Analysing an incident is reviewing it: an operator who opens the map on a
  // report still awaiting review starts the review on the way.
  const canStart = actions.some((a) => a.action === 'start_review')
  function analyze() {
    if (!point) return
    if (canStart) move.mutate({ reportId: r.report_id, action: 'start_review' })
    router.push(
      analyzeOnMapHref({ lat: point.lat, lng: point.lng, regionId: r.region_id, reportId: r.report_id, label: point.label })
    )
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="space-y-4">
        <Panel>
          <PanelHeader
            className={HEADER}
            title={<span className="whitespace-normal">{r.title || `${CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? 'Field'} report`}</span>}
            subtitle={<span className="whitespace-normal">{r.report_id} · {formatDate(r.reported_at, true)}</span>}
            actions={
              <>
                {withPhotos.data && <ExportPdfButton report={{ ...withPhotos.data.report, district: district.district }} />}
                <ReportStatus status={r.verification_status} />
              </>
            }
          />
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{r.report_kind === 'incident' ? 'Incident' : 'Field report'}</Badge>
              <Badge>{CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? 'Report'}</Badge>
              {r.severity && <Badge tone={levelTone(r.severity)}>{r.severity} severity</Badge>}
            </div>
            <div className="rounded border border-line-subtle bg-surface-sunken/40 px-2 py-3">
              <ReportTimeline report={r} fmt={(d) => formatDate(d, true)} />
            </div>
            <div>
              <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Observation</h3>
              <p className="mt-1 whitespace-pre-wrap text-sm">{r.observation}</p>
              {r.notes && <p className="mt-2 whitespace-pre-wrap text-caption text-content-muted">{r.notes}</p>}
            </div>
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div><dt className="text-content-subtle">Observed</dt><dd>{formatDate(r.observed_at, true)}</dd></div>
              <div><dt className="text-content-subtle">Location</dt><dd>{r.location_description || '—'}</dd></div>
              <div>
                <dt className="text-content-subtle">Coordinates</dt>
                <dd>{r.latitude != null && r.longitude != null ? `${r.latitude.toFixed(5)}, ${r.longitude.toFixed(5)}` : 'No GPS fix'}</dd>
              </div>
              <div><dt className="text-content-subtle">District</dt><dd>{place}</dd></div>
              <div><dt className="text-content-subtle">Submitted by</dt><dd>{r.reported_by}</dd></div>
            </dl>
            {withPhotos.isLoading ? (
              <div className="flex gap-2" aria-label="Loading photos">
                {[0, 1, 2].map((i) => <span key={i} className="gv-shimmer block h-28 w-36 rounded bg-surface-sunken" />)}
              </div>
            ) : withPhotos.isError ? (
              <p className="text-caption text-sev-high">
                Photos and documents could not be loaded: {apiErrorMessage(withPhotos.error)}{' '}
                <button type="button" className="underline" onClick={() => withPhotos.refetch()}>Retry</button>
              </p>
            ) : photos.length > 0 ? (
              <PhotoGallery photos={photos} title={r.title || r.report_id} />
            ) : (
              <p className="text-caption text-content-subtle">No photos were attached to this report.</p>
            )}
            {!withPhotos.isLoading && !withPhotos.isError && <ReportDocuments documents={withPhotos.data?.report.documents} />}
            {(r.triage_notes || r.review_notes) && (
              <div className="space-y-1 rounded border border-line-subtle bg-surface-sunken/50 p-3 text-caption">
                {r.triage_notes && (
                  <p><span className="font-semibold">Operator {r.triaged_by}:</span> {r.triage_notes}</p>
                )}
                {r.review_notes && (
                  <p><span className="font-semibold">Administrator {r.reviewed_by}:</span> {r.review_notes}</p>
                )}
              </div>
            )}
          </div>
        </Panel>

        <Panel>
          <PanelHeader className={HEADER} title={<span className="inline-flex items-center gap-2"><History className="h-4 w-4" /> Audit trail</span>} />
          {history.length === 0 ? (
            <p className="text-caption text-content-subtle">No action has been recorded on this report yet.</p>
          ) : (
            <ol className="space-y-2 text-caption">
              {history.map((h, i) => (
                <li key={`${h.at}-${i}`} className="flex flex-wrap gap-x-2">
                  <span className="gv-numeric text-content-subtle">{formatDate(h.at, true)}</span>
                  <span className="font-medium">{h.actor ?? 'system'}</span>
                  <span className="text-content-muted">
                    {h.action.replace(/^field_report\.|^incident\.|^field_report_/, '').replace(/_/g, ' ')}
                    {h.to ? ` → ${reportStateLabel(h.to)}` : ''}
                  </span>
                  {h.note && <span className="w-full text-content-muted">“{h.note}”</span>}
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      <div className="space-y-4">
        <Panel>
          <PanelHeader className={HEADER} title="Analyse" subtitle={point ? (point.exact ? 'At the reported GPS point' : 'No GPS fix: the district centre is used') : undefined} />
          {point ? (
            <div className="space-y-2">
              <Button className="w-full" onClick={analyze}>
                <MapIcon className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Analyze on Map
              </Button>
              <Button className="w-full" variant="secondary" aria-pressed={streetView} onClick={() => setStreetView((v) => !v)}>
                <Footprints className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {streetView ? 'Hide Street View' : 'Street View here'}
              </Button>
              {streetView && (
                <div className="h-[26rem] rounded border border-line">
                  <StreetViewPanel point={point} onClose={() => setStreetView(false)} />
                </div>
              )}
            </div>
          ) : (
            <p className="text-caption text-content-subtle">This report has no coordinates and its district has no centre on record.</p>
          )}
        </Panel>
        <Panel>
          <PanelHeader className={HEADER} title="Assigned to" />
          <AssignReport report={r} />
        </Panel>
        <Panel>
          <PanelHeader className={HEADER} title="Decision" subtitle={reportStateLabel(r.verification_status)} />
          <Decision reportId={r.report_id} status={r.verification_status} actions={actions} />
        </Panel>
      </div>
    </div>
  )
}
