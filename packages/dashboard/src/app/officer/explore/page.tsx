'use client'

// Explore My District: the officer finds affected agricultural land on their
// own and proposes it for inspection.
//
// Boundaries are the PostGIS district polygons; hazard levels and flood
// polygons come from the same /officer/map the Risk Map uses; indicators are
// the stored district averages with their dates. The pin can come from GPS,
// typed coordinates or a map click; a pin moved by hand after a GPS fix is
// recorded as manually adjusted. The API (and the database behind it) refuses
// a location outside the officer's district whatever this page shows.
import type { FeatureCollection } from 'geojson'
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { Camera, CheckCircle2, ClipboardList, Compass, Layers, Send } from 'lucide-react'
import FieldMapLazy from '@/components/fieldops/FieldMapLazy'
import type { FieldMarker } from '@/components/fieldops/FieldMap'
import {
  BasemapSwitch, EnvironmentList, GpsReadout, LocationTools, MarkerLegend, draftToPayload, inspectionAreas,
  useGeolocation, useLocationDraft,
} from '@/components/fieldops/parts'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { NotAssigned, SectionTitle } from '@/components/officer/parts'
import type { BasemapStyle } from '@/components/map/basemapUrls'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { Field, Input, Select, Textarea } from '@/components/ui/Field'
import { PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { useMyInspections, useOfficerAction, useOfficerBoundary, useOfficerEnvironment, useOfficerOpsSummary, useOfficerReference } from '@/hooks/useFieldOps'
import { useOfficerMap } from '@/hooks/useOfficer'
import { cn } from '@/lib/cn'
import { HAZARD_LABEL, formatDistance, markerKind, ringAreaHa } from '@/lib/fieldops'
import { districtName, levelLabel } from '@/lib/officer'
import { rememberPin, reportHref } from '@/lib/reportLocation'
import { severityColour } from '@/lib/severity'
import { officerOpsApi, type DiscoveryIn, type LocateResult } from '@/services/api/fieldOpsApi'
import { apiErrorMessage } from '@/utils/axios'

const LAYERS = [
  { key: 'none', label: 'Outline only' },
  { key: 'multi_hazard', label: 'Combined risk' },
  { key: 'drought', label: 'Drought' },
  { key: 'flood', label: 'Flood' },
  { key: 'crop_stress', label: 'Agricultural stress' },
] as const

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const MAX_PHOTO = 5 * 1024 * 1024

function Explore() {
  const { regionId, district, districts, profile } = useSelectedDistrict()
  const toast = useToast()
  const [basemap, setBasemap] = useState<BasemapStyle>('hybrid')
  const [layer, setLayer] = useState<(typeof LAYERS)[number]['key']>('none')
  const [showFlood, setShowFlood] = useState(true)
  const [gpsOn, setGpsOn] = useState(false)
  const gps = useGeolocation(gpsOn)
  const { draft, setDraft, mode, setMode, onMapClick, onPinDrag, reset } = useLocationDraft()
  const [focus, setFocus] = useState<{ key: string; lat: number; lon: number; zoom: number } | null>(null)
  const [where, setWhere] = useState<LocateResult | null>(null)
  const [form, setForm] = useState({ hazard: 'drought', title: '', observations: '', priority: 'normal' })
  const [photos, setPhotos] = useState<File[]>([])
  const [photoError, setPhotoError] = useState<string | null>(null)
  const [done, setDone] = useState<{ id: string; status: string; photoErrors: string[] } | null>(null)

  const boundary = useOfficerBoundary(regionId)
  const map = useOfficerMap()
  const reference = useOfficerReference()
  const summary = useOfficerOpsSummary()
  const tasks = useMyInspections('all')
  const env = useOfficerEnvironment(regionId, draft.pin?.lat, draft.pin?.lon)
  const submit = useOfficerAction(async (body: DiscoveryIn) => {
    const { inspection } = await officerOpsApi.discover(body)
    const photoErrors: string[] = []
    for (const f of photos) {
      try {
        await officerOpsApi.uploadEvidence(inspection.inspection_id, f, { latitude: body.location.latitude, longitude: body.location.longitude })
      } catch (err) {
        photoErrors.push(`${f.name}: ${apiErrorMessage(err)}`)
      }
    }
    return { inspection, photoErrors }
  })

  // Keep GPS-sourced pins following the fix until the officer moves the pin.
  useEffect(() => {
    if (gps.fix && draft.source === 'gps' && draft.pin) {
      setDraft((d) => ({ ...d, pin: { lat: gps.fix!.lat, lon: gps.fix!.lon }, accuracy: gps.fix!.accuracy }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gps.fix?.lat, gps.fix?.lon])

  // Where the pin is, by PostGIS (inside / near border / other district).
  useEffect(() => {
    if (!draft.pin || !regionId) {
      setWhere(null)
      return
    }
    let cancelled = false
    const t = setTimeout(() => {
      officerOpsApi.locate(draft.pin!.lat, draft.pin!.lon, regionId).then((r) => !cancelled && setWhere(r)).catch(() => !cancelled && setWhere(null))
    }, 250)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [draft.pin, regionId])

  // Carried to the report forms however the officer gets there (sidebar, home
  // buttons); dropped when the pin is cleared or is outside the district.
  useEffect(() => {
    const refused = ['other_district', 'outside', 'no_boundary'].includes(where?.containment?.status ?? '')
    rememberPin(draft.pin && regionId && !refused ? { regionId, lat: draft.pin.lat, lng: draft.pin.lon } : null)
  }, [draft.pin, regionId, where])

  const boundaries = useMemo<FeatureCollection | null>(() => (boundary.data ? { type: 'FeatureCollection', features: [boundary.data as unknown as GeoJSON.Feature] } : null), [boundary.data])
  const flood = useMemo<FeatureCollection | null>(() => {
    if (!showFlood || !map.data) return null
    return { type: 'FeatureCollection', features: (map.data.flood.features as unknown as GeoJSON.Feature[]).filter((f) => (f.properties as Record<string, unknown>)?.region_id === regionId || !(f.properties as Record<string, unknown>)?.region_id) }
  }, [map.data, showFlood, regionId])
  const hazardLevel = regionId && layer !== 'none' ? map.data?.hazards[regionId]?.by_hazard[layer]?.level ?? null : null
  const myItems = (tasks.data?.inspections ?? []).filter((i) => i.region_id === regionId && !['rejected', 'cancelled'].includes(i.status))
  const markers: FieldMarker[] = myItems.flatMap((i) => {
    const lat = i.latitude ?? i.district_lat
    const lon = i.longitude ?? i.district_lon
    return lat != null && lon != null ? [{ id: i.inspection_id, lat, lon, kind: markerKind(i), label: `${i.title} (${i.status_label})`, approximate: i.latitude == null }] : []
  })

  if (profile.isLoading) return <Panel flush><PanelLoading rows={8} /></Panel>
  if (!districts.length || !regionId) return <NotAssigned />

  const containment = where?.containment?.status
  const blocked = containment === 'other_district' || containment === 'outside' || containment === 'no_boundary'
  const ready = Boolean(draft.pin) && !blocked && form.title.trim().length >= 3 && form.observations.trim().length >= 3
  const focusOn = (lat: number, lon: number, zoom: number) => setFocus({ key: `${lat},${lon},${Date.now()}`, lat, lon, zoom })

  const onPhotos = (files: FileList | null) => {
    const list = Array.from(files ?? [])
    const bad = list.find((f) => !PHOTO_TYPES.includes(f.type) || f.size > MAX_PHOTO)
    setPhotoError(bad ? `${bad.name}: only JPEG, PNG or WebP up to 5 MB` : null)
    setPhotos(list.filter((f) => PHOTO_TYPES.includes(f.type) && f.size <= MAX_PHOTO).slice(0, 10))
  }

  const send = () => {
    const { location, boundary: poly } = draftToPayload(draft)
    if (!location) return
    submit.mutate(
      { region_id: regionId, hazard: form.hazard, title: form.title.trim(), observations: form.observations.trim(), priority: form.priority, location, boundary: poly },
      {
        onSuccess: ({ inspection, photoErrors }) => {
          setDone({ id: inspection.inspection_id, status: inspection.status, photoErrors })
          toast.success('Location submitted', inspection.status === 'pending_approval' ? 'Sent to an administrator for approval.' : 'Assigned to you.')
          reset()
          setPhotos([])
          setForm({ hazard: form.hazard, title: '', observations: '', priority: 'normal' })
        },
        onError: (err) => toast.error('Not submitted', apiErrorMessage(err)),
      }
    )
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
      <Panel flush className="relative">
        <div className="flex flex-wrap items-center gap-2 border-b border-line-subtle px-3 py-2">
          <Layers className="h-4 w-4 text-content-subtle" aria-hidden="true" />
          <BasemapSwitch value={basemap} onChange={setBasemap} />
          <Select aria-label="Hazard layer" value={layer} onChange={(e) => setLayer(e.target.value as typeof layer)} className="h-8 w-44">
            {LAYERS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
          </Select>
          <label className="flex items-center gap-1.5 text-caption text-content-muted">
            <input type="checkbox" checked={showFlood} onChange={(e) => setShowFlood(e.target.checked)} /> Radar flood extent
          </label>
          {layer !== 'none' && <Badge tone="neutral">{districtName(district)}: {levelLabel(hazardLevel)}</Badge>}
        </div>
        <div className="h-[68vh] min-h-[420px]">
          <FieldMapLazy
            basemap={basemap}
            boundaries={boundaries}
            colourFor={layer === 'none' ? undefined : () => (hazardLevel ? severityColour(hazardLevel) : null)}
            styleKey={`${layer}:${hazardLevel}`}
            fillOpacity={basemap === 'default' ? 0.45 : 0.25}
            flood={flood}
            areas={inspectionAreas(myItems, null, markerKind)}
            markers={markers}
            mode={mode}
            onMapClick={onMapClick}
            pin={draft.pin}
            onPinDrag={onPinDrag}
            ring={draft.ring}
            gps={gps.fix ? { lat: gps.fix.lat, lon: gps.fix.lon, accuracy: gps.fix.accuracy } : null}
            focus={focus}
            ariaLabel={`Map of ${districtName(district)}`}
          />
        </div>
        <div className="space-y-1 border-t border-line-subtle px-3 py-2">
          <MarkerLegend extra={
            <>
              <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-[#3b82f6]" /> Sentinel-1 inundation</li>
              <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-3 border-t-2 border-dashed border-content" /> District boundary (GAUL 2015)</li>
              <li className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-[#2563eb] ring-2 ring-white" /> Your GPS position</li>
            </>
          } />
          {boundary.data && (
            <p className="text-micro text-content-subtle">
              {districtName(district)} · {Math.round(boundary.data.properties.area_km2).toLocaleString()} km² · boundary {boundary.data.properties.source}, simplified to {boundary.data.properties.simplify_metres} m
            </p>
          )}
        </div>
      </Panel>

      <div className="space-y-4">
        <Panel className="gv-panel-right">
          <GpsReadout fix={gps.fix} error={gps.error} waiting={gps.waiting} active={gpsOn} onToggle={() => setGpsOn((v) => !v)}>
            {gps.fix && (
              <Button size="sm" variant="ghost" onClick={() => focusOn(gps.fix!.lat, gps.fix!.lon, 16)}><Compass className="h-3.5 w-3.5" /> Centre map on me</Button>
            )}
          </GpsReadout>
        </Panel>

        <Panel className="gv-panel-right">
          <SectionTitle>Mark the land</SectionTitle>
          <LocationTools draft={draft} setDraft={setDraft} mode={mode} setMode={setMode} gps={gps.fix} onFocus={focusOn}
            searchLocalities={officerOpsApi.localities} reference={reference.data} />
          {where?.containment && (
            <p role="status" className={cn('mt-2 rounded border px-2 py-1.5 text-caption',
              blocked ? 'border-sev-high/30 bg-sev-high-soft text-sev-high' : containment === 'border_margin' ? 'border-sev-watch/30 bg-sev-watch-soft' : 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok')}>
              {containment === 'inside' && `Inside ${districtName(district)}.`}
              {containment === 'border_margin' && `Just outside the mapped boundary (${formatDistance(where.containment.distance_m)}) but in no other district; accepted and flagged as near the border.`}
              {containment === 'other_district' && `This point is in ${where.containment.at_district}, not your district. It cannot be submitted.`}
              {containment === 'outside' && 'This point is outside your district. It cannot be submitted.'}
            </p>
          )}
          {draft.pin && where && !blocked && (
            <Link href={reportHref(regionId, draft.pin.lat, draft.pin.lon)}
              className="mt-2 inline-flex items-center gap-1.5 text-caption font-medium text-brand hover:underline">
              <ClipboardList className="h-3.5 w-3.5" aria-hidden="true" /> Use this location in a field report
            </Link>
          )}
        </Panel>

        <Panel className="gv-panel-right">
          <SectionTitle>Satellite information</SectionTitle>
          <EnvironmentList env={env.data} loading={env.isLoading} />
        </Panel>

        <Panel className="gv-panel-right">
          <SectionTitle>Propose an inspection</SectionTitle>
          {done && (
            <div className="mb-3 rounded border border-sev-ok/30 bg-sev-ok-soft p-2 text-caption">
              <p className="flex items-center gap-1.5 font-medium text-sev-ok"><CheckCircle2 className="h-4 w-4" /> {done.id} submitted</p>
              <p>{done.status === 'pending_approval' ? 'An administrator will approve or reject it; you will be notified.' : 'It is assigned to you.'}</p>
              {done.photoErrors.map((e) => <p key={e} className="text-sev-high">Photo not saved — {e}</p>)}
              <Link href={`/officer/inspections?id=${encodeURIComponent(done.id)}`} className="font-medium text-brand hover:underline">Open in My Inspections</Link>
            </div>
          )}
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) send() }}>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Hazard" required>
                {({ id }) => (
                  <Select id={id} value={form.hazard} onChange={(e) => setForm({ ...form, hazard: e.target.value })}>
                    {['drought', 'flood', 'crop_stress', 'other'].map((h) => <option key={h} value={h}>{HAZARD_LABEL[h]}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Urgency">
                {({ id }) => (
                  <Select id={id} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                    {['low', 'normal', 'high', 'urgent'].map((p) => <option key={p} value={p}>{p}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            <Field label="Title" required>
              {({ id }) => <Input id={id} maxLength={200} value={form.title} placeholder="e.g. Wilting wheat east of canal" onChange={(e) => setForm({ ...form, title: e.target.value })} />}
            </Field>
            <Field label="What you observed" required>
              {({ id }) => <Textarea id={id} rows={4} maxLength={4000} value={form.observations} onChange={(e) => setForm({ ...form, observations: e.target.value })} />}
            </Field>
            <Field label="Photographs" hint="JPEG, PNG or WebP, up to 5 MB each. On a phone this opens the camera." error={photoError ?? undefined}>
              {({ id }) => (
                <label htmlFor={id} className="flex cursor-pointer items-center gap-2 rounded border border-dashed border-line px-3 py-2 text-caption hover:bg-surface-sunken">
                  <Camera className="h-4 w-4" /> {photos.length ? `${photos.length} photo(s) selected` : 'Take or choose photos'}
                  <input id={id} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple className="sr-only" onChange={(e) => onPhotos(e.target.files)} />
                </label>
              )}
            </Field>
            {!draft.pin && <p className="text-caption text-content-subtle">Place a pin (GPS, coordinates or a map click) before submitting.{draft.ring.length >= 3 ? ` Boundary drawn: ${ringAreaHa(draft.ring).toFixed(2)} ha.` : ''}</p>}
            <Button type="submit" disabled={!ready} loading={submit.isPending} className="w-full">
              <Send className="h-4 w-4" /> Submit for {summary.data?.discovery_policy === 'auto_assign' ? 'inspection' : 'approval'}
            </Button>
          </form>
        </Panel>
      </div>
    </div>
  )
}

export default function ExplorePage() {
  return (
    <OfficerShell title="Explore My District">
      <Explore />
    </OfficerShell>
  )
}
