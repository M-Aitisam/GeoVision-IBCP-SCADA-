'use client'

// FIELD OPERATIONS MANAGEMENT.
//
// One place for the three ways an inspection comes to exist — AI/satellite
// detections, administrator assignments and officer discoveries — and for
// following them through to verification. Every action goes through
// /field-ops (require_admin); the backend and the database re-check location,
// district and assignment rules, so nothing here is the security boundary.
import type { FeatureCollection } from 'geojson'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  BrainCircuit, CheckCircle2, ClipboardList, LayoutGrid, MapPinned, Plus, RefreshCw, Settings2, Users, XCircle,
} from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import AdminNav from '@/app/admin/components/AdminNav'
import FieldMapLazy from '@/components/fieldops/FieldMapLazy'
import type { FieldMarker } from '@/components/fieldops/FieldMap'
import {
  BasemapSwitch, EnvironmentList, InspectionDetailBody, LocationTools, MarkerLegend, PriorityBadge, StatusBadge,
  draftToPayload, inspectionAreas, useGeolocation, useLocationDraft, GpsReadout,
} from '@/components/fieldops/parts'
import Sheet from '@/components/intelligence/Sheet'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import Metric from '@/components/ui/Metric'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import {
  useAdminAction, useAdminBoundary, useAdminEnvironment, useAdminReference, useDetection, useDetections,
  useOfficerOptions, useOpsDetail, useOpsList, useOpsSettings, useOpsSummary,
} from '@/hooks/useFieldOps'
import { useFloodExtent } from '@/hooks/useGeovision'
import { cn } from '@/lib/cn'
import { HAZARD_LABEL, SOURCE_LABEL, STATUS_LABEL, formatArea, formatDistance, markerKind } from '@/lib/fieldops'
import { formatDate } from '@/lib/officer'
import { adminOpsApi, type CreateInspectionIn, type FieldOpsSettings, type InspectionDetail, type LocateResult } from '@/services/api/fieldOpsApi'
import officerApi from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const TABS = [
  { key: 'overview', label: 'Overview', icon: LayoutGrid },
  { key: 'inspections', label: 'Inspections', icon: ClipboardList },
  { key: 'create', label: 'Create inspection', icon: Plus },
  { key: 'ai', label: 'AI candidates', icon: BrainCircuit },
  { key: 'settings', label: 'Settings', icon: Settings2 },
] as const
type TabKey = (typeof TABS)[number]['key']

function useDistricts() {
  return useQuery({ queryKey: ['fieldops-admin', 'districts'], queryFn: officerApi.allDistricts, staleTime: Infinity })
}

// ============================================================ detail sheet
function ActionPanel({ i }: { i: InspectionDetail }) {
  const toast = useToast()
  const officers = useOfficerOptions(i.region_id)
  const [officer, setOfficer] = useState(i.assigned_to ?? '')
  const [remarks, setRemarks] = useState('')
  const [priority, setPriority] = useState(i.priority)
  const [due, setDue] = useState('')
  const act = useAdminAction(async (fn: () => Promise<unknown>) => fn())
  const run = (label: string, fn: () => Promise<unknown>) =>
    act.mutate(fn, { onSuccess: () => { toast.success(label); setRemarks('') }, onError: (e) => toast.error(`${label} failed`, apiErrorMessage(e)) })
  const officerSelect = (
    <Field label="Field officer" hint={officers.data && officers.data.officers.length === 0 ? 'No active officer is assigned to this district.' : 'Officers assigned to this district, with their open tasks.'}>
      {({ id }) => (
        <Select id={id} value={officer} onChange={(e) => setOfficer(e.target.value)}>
          <option value="">Choose…</option>
          {(officers.data?.officers ?? []).map((o) => <option key={o.id} value={o.id}>{o.full_name || o.username} — {o.open_tasks} open</option>)}
        </Select>
      )}
    </Field>
  )
  const remarksField = (label = 'Remarks') => (
    <Field label={label}>{({ id }) => <Textarea id={id} rows={2} maxLength={2000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />}</Field>
  )
  const needsRemarks = remarks.trim().length < 3

  return (
    <div className="space-y-3 border-t border-line-subtle pt-4 text-caption">
      <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Actions</h3>
      {(i.status === 'pending_approval' || i.status === 'created') && (
        <>
          {officerSelect}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Priority">{({ id }) => (
              <Select id={id} value={priority} onChange={(e) => setPriority(e.target.value as typeof priority)}>
                {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}
              </Select>)}</Field>
            <Field label="Deadline">{({ id }) => <Input id={id} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />}</Field>
          </div>
          {remarksField()}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={!officer} loading={act.isPending} onClick={() => run('Approved and assigned', () =>
              adminOpsApi.approve(i.inspection_id, { officer_id: officer, priority, due_at: due ? new Date(due).toISOString() : null, remarks: remarks || undefined }))}>
              <CheckCircle2 className="h-4 w-4" /> Approve &amp; assign
            </Button>
            {i.status === 'pending_approval' && (
              <Button size="sm" variant="danger" disabled={needsRemarks} loading={act.isPending} onClick={() => run('Rejected', () => adminOpsApi.reject(i.inspection_id, remarks))}>
                <XCircle className="h-4 w-4" /> Reject
              </Button>
            )}
          </div>
        </>
      )}
      {['assigned', 'accepted', 'in_progress'].includes(i.status) && (
        <>
          {officerSelect}
          {remarksField('Reason')}
          <Button size="sm" variant="secondary" disabled={!officer || officer === i.assigned_to || needsRemarks} loading={act.isPending}
            onClick={() => run('Reassigned', () => adminOpsApi.reassign(i.inspection_id, officer, remarks))}>
            <Users className="h-4 w-4" /> Reassign
          </Button>
        </>
      )}
      {['submitted', 'under_review'].includes(i.status) && (
        <>
          {remarksField('Review notes (required to reject or return)')}
          <div className="flex flex-wrap gap-2">
            {i.status === 'submitted' && <Button size="sm" variant="secondary" loading={act.isPending} onClick={() => run('Review started', () => adminOpsApi.review(i.inspection_id, 'start_review', remarks || undefined))}>Start review</Button>}
            <Button size="sm" loading={act.isPending} onClick={() => run('Verified', () => adminOpsApi.review(i.inspection_id, 'verify', remarks || undefined))}><CheckCircle2 className="h-4 w-4" /> Verify</Button>
            <Button size="sm" variant="secondary" disabled={needsRemarks} loading={act.isPending} onClick={() => run('Returned to officer', () => adminOpsApi.review(i.inspection_id, 'return', remarks))}>Return for more evidence</Button>
            <Button size="sm" variant="danger" disabled={needsRemarks} loading={act.isPending} onClick={() => run('Rejected', () => adminOpsApi.review(i.inspection_id, 'reject', remarks))}>Reject</Button>
          </div>
        </>
      )}
      {['created', 'pending_approval', 'assigned', 'accepted', 'in_progress'].includes(i.status) && (
        <div className="border-t border-line-subtle pt-3">
          <Button size="sm" variant="ghost" disabled={needsRemarks} loading={act.isPending}
            title={needsRemarks ? 'Write a reason in Remarks first' : undefined}
            onClick={() => run('Cancelled', () => adminOpsApi.cancel(i.inspection_id, remarks))}>
            Cancel inspection{needsRemarks ? ' (needs a reason)' : ''}
          </Button>
        </div>
      )}
      {['verified', 'rejected', 'cancelled'].includes(i.status) && <p className="text-content-subtle">This inspection is closed. Its history and evidence are kept unchanged.</p>}
    </div>
  )
}

function DetailSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useOpsDetail(id)
  const [basemap, setBasemap] = useState<BasemapStyle>('hybrid')
  const i = q.data?.inspection
  const boundary = useAdminBoundary(i?.region_id ?? null)
  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  const target = i ? (i.latitude != null ? { lat: i.latitude, lon: i.longitude as number, exact: true } : i.district_lat != null ? { lat: i.district_lat, lon: i.district_lon as number, exact: false } : null) : null
  return (
    <Sheet open={!!id} onClose={onClose} eyebrow={i ? `${SOURCE_LABEL[i.source]} · ${i.inspection_id}` : 'Inspection'} title={i?.title ?? 'Loading…'}
      subtitle={i ? `${i.district ?? i.region_id} · ${HAZARD_LABEL[i.hazard] ?? i.hazard}` : undefined}>
      {q.isLoading ? <PanelLoading rows={6} /> : q.isError ? <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} /> : i ? (
        <div className="space-y-4">
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <div className="h-64 overflow-hidden rounded border border-line">
            <FieldMapLazy basemap={basemap} boundaries={boundaries} areas={inspectionAreas([i], i.inspection_id, markerKind)}
              markers={target ? [{ id: i.inspection_id, lat: target.lat, lon: target.lon, kind: markerKind(i), label: i.title, approximate: !target.exact }] : []}
              focus={target ? { key: i.inspection_id, lat: target.lat, lon: target.lon, zoom: target.exact ? (i.area_ha && i.area_ha > 2000 ? 11 : 14) : 8 } : null}
              selectedId={i.inspection_id} ariaLabel="Inspection location" />
          </div>
          <InspectionDetailBody inspection={i} />
          <ActionPanel key={`${i.inspection_id}:${i.status}:${i.assigned_to}`} i={i} />
        </div>
      ) : null}
    </Sheet>
  )
}

// ============================================================ overview
function Overview({ onOpen }: { onOpen: (id: string) => void }) {
  const s = useOpsSummary()
  const [basemap, setBasemap] = useState<BasemapStyle>('default')
  const [kindFilter, setKindFilter] = useState<string>('all')
  if (s.isLoading) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (s.isError) return <ErrorState message={apiErrorMessage(s.error)} onRetry={() => s.refetch()} />
  const d = s.data!
  const markers: FieldMarker[] = d.points.flatMap((p) => p.lat != null && p.lon != null ? [{
    id: p.inspection_id, lat: p.lat, lon: p.lon, kind: markerKind(p), approximate: p.precision === 'district',
    label: `${p.title} · ${STATUS_LABEL[p.status] ?? p.status} · ${p.district ?? p.region_id}`,
  }] : []).filter((m) => kindFilter === 'all' || m.kind === kindFilter)
  const t = d.totals

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Metric label="Inspection locations" value={t.inspections} />
        <Metric label="AI-generated" value={t.ai_generated} hint={`${d.detections.candidate + d.detections.tasked} detections · ${d.detections.dismissed} dismissed`} />
        <Metric label="Admin-created" value={t.admin_created} />
        <Metric label="Officer-discovered" value={t.officer_discovered} />
        <Metric label="Pending approval" value={t.pending_approval} />
        <Metric label="Active in field" value={t.active} />
        <Metric label="Awaiting review" value={t.awaiting_review} />
        <Metric label="Completed (verified)" value={t.completed} />
        <Metric label="Rejected" value={t.rejected} />
        <Metric label="Cancelled" value={t.cancelled} />
      </div>

      <Panel flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
          <MapPinned className="h-4 w-4 text-content-subtle" />
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <Select aria-label="Marker type" value={kindFilter} onChange={(e) => setKindFilter(e.target.value)} className="ml-auto h-8 w-48">
            <option value="all">All marker types</option>
            <option value="ai">AI-generated (in field)</option>
            <option value="admin">Admin-created (in field)</option>
            <option value="officer">Officer-discovered (in field)</option>
            <option value="pending">Pending</option>
            <option value="completed">Completed</option>
            <option value="closed">Rejected / cancelled</option>
          </Select>
          <span className="text-caption text-content-subtle">checked {formatDate(d.checked_at, true)}</span>
        </div>
        <div className="h-[56vh] min-h-[380px]">
          {d.points.length === 0 ? (
            <EmptyState title="No inspections yet" description="Run an AI scan, create an inspection, or wait for an officer's discovery." />
          ) : (
            <FieldMapLazy basemap={basemap} markers={markers} onMarkerClick={onOpen}
              focus={markers.length ? { key: 'all', lat: 30.0, lon: 70.0, zoom: 5.5 } : null} ariaLabel="All inspection locations" />
          )}
        </div>
        <div className="border-t border-line-subtle px-3 py-2"><MarkerLegend /></div>
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel flush>
          <PanelHeader title="District coverage" subtitle="Districts with officers or inspections" />
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-caption">
              <thead className="sticky top-0 border-b border-line bg-surface text-left text-content-subtle">
                <tr><th className="px-3 py-2 font-medium">District</th><th className="font-medium">Officers</th><th className="font-medium">Total</th><th className="font-medium">Pending</th><th className="font-medium">Active</th><th className="font-medium">Review</th><th className="pr-3 font-medium">Verified</th></tr>
              </thead>
              <tbody>
                {d.coverage.map((c) => (
                  <tr key={c.region_id} className="border-b border-line-subtle">
                    <td className="px-3 py-1.5"><span className="font-medium">{c.district ?? c.region_id}</span><span className="block text-micro text-content-subtle">{c.province}</span></td>
                    <td>{c.officers === 0 ? <Badge tone="high">none</Badge> : c.officers}</td>
                    <td className="gv-numeric">{c.total}</td><td className="gv-numeric">{c.pending}</td><td className="gv-numeric">{c.active}</td>
                    <td className="gv-numeric">{c.awaiting_review}</td><td className="gv-numeric pr-3">{c.verified}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel flush>
          <PanelHeader title="Officer workload" subtitle="Open tasks per field officer" />
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-caption">
              <thead className="sticky top-0 border-b border-line bg-surface text-left text-content-subtle">
                <tr><th className="px-3 py-2 font-medium">Officer</th><th className="font-medium">Districts</th><th className="font-medium">Active</th><th className="font-medium">Overdue</th><th className="font-medium">Review</th><th className="pr-3 font-medium">Verified</th></tr>
              </thead>
              <tbody>
                {d.workload.map((w) => (
                  <tr key={w.id} className="border-b border-line-subtle">
                    <td className="px-3 py-1.5"><span className="font-medium">{w.full_name || w.username}</span>{!w.is_active && <Badge tone="neutral" className="ml-1">inactive</Badge>}</td>
                    <td>{w.region_ids.length}</td><td className="gv-numeric">{w.active}</td>
                    <td>{w.overdue ? <Badge tone="critical">{w.overdue}</Badge> : 0}</td>
                    <td className="gv-numeric">{w.awaiting_review}</td><td className="gv-numeric pr-3">{w.verified}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </div>
  )
}

// ============================================================ inspections list
function Inspections({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState('pending_approval,created')
  const [source, setSource] = useState('')
  const [region, setRegion] = useState('')
  const districts = useDistricts()
  const list = useOpsList({ status: status || undefined, source: source || undefined, region_id: region || undefined })
  const rows = list.data?.inspections ?? []
  return (
    <Panel flush>
      <PanelHeader title="Inspections" subtitle={list.data ? `${rows.length} shown` : undefined}
        actions={
          <div className="flex flex-wrap gap-2">
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-48">
              <option value="">All statuses</option>
              <option value="pending_approval,created">Needs approval / officer</option>
              <option value="assigned,accepted,in_progress">Active in field</option>
              <option value="submitted,under_review">Awaiting review</option>
              <option value="verified">Verified</option>
              <option value="rejected,cancelled">Rejected / cancelled</option>
            </Select>
            <Select aria-label="Origin" value={source} onChange={(e) => setSource(e.target.value)} className="h-8 w-40">
              <option value="">All origins</option>
              <option value="ai">AI-detected</option><option value="admin">Admin-created</option><option value="officer">Officer-discovered</option>
            </Select>
            <Select aria-label="District" value={region} onChange={(e) => setRegion(e.target.value)} className="h-8 w-52">
              <option value="">All districts</option>
              {(districts.data?.districts ?? []).map((d) => <option key={d.region_id} value={d.region_id}>{d.district} ({d.province})</option>)}
            </Select>
          </div>
        } />
      {list.isLoading ? <PanelLoading rows={6} /> : list.isError ? <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} /> : rows.length === 0 ? (
        <EmptyState title="No inspections" description="Nothing matches these filters." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-caption">
            <thead className="border-b border-line text-left text-content-subtle">
              <tr><th className="px-4 py-2 font-medium">Inspection</th><th className="font-medium">Origin</th><th className="font-medium">District</th><th className="font-medium">Officer</th><th className="font-medium">Area</th><th className="font-medium">Priority</th><th className="font-medium">Updated</th><th className="pr-4 font-medium">Status</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.inspection_id} onClick={() => onOpen(r.inspection_id)} className="cursor-pointer border-b border-line-subtle transition-colors duration-gv hover:bg-surface-sunken">
                  <td className="px-4 py-2"><span className="block font-medium">{r.title}</span><span className="text-content-subtle">{r.inspection_id} · {HAZARD_LABEL[r.hazard] ?? r.hazard}</span></td>
                  <td>{SOURCE_LABEL[r.source]}</td>
                  <td>{r.district ?? r.region_id}</td>
                  <td>{r.assigned_name || r.assigned_username || '—'}</td>
                  <td>{r.precision === 'district' ? 'district-level' : formatArea(r.area_ha)}</td>
                  <td><PriorityBadge priority={r.priority} /></td>
                  <td>{formatDate(r.updated_at, true)}</td>
                  <td className="pr-4"><StatusBadge status={r.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

// ============================================================ create
function Create({ onCreated }: { onCreated: (id: string) => void }) {
  const toast = useToast()
  const districts = useDistricts()
  const reference = useAdminReference()
  const [province, setProvince] = useState('')
  const [region, setRegion] = useState('')
  const [basemap, setBasemap] = useState<BasemapStyle>('hybrid')
  const [showFlood, setShowFlood] = useState(false)
  const [gpsOn, setGpsOn] = useState(false)
  const gps = useGeolocation(gpsOn)
  const tools = useLocationDraft()
  const [focus, setFocus] = useState<{ key: string; lat: number; lon: number; zoom: number } | null>(null)
  const [where, setWhere] = useState<LocateResult | null>(null)
  const [form, setForm] = useState({ hazard: 'crop_stress', title: '', instructions: '', priority: 'normal', due: '', officer: '' })
  const [dup, setDup] = useState<string | null>(null)
  const [dupRemarks, setDupRemarks] = useState('')
  const boundary = useAdminBoundary(region || null)
  const officers = useOfficerOptions(region || null)
  const env = useAdminEnvironment(region || null, tools.draft.pin?.lat, tools.draft.pin?.lon)
  const flood = useFloodExtent({})
  const create = useAdminAction((body: CreateInspectionIn) => adminOpsApi.create(body))

  const provinces = useMemo(() => Array.from(new Set((districts.data?.districts ?? []).map((d) => d.province).filter(Boolean))).sort() as string[], [districts.data])
  const inProvince = (districts.data?.districts ?? []).filter((d) => !province || d.province === province)
  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  const floodFc = useMemo<FeatureCollection | null>(() => {
    if (!showFlood || !flood.data) return null
    const fc = (flood.data as unknown as { geojson?: FeatureCollection }).geojson
    if (!fc) return null
    return region ? { ...fc, features: fc.features.filter((f) => (f.properties as Record<string, unknown>)?.region_id === region) } : fc
  }, [flood.data, showFlood, region])

  // The pin decides the district when none is chosen, and is checked against the chosen one.
  useEffect(() => {
    const pin = tools.draft.pin
    if (!pin) { setWhere(null); return }
    let cancelled = false
    adminOpsApi.locate(pin.lat, pin.lon, region || null).then((r) => {
      if (cancelled) return
      setWhere(r)
      if (!region && r.district) setRegion(r.district.region_id)
    }).catch(() => !cancelled && setWhere(null))
    return () => { cancelled = true }
  }, [tools.draft.pin, region])
  useEffect(() => { setForm((f) => ({ ...f, officer: '' })) }, [region])

  const containment = where?.containment?.status
  const blocked = containment === 'other_district' || containment === 'outside'
  const { location, boundary: poly } = draftToPayload(tools.draft)
  const ready = Boolean(region) && Boolean(location || poly) && !blocked && form.title.trim().length >= 3

  const submit = (allowDuplicate = false) => {
    create.mutate({
      region_id: region, hazard: form.hazard, title: form.title.trim(), instructions: form.instructions || null,
      priority: form.priority, due_at: form.due ? new Date(form.due).toISOString() : null, officer_id: form.officer || null,
      location, boundary: poly, locality_id: tools.draft.localityId, allow_duplicate: allowDuplicate,
      remarks: allowDuplicate ? dupRemarks : null,
    }, {
      onSuccess: ({ inspection }) => {
        toast.success('Inspection created', form.officer ? 'The officer has been notified.' : 'No officer chosen yet: it waits under Inspections → Needs approval / officer.')
        tools.reset(); setDup(null); setDupRemarks('')
        setForm({ ...form, title: '', instructions: '', due: '' })
        onCreated(inspection.inspection_id)
      },
      onError: (err) => {
        const detail = (err as { response?: { status?: number; data?: { detail?: { duplicate_of?: string } } } })?.response
        if (detail?.status === 409 && detail.data?.detail?.duplicate_of) setDup(detail.data.detail.duplicate_of)
        toast.error('Not created', apiErrorMessage(err))
      },
    })
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
      <Panel flush>
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
          <Select aria-label="Province" value={province} onChange={(e) => { setProvince(e.target.value); setRegion('') }} className="h-8 w-48">
            <option value="">All provinces</option>
            {provinces.map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
          <Select aria-label="District" value={region} onChange={(e) => setRegion(e.target.value)} className="h-8 w-56">
            <option value="">Choose district (or place a pin)</option>
            {inProvince.map((d) => <option key={d.region_id} value={d.region_id}>{d.district}</option>)}
          </Select>
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <label className="flex items-center gap-1.5 text-caption text-content-muted">
            <input type="checkbox" checked={showFlood} onChange={(e) => setShowFlood(e.target.checked)} /> Radar flood extent
          </label>
        </div>
        <div className="h-[64vh] min-h-[420px]">
          <FieldMapLazy basemap={basemap} boundaries={boundaries} flood={floodFc} mode={tools.mode} onMapClick={tools.onMapClick}
            pin={tools.draft.pin} onPinDrag={tools.onPinDrag} ring={tools.draft.ring}
            gps={gps.fix ? { lat: gps.fix.lat, lon: gps.fix.lon, accuracy: gps.fix.accuracy } : null}
            focus={focus} ariaLabel="Choose the inspection location" />
        </div>
        <div className="space-y-1 border-t border-line-subtle px-3 py-2 text-micro text-content-subtle">
          <p>Click to place a pin or, in “Draw boundary” mode, each corner of the field. Drag the pin to adjust it.</p>
          {reference.data && <p>{reference.data.note}</p>}
        </div>
      </Panel>

      <div className="space-y-4">
        <Panel className="gv-panel-right">
          <h3 className="mb-2 text-label font-semibold">Location</h3>
          <LocationTools draft={tools.draft} setDraft={tools.setDraft} mode={tools.mode} setMode={tools.setMode} gps={gps.fix}
            onFocus={(lat, lon, zoom) => setFocus({ key: `${lat},${lon},${Date.now()}`, lat, lon, zoom })}
            searchLocalities={(q) => adminOpsApi.localities(q, region || null)} reference={reference.data} />
          <div className="mt-3"><GpsReadout fix={gps.fix} error={gps.error} waiting={gps.waiting} active={gpsOn} onToggle={() => setGpsOn((v) => !v)} /></div>
          {where && (
            <p role="status" className={cn('mt-2 rounded border px-2 py-1.5 text-caption',
              blocked ? 'border-sev-high/30 bg-sev-high-soft text-sev-high' : containment === 'border_margin' ? 'border-sev-watch/30 bg-sev-watch-soft' : 'border-line')}>
              {where.district ? `Pin is in ${where.district.district}, ${where.district.province}.` : 'Pin is outside every monitored district.'}
              {containment === 'border_margin' && ` Outside the mapped boundary by ${formatDistance(where.containment?.distance_m)}; accepted and flagged.`}
              {containment === 'other_district' && ' It is not in the district selected above — change the district or move the pin.'}
            </p>
          )}
        </Panel>

        <Panel className="gv-panel-right">
          <h3 className="mb-2 text-label font-semibold">Environmental layers at this location</h3>
          {region ? <EnvironmentList env={env.data} loading={env.isLoading} /> : <p className="text-caption text-content-subtle">Choose a district or place a pin.</p>}
        </Panel>

        <Panel className="gv-panel-right">
          <h3 className="mb-2 text-label font-semibold">Assignment</h3>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) submit() }}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Hazard" required>{({ id }) => (
                <Select id={id} value={form.hazard} onChange={(e) => setForm({ ...form, hazard: e.target.value })}>
                  {['crop_stress', 'drought', 'flood', 'other'].map((h) => <option key={h} value={h}>{HAZARD_LABEL[h]}</option>)}
                </Select>)}</Field>
              <Field label="Priority">{({ id }) => (
                <Select id={id} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                  {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p}>{p}</option>)}
                </Select>)}</Field>
            </div>
            <Field label="Title" required>{({ id }) => <Input id={id} maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
            <Field label="Inspection instructions">{({ id }) => <Textarea id={id} rows={3} maxLength={4000} value={form.instructions} onChange={(e) => setForm({ ...form, instructions: e.target.value })} />}</Field>
            <Field label="Deadline">{({ id }) => <Input id={id} type="datetime-local" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />}</Field>
            <Field label="Field officer" hint={region ? (officers.data?.officers.length === 0 ? 'No active officer holds this district; the inspection will wait unassigned.' : 'Only officers assigned to this district are listed.') : 'Choose a district first.'}>
              {({ id }) => (
                <Select id={id} value={form.officer} onChange={(e) => setForm({ ...form, officer: e.target.value })} disabled={!region}>
                  <option value="">Assign later</option>
                  {(officers.data?.officers ?? []).map((o) => <option key={o.id} value={o.id}>{o.full_name || o.username} — {o.open_tasks} open</option>)}
                </Select>
              )}
            </Field>
            {dup && (
              <div className="space-y-2 rounded border border-sev-watch/30 bg-sev-watch-soft p-2 text-caption">
                <p>An open inspection of this hazard already covers this place ({dup}). Create another one only if it is genuinely separate.</p>
                <Textarea aria-label="Why a second inspection" rows={2} value={dupRemarks} onChange={(e) => setDupRemarks(e.target.value)} placeholder="Why a second inspection is needed" />
                <Button size="sm" variant="secondary" disabled={dupRemarks.trim().length < 3} loading={create.isPending} onClick={() => submit(true)}>Create anyway</Button>
              </div>
            )}
            <Button type="submit" className="w-full" disabled={!ready} loading={create.isPending}><Plus className="h-4 w-4" /> Create inspection</Button>
          </form>
        </Panel>
      </div>
    </div>
  )
}

// ============================================================ AI candidates
function DetectionSheet({ id, onClose, onOpenInspection }: { id: string | null; onClose: () => void; onOpenInspection: (id: string) => void }) {
  const q = useDetection(id)
  const d = q.data?.detection
  const toast = useToast()
  const [basemap, setBasemap] = useState<BasemapStyle>('satellite')
  const [remarks, setRemarks] = useState('')
  const officers = useOfficerOptions(d?.region_id ?? null)
  const [officer, setOfficer] = useState('')
  const boundary = useAdminBoundary(d?.region_id ?? null)
  const act = useAdminAction(async (fn: () => Promise<unknown>) => fn())
  const list = useDetections()
  const row = list.data?.detections.find((x) => x.detection_id === id)
  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  const areas = useMemo<FeatureCollection | null>(() => (d?.geometry ? { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: d.geometry as unknown as GeoJSON.Geometry, properties: { id: d.detection_id, kind: 'ai', label: 'Detected polygon', selected: true } }] } : null), [d])
  return (
    <Sheet open={!!id} onClose={onClose} eyebrow="AI / satellite detection" title={d ? `${HAZARD_LABEL[d.hazard]} · ${d.district ?? d.region_id}` : 'Loading…'} subtitle={d?.detection_id}>
      {!d ? <PanelLoading rows={6} /> : (
        <div className="space-y-4 text-caption">
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <div className="h-64 overflow-hidden rounded border border-line">
            <FieldMapLazy basemap={basemap} boundaries={boundaries} areas={areas}
              markers={d.latitude != null ? [{ id: d.detection_id, lat: d.latitude, lon: d.longitude as number, kind: 'ai', label: 'Detection' }] : []}
              focus={d.latitude != null ? { key: d.detection_id, lat: d.latitude, lon: d.longitude as number, zoom: (d.affected_area_km2 ?? 0) > 20 ? 10 : 12 } : null}
              ariaLabel="Detection on the map" />
          </div>
          <dl className="space-y-1">
            <div className="flex justify-between gap-2"><dt className="text-content-subtle">Source</dt><dd>{d.source_table === 'gv_flood_extent' ? 'Sentinel-1 flood extent' : 'Hazard event'} ({d.source_id})</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-content-subtle">Observed</dt><dd>{formatDate(d.observed_on)}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-content-subtle">Model / method</dt><dd>{d.model_version ?? '—'} {d.source_dataset ? `· ${d.source_dataset}` : ''}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-content-subtle">Precision</dt><dd>{d.precision === 'polygon' ? 'Detector polygon' : 'District-level (no polygon produced)'}</dd></div>
            <div className="flex justify-between gap-2"><dt className="text-content-subtle">Affected area</dt><dd>{d.affected_area_km2 != null ? `${d.affected_area_km2.toFixed(2)} km²` : 'not estimated'}</dd></div>
            {d.severity && <div className="flex justify-between gap-2"><dt className="text-content-subtle">Severity</dt><dd>{d.severity}</dd></div>}
            {typeof d.evidence?.caveat === 'string' && <p className="rounded border border-sev-watch/30 bg-sev-watch-soft px-2 py-1">{d.evidence.caveat as string}</p>}
            {typeof d.evidence?.reason === 'string' && <p className="text-content-muted">{d.evidence.reason as string}</p>}
          </dl>
          <EnvironmentList env={d.environment ?? null} />
          {row?.inspection_id ? (
            <Button size="sm" variant="secondary" onClick={() => onOpenInspection(row.inspection_id!)}>Open inspection {row.inspection_id} ({STATUS_LABEL[row.inspection_status ?? ''] ?? row.inspection_status})</Button>
          ) : d.status === 'candidate' ? (
            <div className="space-y-2">
              <Field label="Field officer">{({ id: fid }) => (
                <Select id={fid} value={officer} onChange={(e) => setOfficer(e.target.value)}>
                  <option value="">Propose automatically (needs approval)</option>
                  {(officers.data?.officers ?? []).map((o) => <option key={o.id} value={o.id}>{o.full_name || o.username} — {o.open_tasks} open</option>)}
                </Select>)}</Field>
              <Button size="sm" loading={act.isPending} onClick={() => act.mutate(() => adminOpsApi.taskFromDetection(d.detection_id, { officer_id: officer || null }), {
                onSuccess: () => toast.success('Task created'), onError: (e) => toast.error('Not created', apiErrorMessage(e)),
              })}>Create inspection task</Button>
            </div>
          ) : null}
          {d.status !== 'dismissed' && (
            <div className="space-y-2 border-t border-line-subtle pt-3">
              <Field label="Reason to dismiss">{({ id: fid }) => <Textarea id={fid} rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />}</Field>
              <Button size="sm" variant="danger" disabled={remarks.trim().length < 3} loading={act.isPending}
                onClick={() => act.mutate(() => adminOpsApi.dismiss(d.detection_id, remarks), {
                  onSuccess: () => toast.success('Detection dismissed'), onError: (e) => toast.error('Not dismissed', apiErrorMessage(e)),
                })}>Dismiss detection</Button>
            </div>
          )}
          {d.decision_notes && <p className="text-content-subtle">Decision: {d.decision_notes} ({d.decided_by})</p>}
        </div>
      )}
    </Sheet>
  )
}

function AiCandidates({ onOpenInspection }: { onOpenInspection: (id: string) => void }) {
  const toast = useToast()
  const [status, setStatus] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const list = useDetections(status || undefined)
  const scan = useAdminAction(() => adminOpsApi.scan())
  const settings = useOpsSettings()
  const rows = list.data?.detections ?? []
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-3xl space-y-1 text-caption text-content-muted">
            <p><span className="font-medium text-content">Sources:</span> Sentinel-1 radar flood-extent polygons (the largest inundation patches per run) and open drought, agricultural-stress and flood events from the analytics cycle. The analytics cycle runs this scan automatically (stage <code>field_candidates</code>); you can also run it now.</p>
            <p>Policy: <Badge tone="brand">{settings.data?.settings.ai_task_policy === 'auto_assign' ? 'assign automatically' : 'administrator approval'}</Badge> · detections older than {settings.data?.settings.ai_max_age_days ?? '…'} days are ignored · a detection is never turned into a second task.</p>
          </div>
          <Button loading={scan.isPending} onClick={() => scan.mutate(undefined, {
            onSuccess: (r) => toast.success('Scan finished', `${r.candidates_created} new candidate(s), ${r.duplicates_skipped} already known.${r.notes.length ? ' ' + r.notes.join(' ') : ''}`),
            onError: (e) => toast.error('Scan failed', apiErrorMessage(e)),
          })}><RefreshCw className="h-4 w-4" /> Run detection scan</Button>
        </div>
        {scan.data && (
          <p className="mt-3 rounded border border-line px-3 py-2 text-caption">
            Last scan: {scan.data.scanned_flood_runs} flood runs and {scan.data.scanned_events} events examined · {scan.data.candidates_created} new candidates ·
            {' '}{scan.data.tasks_pending_approval} awaiting approval · {scan.data.tasks_created} assigned · {scan.data.tasks_unassigned} without a district officer ·
            {' '}{scan.data.duplicates_skipped} duplicates skipped{scan.data.rejected_by_validation.length ? ` · ${scan.data.rejected_by_validation.length} refused by validation` : ''}
          </p>
        )}
      </Panel>
      <Panel flush>
        <PanelHeader title="Detections" subtitle={list.data ? `${rows.length} shown` : undefined}
          actions={
            <Select aria-label="Detection status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-44">
              <option value="">All</option><option value="candidate">Candidates</option><option value="tasked">Tasked</option><option value="dismissed">Dismissed</option>
            </Select>
          } />
        {list.isLoading ? <PanelLoading rows={6} /> : list.isError ? <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} /> : rows.length === 0 ? (
          <EmptyState title="No detections" description="Run a scan. Only genuine flood-extent patches and open hazard events become candidates; none are invented." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-caption">
              <thead className="border-b border-line text-left text-content-subtle">
                <tr><th className="px-4 py-2 font-medium">Detection</th><th className="font-medium">District</th><th className="font-medium">Observed</th><th className="font-medium">Precision</th><th className="font-medium">Area</th><th className="font-medium">Model</th><th className="font-medium">Task</th><th className="pr-4 font-medium">Status</th></tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.detection_id} onClick={() => setOpen(d.detection_id)} className="cursor-pointer border-b border-line-subtle hover:bg-surface-sunken">
                    <td className="px-4 py-2"><span className="block font-medium">{HAZARD_LABEL[d.hazard]}</span><span className="text-content-subtle">{d.detection_id}</span></td>
                    <td>{d.district ?? d.region_id}</td>
                    <td>{formatDate(d.observed_on)}</td>
                    <td>{d.precision === 'polygon' ? 'polygon' : 'district-level'}</td>
                    <td className="gv-numeric">{d.affected_area_km2 != null ? `${d.affected_area_km2.toFixed(1)} km²` : '—'}</td>
                    <td>{d.model_version ?? '—'}</td>
                    <td>{d.inspection_id ? <StatusBadge status={d.inspection_status ?? ''} /> : '—'}</td>
                    <td className="pr-4"><Badge tone={d.status === 'dismissed' ? 'neutral' : d.status === 'tasked' ? 'brand' : 'watch'}>{d.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <DetectionSheet id={open} onClose={() => setOpen(null)} onOpenInspection={(iid) => { setOpen(null); onOpenInspection(iid) }} />
    </div>
  )
}

// ============================================================ settings
function SettingsTab() {
  const toast = useToast()
  const q = useOpsSettings()
  const reference = useAdminReference()
  const [draft, setDraft] = useState<Partial<FieldOpsSettings>>({})
  const save = useAdminAction((body: Partial<FieldOpsSettings>) => adminOpsApi.saveSettings(body))
  if (q.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (q.isError) return <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
  const s = { ...q.data!.settings, ...draft }
  const num = (k: keyof FieldOpsSettings, label: string, hint: string, step = 1) => (
    <Field label={label} hint={hint}>{({ id }) => (
      <Input id={id} type="number" step={step} value={String(s[k])} onChange={(e) => setDraft({ ...draft, [k]: Number(e.target.value) })} />
    )}</Field>
  )
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel>
        <h3 className="mb-3 text-label font-semibold">Approval policy and detection thresholds</h3>
        <div className="space-y-3">
          <Field label="AI-detected candidates" hint="With approval, each AI task waits for an administrator before the officer sees it.">{({ id }) => (
            <Select id={id} value={s.ai_task_policy} onChange={(e) => setDraft({ ...draft, ai_task_policy: e.target.value as FieldOpsSettings['ai_task_policy'] })}>
              <option value="require_approval">Require administrator approval</option><option value="auto_assign">Assign to the district officer automatically</option>
            </Select>)}</Field>
          <Field label="Officer-discovered locations" hint="With approval, an officer's proposal waits for an administrator.">{({ id }) => (
            <Select id={id} value={s.officer_discovery_policy} onChange={(e) => setDraft({ ...draft, officer_discovery_policy: e.target.value as FieldOpsSettings['officer_discovery_policy'] })}>
              <option value="require_approval">Require administrator approval</option><option value="auto_assign">Assign to the discovering officer automatically</option>
            </Select>)}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            {num('ai_min_flood_patch_km2', 'Smallest flood patch (km²)', 'Inundation patches below this are not candidates.', 0.1)}
            {num('ai_max_flood_patches_per_district', 'Flood patches per run', 'Largest N patches of each flood-extent run.')}
            {num('ai_max_age_days', 'Maximum detection age (days)', 'Older observations are ignored.')}
            {num('duplicate_radius_m', 'Duplicate radius (m)', 'Same hazard, open, within this distance = duplicate.')}
            {num('border_margin_m', 'Border margin (m)', 'Tolerance for the 1 km-simplified district boundaries.')}
          </div>
          <Button disabled={!Object.keys(draft).length} loading={save.isPending} onClick={() => save.mutate(draft, {
            onSuccess: () => { toast.success('Settings saved'); setDraft({}) }, onError: (e) => toast.error('Not saved', apiErrorMessage(e)),
          })}>Save settings</Button>
        </div>
      </Panel>
      <Panel>
        <h3 className="mb-3 text-label font-semibold">Geographical reference data</h3>
        {reference.data ? (
          <div className="space-y-3 text-caption">
            <p>{reference.data.note}</p>
            {reference.data.districts && <p className="text-content-muted">Districts: {reference.data.districts.districts} boundaries from {reference.data.districts.source} (simplified {reference.data.districts.simplify_metres} m), loaded {formatDate(reference.data.districts.loaded_at, true)}.</p>}
            <ul className="divide-y divide-line-subtle">
              {['country', 'province', 'district'].map((l) => <li key={l} className="flex justify-between py-1"><span className="capitalize">{l}</span><Badge tone="ok">available</Badge></li>)}
              {reference.data.levels.map((l) => (
                <li key={l.level} className="flex justify-between py-1"><span className="capitalize">{l.level.replace('_', ' ')}</span>
                  {l.available ? <Badge tone="ok">{l.count} loaded</Badge> : <Badge tone="unknown">missing</Badge>}</li>
              ))}
              <li className="flex justify-between py-1"><span>GPS position / land polygon</span><Badge tone="ok">available</Badge></li>
            </ul>
            <p className="text-content-subtle">Load an official tehsil / union council / mouza dataset with <code>python -m scripts.load_localities</code> (packages/backend) to enable locality search.</p>
          </div>
        ) : <PanelLoading rows={4} />}
      </Panel>
    </div>
  )
}

// ============================================================ page
function FieldOperations() {
  const { user } = useAuth()
  const search = useSearchParams()
  const router = useRouter()
  const tab = (TABS.find((t) => t.key === search.get('tab'))?.key ?? 'overview') as TabKey
  const [open, setOpen] = useState<string | null>(search.get('inspection'))
  const setTab = (key: TabKey) => {
    const params = new URLSearchParams(search.toString())
    params.set('tab', key)
    router.replace(`/admin/field-operations?${params}`)
  }
  return (
    <AppShell title="Field operations">
      <PageBody>
        <AdminNav role={user?.role} />
        <div role="tablist" aria-label="Field operations sections" className="flex flex-wrap gap-1 border-b border-line pb-2">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}
              className={cn('gv-press inline-flex items-center gap-1.5 rounded-sm px-3 py-1.5 text-label font-medium',
                tab === t.key ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content')}>
              <t.icon className="h-4 w-4" /> {t.label}
            </button>
          ))}
        </div>
        <div key={tab} className="gv-swap">
          {tab === 'overview' && <Overview onOpen={setOpen} />}
          {tab === 'inspections' && <Inspections onOpen={setOpen} />}
          {tab === 'create' && <Create onCreated={(id) => { setOpen(id) }} />}
          {tab === 'ai' && <AiCandidates onOpenInspection={setOpen} />}
          {tab === 'settings' && <SettingsTab />}
        </div>
      </PageBody>
      <DetailSheet id={open} onClose={() => setOpen(null)} />
    </AppShell>
  )
}

export default function FieldOperationsPage() {
  return (
    <ProtectedRoute roles={['admin']}>
      <Suspense fallback={null}>
        <FieldOperations />
      </Suspense>
    </ProtectedRoute>
  )
}
