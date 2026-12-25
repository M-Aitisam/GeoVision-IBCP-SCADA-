// packages/dashboard/src/components/officer/reports.tsx
'use client'

// Field report and incident forms, the officer's list of what they submitted,
// and the detail view with photos and review status.
//
// The report is saved first and photos are uploaded to it one by one
// afterwards, so a failed photo (storage not configured, a dropped connection)
// never costs the officer the report itself; the result says which photos did
// not make it.
import { Camera, Crosshair, Download, FileText, ImageOff, MapPin, Paperclip, Pencil, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { ConfirmDialog, Modal } from '@/components/ui/Dialog'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import {
  isEditable,
  useDeleteReport,
  useMyReports,
  useOfficerProfile,
  useReport,
  useReportOptions,
  useSubmitReport,
  type PhotoResult,
} from '@/hooks/useOfficer'
import { downloadReportsCsv } from '@/lib/reportExport'
import {
  PHOTO_TYPES,
  districtName,
  formatDate,
  levelTone,
  localNow,
  validateReport,
  type ReportDraft,
  type ReportErrors,
} from '@/lib/officer'
import { parsePin, rememberPin, type ReportPin } from '@/lib/reportLocation'
import type { PlaceState } from './useReportPin'
import officerApi, {
  CATEGORY_LABEL,
  type OfficerDistrict,
  type OfficerReport,
  type ReportPhoto,
} from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'
import { DocumentPicker, documentProblem, ReportDocuments } from './documents'
import ExportPdfButton from './ExportPdfButton'
import PhotoAnalysisBadge from './PhotoAnalysisBadge'
import PhotoGallery, { usePhotoSrc } from './PhotoGallery'
import { ReportStatus } from './parts'
import ReportTimeline from './ReportTimeline'

type Kind = 'field_report' | 'incident'

function emptyDraft(regionId: string | null, kind: Kind): ReportDraft {
  return {
    region_id: regionId ?? '',
    category: kind === 'incident' ? '' : '',
    title: '',
    description: '',
    observed_at: localNow(),
    location_description: '',
    latitude: '',
    longitude: '',
    severity: '',
    notes: '',
  }
}

/** A stored report as the form's own strings. */
function draftFrom(r: OfficerReport): ReportDraft {
  return {
    region_id: r.region_id,
    category: r.category ?? '',
    title: r.title ?? '',
    description: r.observation,
    observed_at: r.observed_at ? localNow(new Date(r.observed_at)) : '',
    location_description: r.location_description ?? '',
    latitude: r.latitude?.toString() ?? '',
    longitude: r.longitude?.toString() ?? '',
    severity: r.severity ?? '',
    notes: r.notes ?? '',
  }
}

export function ReportForm({
  kind,
  districts,
  defaultRegion,
  onDone,
  onRegionChange,
  pin = null,
  place,
  pinOutside = false,
  onPin,
  editing,
}: {
  kind: Kind
  districts: OfficerDistrict[]
  defaultRegion: string | null
  onDone?: (report: OfficerReport, photos: PhotoResult[]) => void
  /** Called when the officer picks a district in the form, so a map beside it can follow. */
  onRegionChange?: (regionId: string) => void
  /** Report location shared with the map beside the form (see useReportPin). */
  pin?: ReportPin | null
  /** Place name found around the pin. */
  place?: PlaceState
  /** The pin is outside every assigned district. */
  pinOutside?: boolean
  /** Given when a map shares the location: GPS and typed coordinates move its pin. */
  onPin?: (pin: ReportPin) => void
  /** Correct this pending report instead of filing a new one. */
  editing?: OfficerReport
}) {
  const toast = useToast()
  const options = useReportOptions()
  const submit = useSubmitReport()
  const [draft, setDraft] = useState<ReportDraft>(() => (editing ? draftFrom(editing) : emptyDraft(defaultRegion, kind)))
  const [photos, setPhotos] = useState<File[]>([])
  const [documents, setDocuments] = useState<File[]>([])
  const [documentError, setDocumentError] = useState<string | null>(null)
  const [errors, setErrors] = useState<ReportErrors>({})
  const [locating, setLocating] = useState(false)
  const [results, setResults] = useState<PhotoResult[]>([])
  const [submitted, setSubmitted] = useState(0)
  const assigned = districts.map((d) => d.region_id)
  const photoCfg = options.data?.photo
  const limits = { maxBytes: photoCfg?.max_bytes ?? 5 * 1024 * 1024, maxCount: (photoCfg?.max_per_report ?? 5) - (editing?.photos?.length ?? 0) }
  const documentCfg = options.data?.document
  const documentLimits = {
    maxBytes: documentCfg?.max_bytes ?? 10 * 1024 * 1024,
    maxCount: (documentCfg?.max_per_report ?? 5) - (editing?.documents?.length ?? 0),
  }

  useEffect(() => {
    if (!draft.region_id && defaultRegion) setDraft((d) => ({ ...d, region_id: defaultRegion }))
  }, [defaultRegion, draft.region_id])

  // A district picked on the map beside the form becomes the report's district.
  // Only assigned districts: the backend rejects a report anywhere else.
  const assignedKey = assigned.join(',')
  useEffect(() => {
    if (defaultRegion && assignedKey.split(',').includes(defaultRegion)) {
      setDraft((d) => (d.region_id === defaultRegion ? d : { ...d, region_id: defaultRegion }))
    }
  }, [defaultRegion, assignedKey])

  // A point picked on the map or from GPS fills the coordinates; typed ones stay
  // as typed. With no point yet, the district's centre stands in, replacing only
  // coordinates this form filled in itself. `submitted` refills the next report.
  const centre = districts.find((d) => d.region_id === draft.region_id)
  const centreLat = centre?.centroid_lat?.toFixed(5) ?? ''
  const centreLng = centre?.centroid_lon?.toFixed(5) ?? ''
  const autoCoords = useRef('')
  useEffect(() => {
    if (editing || pin?.source === 'typed') return
    const latitude = pin ? pin.lat.toFixed(5) : centreLat
    const longitude = pin ? pin.lng.toFixed(5) : centreLng
    const previous = autoCoords.current
    autoCoords.current = `${latitude},${longitude}`
    setDraft((d) => {
      const officersOwn = (d.latitude || d.longitude) && `${d.latitude},${d.longitude}` !== previous
      return !pin && officersOwn ? d : { ...d, latitude, longitude }
    })
  }, [pin, centreLat, centreLng, submitted, editing])
  const atPin = pin?.source === 'map' && draft.latitude === pin.lat.toFixed(5) && draft.longitude === pin.lng.toFixed(5)
  const atCentre = !editing && !pin && centreLat !== '' && draft.latitude === centreLat && draft.longitude === centreLng

  // The area name fills Location details, unless the officer wrote their own.
  const autoPlace = useRef<string | null>(null)
  const foundPlace = place?.status === 'found' ? place.name : null
  useEffect(() => {
    if (!foundPlace) return
    const previous = autoPlace.current
    autoPlace.current = foundPlace
    setDraft((d) => {
      const current = d.location_description.trim()
      if (current && current !== previous) return d
      return { ...d, location_description: foundPlace }
    })
  }, [foundPlace])

  const commitTyped = () => {
    // Tabbing through the default centre does not make it the officer's own point.
    if (!onPin || atCentre) return
    const p = parsePin(draft.latitude, draft.longitude)
    if (p && (!pin || pin.lat !== p.lat || pin.lng !== p.lng)) onPin({ ...p, source: 'typed' })
  }

  const set = (key: keyof ReportDraft) => (e: { target: { value: string } }) =>
    setDraft((d) => ({ ...d, [key]: e.target.value }))

  const locate = () => {
    if (!('geolocation' in navigator)) {
      toast.error('Location unavailable', 'This browser cannot share a location.')
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDraft((d) => ({
          ...d,
          latitude: pos.coords.latitude.toFixed(5),
          longitude: pos.coords.longitude.toFixed(5),
        }))
        // Moves the map beside the form to the officer, with a pin.
        onPin?.({ lat: pos.coords.latitude, lng: pos.coords.longitude, source: 'gps' })
        setLocating(false)
      },
      (err) => {
        setLocating(false)
        toast.error('Could not get your location', err.message)
      },
      { enableHighAccuracy: true, timeout: 15_000 }
    )
  }

  // Set synchronously, so a double click or a repeated Enter cannot send the
  // report twice before the button re-renders as busy.
  const sending = useRef(false)

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (sending.current) return
    const found = validateReport(draft, assigned, photos, limits)
    if (pinOutside && !found.latitude) found.latitude = 'This point is outside your assigned districts.'
    setErrors(found)
    const badDocument = documentProblem(documents, documentLimits)
    setDocumentError(badDocument)
    if (badDocument || Object.keys(found).length) return
    sending.current = true
    try {
      const result = await submit.mutateAsync({
        report: {
          report_kind: kind,
          category: draft.category,
          title: draft.title.trim(),
          description: draft.description.trim(),
          region_id: draft.region_id,
          observed_at: draft.observed_at ? new Date(draft.observed_at).toISOString() : null,
          location_description: draft.location_description.trim() || null,
          latitude: draft.latitude ? Number(draft.latitude) : null,
          longitude: draft.longitude ? Number(draft.longitude) : null,
          severity: draft.severity || null,
          notes: draft.notes.trim() || null,
        },
        photos,
        documents,
        reportId: editing?.report_id,
      })
      const lost = [...result.photoErrors, ...result.documentErrors]
      if (lost.length) {
        const what = result.documentErrors.length === 0 ? 'photos' : result.photoErrors.length === 0 ? 'documents' : 'files'
        toast.error(`${kind === 'incident' ? 'Incident' : 'Report'} saved, but some ${what} were not attached`, lost.join('; '))
      } else if (editing) {
        toast.success('Changes saved', result.report.report_id)
      } else {
        toast.success(
          kind === 'incident' ? 'Incident submitted' : 'Field report submitted',
          `${result.report.report_id} is pending review.`
        )
      }
      if (!editing) setDraft(emptyDraft(draft.region_id, kind))
      setPhotos([])
      setDocuments([])
      setSubmitted((n) => n + 1)
      rememberPin(null) // used: the next report does not start at this point
      setResults(result.photoResults)
      onDone?.(result.report, result.photoResults)
    } catch (err) {
      toast.error(editing ? 'Not saved' : 'Not submitted', apiErrorMessage(err))
    } finally {
      sending.current = false
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="District" required error={errors.region_id}>
          {({ id, describedBy, invalid }) => (
            <Select id={id} aria-describedby={describedBy} aria-invalid={invalid} value={draft.region_id}
              onChange={(e) => {
                set('region_id')(e)
                onRegionChange?.(e.target.value)
              }}
            >
              {districts.map((d) => (
                <option key={d.region_id} value={d.region_id}>{districtName(d)}</option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={kind === 'incident' ? 'Incident type' : 'Category'} required error={errors.category}>
          {({ id, describedBy, invalid }) => (
            <Select id={id} aria-describedby={describedBy} aria-invalid={invalid} value={draft.category} onChange={set('category')}>
              <option value="">Choose…</option>
              {(options.data?.categories ?? Object.entries(CATEGORY_LABEL).map(([value, label]) => ({ value, label }))).map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <Field label="Title" required error={errors.title}>
        {({ id, describedBy, invalid }) => (
          <Input id={id} aria-describedby={describedBy} aria-invalid={invalid} value={draft.title} onChange={set('title')} maxLength={200}
            placeholder={kind === 'incident' ? 'e.g. Embankment breach near village' : 'e.g. Wheat stress in canal tail area'} />
        )}
      </Field>

      <Field label={kind === 'incident' ? 'What happened' : 'Observations'} required error={errors.description}
        hint="What you saw, how widespread it is, and anything that does not match the satellite picture.">
        {({ id, describedBy, invalid }) => (
          <Textarea id={id} aria-describedby={describedBy} aria-invalid={invalid} value={draft.description} onChange={set('description')} maxLength={4000} rows={5} />
        )}
      </Field>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Observed at" error={errors.observed_at}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} type="datetime-local" aria-describedby={describedBy} aria-invalid={invalid} value={draft.observed_at} onChange={set('observed_at')} max={localNow()} />
          )}
        </Field>
        <Field label="Severity">
          {({ id }) => (
            <Select id={id} value={draft.severity} onChange={set('severity')}>
              <option value="">—</option>
              {(options.data?.severities ?? ['low', 'moderate', 'high', 'critical']).map((s) => (
                <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
              ))}
            </Select>
          )}
        </Field>
      </div>

      <Field label="Location details" hint="Village, road, canal or landmark.">
        {({ id, describedBy }) => (
          <Input id={id} aria-describedby={describedBy} value={draft.location_description} onChange={set('location_description')} maxLength={500} />
        )}
      </Field>

      <div className="grid items-end gap-4 sm:grid-cols-[1fr_1fr_auto]">
        <Field label="Latitude" error={errors.latitude}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} inputMode="decimal" aria-describedby={describedBy} aria-invalid={invalid} value={draft.latitude} onChange={set('latitude')} onBlur={commitTyped} placeholder="e.g. 30.1575" />
          )}
        </Field>
        <Field label="Longitude" error={errors.longitude}>
          {({ id, describedBy, invalid }) => (
            <Input id={id} inputMode="decimal" aria-describedby={describedBy} aria-invalid={invalid} value={draft.longitude} onChange={set('longitude')} onBlur={commitTyped} placeholder="e.g. 71.5249" />
          )}
        </Field>
        <Button type="button" variant="secondary" onClick={locate} loading={locating}>
          <Crosshair className="h-4 w-4" /> Use my location
        </Button>
      </div>
      {(atPin || atCentre) && (
        <p className="-mt-2 text-caption text-content-muted" role="status">
          {atPin
            ? '📍 Location auto-filled from map'
            : '📍 District centre filled in by default, not an observed point. Set the exact spot if you can.'}
        </p>
      )}
      {onPin && <LocationNote pin={pin} place={place} outside={pinOutside} />}

      {kind === 'field_report' && (
        <Field label="Additional notes">
          {({ id }) => <Textarea id={id} value={draft.notes} onChange={set('notes')} maxLength={4000} rows={3} />}
        </Field>
      )}

      <PhotoPicker
        photos={photos}
        onChange={setPhotos}
        enabled={photoCfg?.enabled ?? false}
        loading={options.isLoading}
        error={errors.photos}
        maxCount={limits.maxCount}
      />
      <PhotoResults results={results} />
      {documentCfg?.enabled && (
        <DocumentPicker files={documents} onChange={setDocuments} maxCount={documentLimits.maxCount} error={documentError ?? undefined} />
      )}

      <div className="flex justify-end gap-2 border-t border-line-subtle pt-4">
        <Button type="submit" loading={submit.isPending}>
          {editing ? 'Save changes' : kind === 'incident' ? 'Submit incident' : 'Submit report'}
        </Button>
      </div>
    </form>
  )
}

/** What the colour analysis found in the photos of the report just submitted. */
export function PhotoResults({ results }: { results: PhotoResult[] }) {
  if (!results.length) return null
  return (
    <div role="status" className="space-y-1.5 rounded border border-line-subtle bg-surface-sunken/50 p-3 text-caption">
      <p className="font-medium">Photo analysis of the report you just sent</p>
      <ul className="space-y-1">
        {results.map((r, i) => (
          <li key={i} className="flex flex-wrap items-center gap-2">
            <span className="max-w-48 truncate text-content-muted">{r.name}</span>
            {r.analysis ? <PhotoAnalysisBadge analysis={r.analysis} /> : <span className="text-content-subtle">Saved, could not be analysed</span>}
          </li>
        ))}
      </ul>
      <p className="text-content-subtle">Estimated from colours only. Muddy water, shadows and bare soil can mislead it.</p>
    </div>
  )
}

function PhotoPicker({
  photos,
  onChange,
  enabled,
  loading,
  error,
  maxCount,
}: {
  photos: File[]
  onChange: (files: File[]) => void
  enabled: boolean
  loading: boolean
  error?: string
  maxCount: number
}) {
  const previews = useMemo(() => photos.map((f) => ({ file: f, url: URL.createObjectURL(f) })), [photos])
  useEffect(() => () => previews.forEach((p) => URL.revokeObjectURL(p.url)), [previews])

  if (loading) return null
  if (!enabled) {
    return (
      <p className="flex items-center gap-2 rounded border border-dashed border-line px-3 py-2 text-caption text-content-subtle">
        <ImageOff className="h-4 w-4" aria-hidden="true" />
        Photo upload is not configured on the server yet. Reports can still be submitted; describe what you saw in the text.
      </p>
    )
  }
  return (
    <div className="space-y-2">
      <label className="inline-flex cursor-pointer items-center gap-2 rounded border border-line bg-surface-raised px-3 py-2 text-label font-medium hover:bg-surface-sunken">
        <Camera className="h-4 w-4" aria-hidden="true" />
        Attach photos
        <input
          type="file"
          accept={PHOTO_TYPES.join(',')}
          capture="environment"
          multiple
          className="sr-only"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? [])
            onChange([...photos, ...picked].slice(0, maxCount))
            e.target.value = ''
          }}
        />
      </label>
      <span className="ml-2 text-caption text-content-subtle">JPEG, PNG or WebP, up to {maxCount}.</span>
      {error && <p className="text-caption text-sev-critical">{error}</p>}
      {previews.length > 0 && (
        <ul className="gv-stagger flex flex-wrap gap-2">
          {previews.map((p, i) => (
            <li key={p.url} className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt={p.file.name} loading="lazy" decoding="async" className="h-20 w-20 rounded border border-line object-cover" />
              <button
                type="button"
                aria-label={`Remove ${p.file.name}`}
                onClick={() => onChange(photos.filter((_, j) => j !== i))}
                className="absolute -right-1.5 -top-1.5 rounded-full bg-surface p-0.5 shadow ring-1 ring-line"
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ReportList({ kind, emptyText }: { kind: Kind; emptyText: string }) {
  const reports = useMyReports(kind)
  const districts = useOfficerProfile().data?.districts ?? []
  const nameOf = (id: string) => districtName(districts.find((d) => d.region_id === id) ?? { region_id: id })
  const [open, setOpen] = useState<string | null>(null)

  if (reports.isLoading) return <PanelLoading rows={4} />
  if (reports.isError) return <ErrorState message={apiErrorMessage(reports.error)} onRetry={() => reports.refetch()} />
  const rows = reports.data?.reports ?? []
  if (!rows.length) return <EmptyState title="Nothing submitted yet" description={emptyText} />

  return (
    <>
      <div className="mb-2 flex justify-end">
        <Button size="sm" variant="secondary" onClick={() => downloadReportsCsv(rows.map((r) => ({ ...r, district: nameOf(r.region_id) })))}>
          <Download className="h-4 w-4" /> Export CSV
        </Button>
      </div>
      <ul className="gv-stagger divide-y divide-line-subtle">
        {rows.map((r) => (
          <li key={r.report_id}>
            <button
              onClick={() => setOpen(r.report_id)}
              className="flex w-full flex-col gap-1 px-1 py-3 text-left transition-colors duration-gv hover:bg-surface-sunken sm:flex-row sm:items-center sm:justify-between"
            >
              <span className="min-w-0">
                <span className="block truncate text-label font-medium">{r.title || r.observation}</span>
                <span className="text-caption text-content-subtle">
                  {CATEGORY_LABEL[r.category ?? ''] ?? 'Report'} · {nameOf(r.region_id)} · submitted {formatDate(r.reported_at, true)}
                  {r.photo_count ? (
                    <span className="ml-1 inline-flex items-center gap-0.5"><Paperclip className="h-3 w-3" aria-label="Photos" />{r.photo_count}</span>
                  ) : null}
                  {r.document_count ? (
                    <span className="ml-1.5 inline-flex items-center gap-0.5"><FileText className="h-3 w-3" aria-label="Documents" />{r.document_count}</span>
                  ) : null}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {r.severity && <Badge tone={levelTone(r.severity)}>{r.severity}</Badge>}
                <ReportStatus status={r.verification_status} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <ReportDetail reportId={open} onClose={() => setOpen(null)} />
    </>
  )
}

/** A single photo link (signed URL first, proxied fallback). Galleries use PhotoGallery. */
export function PhotoThumb({ photo }: { photo: ReportPhoto }) {
  const { src, failed, onError } = usePhotoSrc(photo)
  if (failed) return <span className="flex h-24 w-24 items-center justify-center rounded border border-dashed border-line text-micro text-content-subtle">unavailable</span>
  if (!src) return <span className="gv-shimmer block h-24 w-24 rounded bg-surface-sunken" />
  // eslint-disable-next-line @next/next/no-img-element
  return <a href={src} target="_blank" rel="noreferrer"><img src={src} onError={onError} alt="Field photo" loading="lazy" decoding="async" className="h-24 w-24 rounded border border-line object-cover" /></a>
}

export function ReportDetail({
  reportId,
  onClose,
  footer,
}: {
  reportId: string | null
  onClose: () => void
  /** Extra controls under the report (the admin review form). */
  footer?: (report: OfficerReport) => ReactNode
}) {
  const q = useReport(reportId)
  const r = q.data?.report
  const toast = useToast()
  const districts = useOfficerProfile().data?.districts ?? []
  const remove = useDeleteReport()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  useEffect(() => setEditing(false), [reportId])
  const editable = r != null && isEditable(r)

  if (r && editing) {
    return (
      <Modal open={!!reportId} onOpenChange={(o) => !o && onClose()} title="Edit report" description={r.report_id}>
        <ReportForm kind={r.report_kind ?? 'field_report'} districts={districts} defaultRegion={r.region_id} editing={r} onDone={() => setEditing(false)} />
      </Modal>
    )
  }
  return (
    <Modal open={!!reportId} onOpenChange={(o) => !o && onClose()} title={r?.title || reportId || 'Report'} description={r ? `${r.report_id} · ${r.region_id}` : undefined}>
      <div className="space-y-4 p-4">
        {q.isLoading || !r ? (
          <PanelLoading rows={5} />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <ReportStatus status={r.verification_status} />
              <Badge>{CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? 'Report'}</Badge>
              {r.severity && <Badge tone={levelTone(r.severity)}>{r.severity}</Badge>}
              <span className="ml-auto flex flex-wrap gap-2">
                {editable && (
                  <Button size="sm" variant="secondary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" /> Edit</Button>
                )}
                {/* Once an operator has handled it, it is on record and can only be corrected. */}
                {editable && !r.triaged_at && (
                  <Button size="sm" variant="outline" onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" /> Delete</Button>
                )}
                <ExportPdfButton report={{ ...r, district: districtName(districts.find((d) => d.region_id === r.region_id) ?? r) }} />
              </span>
            </div>
            <ConfirmDialog
              open={deleting}
              onOpenChange={setDeleting}
              title="Delete this report?"
              description="Its photos and documents are deleted too. This cannot be undone."
              confirmLabel="Delete report"
              tone="danger"
              onConfirm={async () => {
                try {
                  await remove.mutateAsync(r.report_id)
                } catch (error) {
                  toast.error('Not deleted', apiErrorMessage(error))
                  throw error
                }
                toast.success('Report deleted', r.report_id)
                onClose()
              }}
            />
            <div className="rounded border border-line-subtle bg-surface-sunken/40 px-2 py-3">
              <ReportTimeline report={r} fmt={(d) => formatDate(d, true)} />
            </div>
            <dl className="grid gap-x-6 gap-y-2 text-caption sm:grid-cols-2">
              <div><dt className="text-content-subtle">Submitted</dt><dd>{formatDate(r.reported_at, true)}</dd></div>
              <div><dt className="text-content-subtle">Observed</dt><dd>{formatDate(r.observed_at, true)}</dd></div>
              <div><dt className="text-content-subtle">Location</dt><dd>{r.location_description || '—'}</dd></div>
              <div><dt className="text-content-subtle">Coordinates</dt><dd>{r.latitude != null ? `${r.latitude}, ${r.longitude}` : '—'}</dd></div>
            </dl>
            <div>
              <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Observations</h3>
              <p className="mt-1 whitespace-pre-wrap text-sm">{r.observation}</p>
              {r.notes && <p className="mt-2 whitespace-pre-wrap text-caption text-content-muted">{r.notes}</p>}
            </div>
            <PhotoGallery photos={r.photos ?? []} title={r.title || r.report_id} />
            <ReportDocuments documents={r.documents} />
            <div className="space-y-1 rounded border border-line-subtle bg-surface-sunken/50 p-3 text-caption">
              <h3 className="font-semibold">Review</h3>
              {r.triaged_at && (
                <p>
                  Operator {r.triaged_by} on {formatDate(r.triaged_at, true)}
                  {r.triage_notes ? `: ${r.triage_notes}` : ''}
                </p>
              )}
              {r.reviewed_at && (
                <p>
                  Administrator {r.reviewed_by} on {formatDate(r.reviewed_at, true)}
                  {r.review_notes ? `: ${r.review_notes}` : ''}
                </p>
              )}
              {!r.triaged_at && !r.reviewed_at && (
                <p className="text-content-subtle">
                  Not reviewed yet. An operator reviews it first and escalates it to an administrator if it needs a decision.
                </p>
              )}
            </div>
            {footer?.(r)}
          </>
        )}
      </div>
    </Modal>
  )
}

/** Under the coordinates: how to set them, and the area name found there. */
function LocationNote({ pin, place, outside }: { pin: ReportPin | null; place?: PlaceState; outside: boolean }) {
  let text: ReactNode = 'Click inside your district on the map above, use your location, or type coordinates.'
  let tone = 'text-content-subtle'
  if (pin && outside) {
    text = 'This point is outside your assigned districts. Pick a point inside one of them.'
    tone = 'text-sev-high'
  } else if (pin && place?.status === 'loading') {
    text = 'Finding the area name…'
  } else if (pin && place?.status === 'found') {
    text = (
      <>
        Area: <span className="font-medium text-content">{place.name}</span>
      </>
    )
    tone = 'text-content-muted'
  } else if (pin && place?.status === 'none') {
    text = 'No place name is known here. Describe the spot in Location details.'
  } else if (pin && place?.status === 'error') {
    text = 'The area name could not be looked up. Describe the spot in Location details.'
  }
  return (
    <p className={`-mt-2 inline-flex items-start gap-1.5 text-caption ${tone}`} role="status" aria-live="polite">
      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </p>
  )
}
