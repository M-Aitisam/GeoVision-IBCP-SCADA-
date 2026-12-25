'use client'

// My Inspections: tasks assigned to the officer (AI-detected, admin-created or
// their own approved discoveries), with navigation, accept/start, and the
// findings report with GPS position, optional land boundary and photographs.
import type { FeatureCollection } from 'geojson'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Bell, Camera, ClipboardCheck, Play, ThumbsUp } from 'lucide-react'
import FieldMapLazy from '@/components/fieldops/FieldMapLazy'
import {
  BasemapSwitch, GpsReadout, InspectionDetailBody, LocationTools, MarkerLegend, PriorityBadge, StatusBadge,
  draftToPayload, inspectionAreas, useGeolocation, useLocationDraft,
} from '@/components/fieldops/parts'
import OfficerShell from '@/components/officer/OfficerShell'
import { SectionTitle } from '@/components/officer/parts'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import {
  useMyInspection, useMyInspections, useOfficerAction, useOfficerBoundary, useOfficerNotifications,
} from '@/hooks/useFieldOps'
import { cn } from '@/lib/cn'
import {
  CONDITION_LABEL, HAZARD_LABEL, RESULT_LABEL, SOURCE_LABEL, formatDistance, gpsQuality, haversineM, markerKind, targetOf,
} from '@/lib/fieldops'
import { formatDate, localNow } from '@/lib/officer'
import { officerOpsApi, type InspectionDetail, type ReportIn } from '@/services/api/fieldOpsApi'
import { apiErrorMessage } from '@/utils/axios'

const SCOPES = [
  { key: 'all', label: 'All', scope: 'all' },
  { key: 'active', label: 'To do', scope: 'active' },
  { key: 'pending', label: 'Pending approval', scope: 'proposals', keep: (s: string) => s === 'pending_approval' },
  { key: 'approved', label: 'Approved', scope: 'proposals', keep: (s: string) => !['pending_approval', 'rejected', 'cancelled'].includes(s) },
  { key: 'rejected', label: 'Rejected', scope: 'all', keep: (s: string) => s === 'rejected' },
  { key: 'closed', label: 'Closed', scope: 'closed' },
] as const
type Tab = (typeof SCOPES)[number]
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

function Notifications() {
  const notes = useOfficerNotifications()
  const mark = useOfficerAction((ids?: number[]) => officerOpsApi.markRead(ids))
  const unread = (notes.data?.notifications ?? []).filter((n) => !n.read_at)
  if (!unread.length) return null
  return (
    <Panel>
      <SectionTitle action={<Button size="sm" variant="ghost" onClick={() => mark.mutate(undefined)}>Mark all read</Button>}>
        <span className="inline-flex items-center gap-1.5"><Bell className="h-4 w-4 text-brand" /> {unread.length} new</span>
      </SectionTitle>
      <ul className="space-y-1 text-caption">
        {unread.slice(0, 6).map((n) => (
          <li key={n.id} className="flex justify-between gap-2">
            <span>{n.message}</span><span className="shrink-0 text-content-subtle">{formatDate(n.created_at, true)}</span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function ReportForm({ inspection, gps, onDone }: { inspection: InspectionDetail; gps: ReturnType<typeof useGeolocation>; onDone: () => void }) {
  const toast = useToast()
  const tools = useLocationDraft()
  const [basemap, setBasemap] = useState<BasemapStyle>('hybrid')
  const [focus, setFocus] = useState<{ key: string; lat: number; lon: number; zoom: number } | null>(null)
  const [form, setForm] = useState({
    observed_at: localNow(), observed_condition: '', severity: '', verification_result: '',
    drought_findings: '', flood_findings: '', stress_findings: '', notes: '',
  })
  const [photos, setPhotos] = useState<File[]>([])
  const boundary = useOfficerBoundary(inspection.region_id)
  const submit = useOfficerAction(async (body: ReportIn) => {
    const res = await officerOpsApi.report(inspection.inspection_id, body)
    const photoErrors: string[] = []
    for (const f of photos) {
      try {
        await officerOpsApi.uploadEvidence(inspection.inspection_id, f, { latitude: body.location.latitude, longitude: body.location.longitude })
      } catch (err) {
        photoErrors.push(`${f.name}: ${apiErrorMessage(err)}`)
      }
    }
    return { ...res, photoErrors }
  })

  // Start from the officer's GPS fix when there is one.
  useEffect(() => {
    if (gps.fix && !tools.draft.pin) {
      tools.setDraft((d) => ({ ...d, pin: { lat: gps.fix!.lat, lon: gps.fix!.lon }, source: 'gps', accuracy: gps.fix!.accuracy }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gps.fix])

  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  const quality = tools.draft.source === 'gps' ? gpsQuality(tools.draft.accuracy) : null
  const ready = Boolean(tools.draft.pin) && form.observed_condition && form.verification_result
  const send = () => {
    const { location, boundary: poly } = draftToPayload(tools.draft)
    if (!location || location.position_source === 'locality') return
    submit.mutate({
      observed_at: new Date(form.observed_at).toISOString(), location, boundary: poly,
      observed_condition: form.observed_condition, severity: form.severity || null,
      drought_findings: form.drought_findings || null, flood_findings: form.flood_findings || null,
      stress_findings: form.stress_findings || null, notes: form.notes || null,
      verification_result: form.verification_result,
    }, {
      onSuccess: (r) => {
        toast.success('Findings submitted', r.photoErrors.length ? `${r.photoErrors.length} photo(s) not saved: ${r.photoErrors[0]}` : 'Sent for review.')
        onDone()
      },
      onError: (err) => toast.error('Not submitted', apiErrorMessage(err)),
    })
  }

  return (
    <div className="space-y-3 border-t border-line-subtle pt-4">
      <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Field findings</h3>
      <div className="flex flex-wrap items-center gap-2"><BasemapSwitch value={basemap} onChange={setBasemap} /></div>
      <div className="h-72 overflow-hidden rounded border border-line">
        <FieldMapLazy basemap={basemap} boundaries={boundaries} areas={inspectionAreas([inspection], inspection.inspection_id, markerKind)}
          mode={tools.mode} onMapClick={tools.onMapClick} pin={tools.draft.pin} onPinDrag={tools.onPinDrag} ring={tools.draft.ring}
          gps={gps.fix ? { lat: gps.fix.lat, lon: gps.fix.lon, accuracy: gps.fix.accuracy } : null} focus={focus}
          ariaLabel="Where you inspected" />
      </div>
      <LocationTools draft={tools.draft} setDraft={tools.setDraft} mode={tools.mode} setMode={tools.setMode} gps={gps.fix}
        onFocus={(lat, lon, zoom) => setFocus({ key: `${lat},${lon},${Date.now()}`, lat, lon, zoom })} />
      {quality === 'poor' && (
        <p className="rounded border border-sev-high/30 bg-sev-high-soft px-2 py-1.5 text-caption text-sev-high">
          Your GPS fix is poor (±{Math.round(tools.draft.accuracy ?? 0)} m). Drag the pin to where you actually stood; the report will record that it was adjusted.
        </p>
      )}
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) send() }}>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Inspected at" required>
            {({ id }) => <Input id={id} type="datetime-local" value={form.observed_at} max={localNow()} onChange={(e) => setForm({ ...form, observed_at: e.target.value })} />}
          </Field>
          <Field label="Observed condition" required>
            {({ id }) => (
              <Select id={id} value={form.observed_condition} onChange={(e) => setForm({ ...form, observed_condition: e.target.value })}>
                <option value="">Choose…</option>
                {Object.entries(CONDITION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Verification result" required hint="Does the ground match what was suspected?">
            {({ id }) => (
              <Select id={id} value={form.verification_result} onChange={(e) => setForm({ ...form, verification_result: e.target.value })}>
                <option value="">Choose…</option>
                {Object.entries(RESULT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Severity">
            {({ id }) => (
              <Select id={id} value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value })}>
                <option value="">—</option>
                {['low', 'moderate', 'high', 'critical'].map((s) => <option key={s} value={s}>{s}</option>)}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Drought findings">{({ id }) => <Textarea id={id} rows={2} maxLength={4000} value={form.drought_findings} onChange={(e) => setForm({ ...form, drought_findings: e.target.value })} />}</Field>
        <Field label="Flood findings">{({ id }) => <Textarea id={id} rows={2} maxLength={4000} value={form.flood_findings} onChange={(e) => setForm({ ...form, flood_findings: e.target.value })} />}</Field>
        <Field label="Agricultural stress observations">{({ id }) => <Textarea id={id} rows={2} maxLength={4000} value={form.stress_findings} onChange={(e) => setForm({ ...form, stress_findings: e.target.value })} />}</Field>
        <Field label="Notes">{({ id }) => <Textarea id={id} rows={2} maxLength={4000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />}</Field>
        <Field label="Photographs" hint="JPEG, PNG or WebP up to 5 MB each; tagged with the reported position.">
          {({ id }) => (
            <label htmlFor={id} className="flex cursor-pointer items-center gap-2 rounded border border-dashed border-line px-3 py-2 text-caption hover:bg-surface-sunken">
              <Camera className="h-4 w-4" /> {photos.length ? `${photos.length} photo(s) selected` : 'Take or choose photos'}
              <input id={id} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple className="sr-only"
                onChange={(e) => setPhotos(Array.from(e.target.files ?? []).filter((f) => PHOTO_TYPES.includes(f.type) && f.size <= 5 * 1024 * 1024).slice(0, 10))} />
            </label>
          )}
        </Field>
        <Button type="submit" disabled={!ready} loading={submit.isPending} className="w-full"><ClipboardCheck className="h-4 w-4" /> Submit findings</Button>
      </form>
    </div>
  )
}

function EvidenceUpload({ inspection, gps }: { inspection: InspectionDetail; gps: ReturnType<typeof useGeolocation> }) {
  const toast = useToast()
  const up = useOfficerAction(async (files: File[]) => {
    for (const f of files) await officerOpsApi.uploadEvidence(inspection.inspection_id, f, { latitude: gps.fix?.lat, longitude: gps.fix?.lon })
  })
  return (
    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-line px-2.5 py-1 text-caption font-medium hover:bg-surface-sunken">
      <Camera className="h-3.5 w-3.5" /> {up.isPending ? 'Uploading…' : 'Add photos'}
      <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple className="sr-only" disabled={up.isPending}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          up.mutate(files, { onSuccess: () => toast.success('Photos saved'), onError: (err) => toast.error('Photo not saved', apiErrorMessage(err)) })
        }} />
    </label>
  )
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const toast = useToast()
  const q = useMyInspection(id)
  const [gpsOn, setGpsOn] = useState(false)
  const gps = useGeolocation(gpsOn)
  const [basemap, setBasemap] = useState<BasemapStyle>('hybrid')
  const [reporting, setReporting] = useState(false)
  const boundary = useOfficerBoundary(q.data?.inspection.region_id ?? null)
  const act = useOfficerAction(({ action }: { action: 'accept' | 'start' }) =>
    action === 'accept' ? officerOpsApi.accept(id) : officerOpsApi.start(id))

  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  if (q.isLoading) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
  const i = q.data!.inspection
  const target = targetOf(i)
  const canReport = ['accepted', 'in_progress'].includes(i.status)
  const canPhoto = ['pending_approval', 'accepted', 'in_progress', 'submitted'].includes(i.status)
  const run = (action: 'accept' | 'start') => act.mutate({ action }, {
    onSuccess: () => toast.success(action === 'accept' ? 'Task accepted' : 'Inspection started'),
    onError: (err) => toast.error('Not updated', apiErrorMessage(err)),
  })

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
      <Panel flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
          <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" /> All inspections</Button>
          <BasemapSwitch value={basemap} onChange={setBasemap} />
        </div>
        <div className="h-[55vh] min-h-[360px]">
          <FieldMapLazy basemap={basemap} boundaries={boundaries}
            areas={inspectionAreas([i], i.inspection_id, markerKind)}
            markers={target ? [{ id: i.inspection_id, lat: target.lat, lon: target.lon, kind: markerKind(i), label: i.title, approximate: !target.exact }] : []}
            selectedId={i.inspection_id}
            gps={gps.fix ? { lat: gps.fix.lat, lon: gps.fix.lon, accuracy: gps.fix.accuracy } : null}
            focus={target ? { key: i.inspection_id, lat: target.lat, lon: target.lon, zoom: target.exact ? (i.area_ha && i.area_ha > 2000 ? 11 : 14) : 9 } : null}
            ariaLabel={`Map of inspection ${i.inspection_id}`} />
        </div>
        <div className="border-t border-line-subtle px-3 py-2"><MarkerLegend /></div>
      </Panel>
      <div className="space-y-4">
        <Panel className="gv-panel-right">
          <SectionTitle>{i.title}</SectionTitle>
          <p className="mb-3 text-micro text-content-subtle">{i.inspection_id}</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {i.status === 'assigned' && <Button size="sm" onClick={() => run('accept')} loading={act.isPending}><ThumbsUp className="h-4 w-4" /> Accept task</Button>}
            {i.status === 'accepted' && <Button size="sm" onClick={() => run('start')} loading={act.isPending}><Play className="h-4 w-4" /> Start inspection</Button>}
            {canReport && !reporting && <Button size="sm" variant="secondary" onClick={() => setReporting(true)}><ClipboardCheck className="h-4 w-4" /> Report findings</Button>}
            {canPhoto && <EvidenceUpload inspection={i} gps={gps} />}
          </div>
          <GpsReadout fix={gps.fix} error={gps.error} waiting={gps.waiting} active={gpsOn} onToggle={() => setGpsOn((v) => !v)}
            target={target ? { ...target, label: i.title } : null} />
          {reporting && canReport && <ReportForm inspection={i} gps={gps} onDone={() => setReporting(false)} />}
        </Panel>
        <Panel className="gv-panel-right">
          <InspectionDetailBody inspection={i} />
        </Panel>
      </div>
    </div>
  )
}

function List({ onOpen }: { onOpen: (id: string) => void }) {
  const [tab, setTab] = useState<Tab>(SCOPES[0])
  const list = useMyInspections(tab.scope)
  const [gpsOn, setGpsOn] = useState(false)
  const gps = useGeolocation(gpsOn)
  const rows = (list.data?.inspections ?? []).filter((i) => !('keep' in tab) || tab.keep(i.status))
  return (
    <div className="space-y-4">
      <Notifications />
      <Panel flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
          <div role="tablist" aria-label="Which inspections" className="flex flex-wrap gap-1">
            {SCOPES.map((s) => (
              <button key={s.key} role="tab" aria-selected={tab.key === s.key} onClick={() => setTab(s)}
                className={cn('gv-press rounded-sm px-2.5 py-1 text-caption font-medium', tab.key === s.key ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken')}>
                {s.label}
              </button>
            ))}
          </div>
          <Link href="/officer/explore" className="ml-auto text-caption font-medium text-brand hover:underline">New inspection</Link>
          <Button size="sm" variant="ghost" onClick={() => setGpsOn((v) => !v)}>
            {gpsOn ? (gps.fix ? `GPS ±${Math.round(gps.fix.accuracy ?? 0)} m` : 'Locating…') : 'Show distances'}
          </Button>
        </div>
        {gps.error && <p role="alert" className="px-4 py-2 text-caption text-sev-high">{gps.error}</p>}
        {list.isLoading ? <PanelLoading rows={6} /> : list.isError ? <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} /> : rows.length === 0 ? (
          <EmptyState title="Nothing here" description={tab.key === 'active' ? 'No inspection is assigned to you right now. New assignments appear here and in your notifications.' : 'No inspections in this list.'} />
        ) : (
          <ul className="divide-y divide-line-subtle">
            {rows.map((i) => {
              const t = targetOf(i)
              const d = t && gps.fix ? haversineM(gps.fix.lat, gps.fix.lon, t.lat, t.lon) : null
              const overdue = i.due_at && new Date(i.due_at) < new Date() && ['assigned', 'accepted', 'in_progress'].includes(i.status)
              return (
                <li key={i.inspection_id}>
                  <button onClick={() => onOpen(i.inspection_id)} className="w-full px-4 py-3 text-left transition-colors duration-gv hover:bg-surface-sunken">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{i.title}</span>
                      <StatusBadge status={i.status} />
                      <PriorityBadge priority={i.priority} />
                      {overdue && <Badge tone="critical">overdue</Badge>}
                    </span>
                    <span className="mt-0.5 block text-caption text-content-subtle">
                      {SOURCE_LABEL[i.source]} · {HAZARD_LABEL[i.hazard] ?? i.hazard} · {i.district ?? i.region_id}
                      {i.due_at && ` · due ${formatDate(i.due_at, true)}`}
                      {d != null && ` · ${formatDistance(d)} away${t && !t.exact ? ' (district centre)' : ''}`}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}

function Inspections() {
  const search = useSearchParams()
  const router = useRouter()
  const id = search.get('id')
  const open = (next: string | null) => {
    const params = new URLSearchParams(search.toString())
    if (next) params.set('id', next)
    else params.delete('id')
    router.replace(`/officer/inspections${params.toString() ? `?${params}` : ''}`)
  }
  return id ? <Detail id={id} onBack={() => open(null)} /> : <List onOpen={open} />
}

export default function InspectionsPage() {
  return (
    <OfficerShell title="My Inspections">
      <Inspections />
    </OfficerShell>
  )
}
