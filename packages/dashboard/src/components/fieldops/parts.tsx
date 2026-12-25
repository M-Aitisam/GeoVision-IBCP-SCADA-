'use client'

// Building blocks shared by the admin Field Operations page and the officer's
// Explore / My Inspections pages.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Crosshair, ExternalLink, Hexagon, LocateFixed, MapPin, Navigation, Search, Trash2, Undo2,
} from 'lucide-react'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Input } from '@/components/ui/Field'
import { BASEMAP_STYLES, type BasemapStyle } from '@/components/map/basemapUrls'
import { cn } from '@/lib/cn'
import {
  CONDITION_LABEL, GPS_QUALITY_TEXT, GPS_QUALITY_TONE, HAZARD_LABEL, MARKER_STYLE, RESULT_LABEL, SOURCE_LABEL,
  STATUS_LABEL, STATUS_TONE, PRIORITY_TONE, bearingDeg, compass, formatArea, formatDistance, geoUri,
  geolocationError, googleMapsDirections, gpsQuality, haversineM, osmDirections, parseCoordinates, ringAreaHa,
  type LngLat, type MarkerKind,
} from '@/lib/fieldops'
import { formatDate } from '@/lib/officer'
import {
  evidenceObjectUrl, type EnvironmentSnapshot, type Evidence, type InspectionDetail, type LocationIn, type Locality,
  type Polygonal, type ReferenceStatus,
} from '@/services/api/fieldOpsApi'

// ------------------------------------------------------------ geolocation
export interface GpsFix {
  lat: number
  lon: number
  accuracy: number | null
  at: number
}

/**
 * Browser geolocation, watched while `active`. Needs a secure context (HTTPS
 * or localhost); the error explains a refusal in words an officer can act on.
 */
export function useGeolocation(active: boolean) {
  const [fix, setFix] = useState<GpsFix | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [waiting, setWaiting] = useState(false)
  useEffect(() => {
    if (!active) return
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(geolocationError(undefined))
      return
    }
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      setError('Location needs a secure (HTTPS) connection. Open the dashboard over HTTPS, or place the marker on the map.')
      return
    }
    setWaiting(true)
    setError(null)
    const id = navigator.geolocation.watchPosition(
      (p) => {
        setFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null, at: p.timestamp })
        setWaiting(false)
        setError(null)
      },
      (e) => {
        setWaiting(false)
        setError(geolocationError(e.code))
      },
      { enableHighAccuracy: true, timeout: 30_000, maximumAge: 10_000 }
    )
    return () => navigator.geolocation.clearWatch(id)
  }, [active])
  return { fix, error, waiting }
}

export function GpsReadout({ fix, error, waiting, active, onToggle, target, children }: {
  fix: GpsFix | null
  error: string | null
  waiting: boolean
  active: boolean
  onToggle: () => void
  target?: { lat: number; lon: number; exact: boolean; label?: string } | null
  children?: ReactNode
}) {
  const quality = gpsQuality(fix?.accuracy)
  const distance = fix && target ? haversineM(fix.lat, fix.lon, target.lat, target.lon) : null
  const bearing = fix && target ? bearingDeg(fix.lat, fix.lon, target.lat, target.lon) : null
  return (
    <div className="space-y-2 text-caption">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium text-content"><LocateFixed className="h-4 w-4 text-brand" /> GPS</span>
        <Button size="sm" variant={active ? 'secondary' : 'primary'} onClick={onToggle}>
          {active ? 'Stop GPS' : 'Use my location'}
        </Button>
      </div>
      {error && <p role="alert" className="rounded border border-sev-high/30 bg-sev-high-soft px-2 py-1.5 text-sev-high">{error}</p>}
      {active && waiting && !fix && <p className="text-content-subtle">Waiting for a position fix…</p>}
      {fix && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
          <dt className="text-content-subtle">Latitude</dt><dd className="gv-numeric">{fix.lat.toFixed(6)}</dd>
          <dt className="text-content-subtle">Longitude</dt><dd className="gv-numeric">{fix.lon.toFixed(6)}</dd>
          <dt className="text-content-subtle">Accuracy</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            <span className="gv-numeric">{fix.accuracy != null ? `±${Math.round(fix.accuracy)} m` : 'not reported'}</span>
            <Badge tone={GPS_QUALITY_TONE[quality]}>{quality}</Badge>
          </dd>
          <dt className="text-content-subtle">Fix time</dt><dd>{new Date(fix.at).toLocaleTimeString()}</dd>
        </dl>
      )}
      {fix && quality !== 'good' && <p className="text-content-subtle">{GPS_QUALITY_TEXT[quality]}</p>}
      {target && (
        <div className="space-y-1.5 rounded border border-line p-2">
          <p className="font-medium text-content">{target.label ?? 'Inspection location'}{!target.exact && ' (district reference point — no exact location yet)'}</p>
          <p className="gv-numeric text-content-muted">{target.lat.toFixed(6)}, {target.lon.toFixed(6)}</p>
          {distance != null && bearing != null && (
            <p>Distance: <span className="gv-numeric font-semibold">{formatDistance(distance)}</span> {compass(bearing)} (straight line)
              {fix && fix.accuracy != null && distance < fix.accuracy && <span className="text-content-subtle"> — within your GPS uncertainty</span>}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <a className="gv-press inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 font-medium hover:bg-surface-sunken" href={googleMapsDirections(target.lat, target.lon)} target="_blank" rel="noreferrer">
              <Navigation className="h-3.5 w-3.5" /> Google Maps
            </a>
            <a className="gv-press inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 font-medium hover:bg-surface-sunken" href={osmDirections(target.lat, target.lon, fix)} target="_blank" rel="noreferrer">
              <ExternalLink className="h-3.5 w-3.5" /> OpenStreetMap
            </a>
            <a className="gv-press inline-flex items-center gap-1 rounded-sm border border-line px-2 py-1 font-medium hover:bg-surface-sunken" href={geoUri(target.lat, target.lon, target.label)}>
              <MapPin className="h-3.5 w-3.5" /> Phone maps app
            </a>
          </div>
        </div>
      )}
      {children}
    </div>
  )
}

// ------------------------------------------------------------ location draft
export interface LocationDraft {
  pin: { lat: number; lon: number } | null
  ring: LngLat[]
  source: LocationIn['position_source']
  accuracy: number | null
  adjusted: boolean
  localityId: number | null
}

export const EMPTY_DRAFT: LocationDraft = { pin: null, ring: [], source: 'map_pin', accuracy: null, adjusted: false, localityId: null }

export function draftToPayload(d: LocationDraft): { location: LocationIn | null; boundary: Polygonal | null } {
  const ring = d.ring.length >= 3 ? [...d.ring, d.ring[0]] : null
  return {
    location: d.pin
      ? {
          latitude: d.pin.lat, longitude: d.pin.lon, position_source: d.source,
          gps_accuracy_m: d.source === 'gps' ? d.accuracy : null, position_adjusted: d.adjusted,
        }
      : null,
    boundary: ring ? { type: 'Polygon', coordinates: [ring] } : null,
  }
}

export function useLocationDraft() {
  const [draft, setDraft] = useState<LocationDraft>(EMPTY_DRAFT)
  const [mode, setMode] = useState<'none' | 'pin' | 'polygon'>('pin')
  const onMapClick = useCallback((lat: number, lon: number) => {
    if (mode === 'pin') {
      setDraft((d) => ({
        ...d, pin: { lat, lon },
        // A pin moved by hand after a GPS fix is a manual correction, recorded as such.
        adjusted: d.source === 'gps' || d.adjusted, source: 'map_pin', accuracy: null,
      }))
    } else if (mode === 'polygon') {
      setDraft((d) => ({ ...d, ring: [...d.ring, [lon, lat]] }))
    }
  }, [mode])
  const onPinDrag = useCallback((lat: number, lon: number) => {
    setDraft((d) => ({ ...d, pin: { lat, lon }, adjusted: true, source: 'map_pin', accuracy: null }))
  }, [])
  return { draft, setDraft, mode, setMode, onMapClick, onPinDrag, reset: () => setDraft(EMPTY_DRAFT) }
}

export function LocationTools({ draft, setDraft, mode, setMode, gps, onFocus, searchLocalities, reference }: {
  draft: LocationDraft
  setDraft: (fn: (d: LocationDraft) => LocationDraft) => void
  mode: 'none' | 'pin' | 'polygon'
  setMode: (m: 'none' | 'pin' | 'polygon') => void
  gps: GpsFix | null
  onFocus: (lat: number, lon: number, zoom: number) => void
  searchLocalities?: (q: string) => Promise<{ results: Locality[]; reference: ReferenceStatus }>
  reference?: ReferenceStatus | null
}) {
  const [coords, setCoords] = useState('')
  const [coordError, setCoordError] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<Locality[] | null>(null)
  const [searching, setSearching] = useState(false)
  const area = draft.ring.length >= 3 ? ringAreaHa(draft.ring) : null
  const localityAvailable = (reference?.levels ?? []).some((l) => l.available)

  const applyCoords = () => {
    const parsed = parseCoordinates(coords)
    if (!parsed) {
      setCoordError('Enter latitude and longitude in decimal degrees, e.g. 31.5497, 74.3436')
      return
    }
    setCoordError(null)
    setDraft((d) => ({ ...d, pin: parsed, source: 'coordinates', accuracy: null, adjusted: false }))
    onFocus(parsed.lat, parsed.lon, 15)
  }
  const useGps = () => {
    if (!gps) return
    setDraft((d) => ({ ...d, pin: { lat: gps.lat, lon: gps.lon }, source: 'gps', accuracy: gps.accuracy, adjusted: false }))
    onFocus(gps.lat, gps.lon, 16)
  }
  const search = async () => {
    if (!searchLocalities || q.trim().length < 2) return
    setSearching(true)
    try {
      setResults((await searchLocalities(q.trim())).results)
    } finally {
      setSearching(false)
    }
  }

  return (
    <div className="space-y-3 text-caption">
      <div role="radiogroup" aria-label="Map click places" className="flex flex-wrap gap-1">
        {([['pin', 'Place pin', MapPin], ['polygon', 'Draw boundary', Hexagon], ['none', 'Pan only', Crosshair]] as const).map(([m, label, Icon]) => (
          <button key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)}
            className={cn('gv-press inline-flex items-center gap-1 rounded-sm border px-2 py-1 font-medium',
              mode === m ? 'border-brand bg-brand text-brand-fg' : 'border-line text-content-muted hover:bg-surface-sunken')}>
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>
      {mode === 'polygon' && (
        <p className="text-content-subtle">Click each corner of the field on the map. The boundary closes itself; three corners at least.</p>
      )}

      <div className="flex gap-1.5">
        <Input aria-label="Coordinates" placeholder="lat, lon  e.g. 31.5497, 74.3436" value={coords}
          onChange={(e) => setCoords(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), applyCoords())} className="h-8" />
        <Button size="sm" variant="secondary" onClick={applyCoords}>Go</Button>
      </div>
      {coordError && <p role="alert" className="text-sev-high">{coordError}</p>}

      <Button size="sm" variant="secondary" onClick={useGps} disabled={!gps}>
        <LocateFixed className="h-3.5 w-3.5" /> Pin at my GPS position{gps?.accuracy != null ? ` (±${Math.round(gps.accuracy)} m)` : ''}
      </Button>

      {searchLocalities && (
        <div className="space-y-1.5">
          <div className="flex gap-1.5">
            <Input aria-label="Search village, mouza or tehsil" placeholder="Village / mouza / tehsil" value={q}
              onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void search())}
              className="h-8" disabled={!localityAvailable} />
            <Button size="sm" variant="secondary" onClick={() => void search()} disabled={!localityAvailable || searching}>
              <Search className="h-3.5 w-3.5" />
            </Button>
          </div>
          {!localityAvailable && (
            <p className="text-content-subtle">
              Village, mouza and tehsil search is unavailable: no reliable boundary dataset for those levels is loaded.
              Use coordinates, GPS or the map.
            </p>
          )}
          {results && (
            <ul className="max-h-40 overflow-y-auto rounded border border-line">
              {results.length === 0 && <li className="px-2 py-1.5 text-content-subtle">No match in your area.</li>}
              {results.map((r) => (
                <li key={r.id}>
                  <button className="w-full px-2 py-1.5 text-left hover:bg-surface-sunken" onClick={() => {
                    setDraft((d) => ({ ...d, pin: { lat: r.lat, lon: r.lon }, source: 'locality', accuracy: null, adjusted: false, localityId: r.id }))
                    onFocus(r.lat, r.lon, 14)
                  }}>
                    <span className="font-medium">{r.name}</span> <span className="text-content-subtle">{r.level.replace('_', ' ')} · {r.district ?? r.region_id}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="space-y-1 rounded border border-line p-2">
        <p className="flex items-center justify-between">
          <span className="text-content-subtle">Point</span>
          <span className="gv-numeric">{draft.pin ? `${draft.pin.lat.toFixed(6)}, ${draft.pin.lon.toFixed(6)}` : '—'}</span>
        </p>
        {draft.pin && (
          <p className="flex flex-wrap items-center justify-end gap-1">
            <Badge tone="neutral">{draft.source.replace('_', ' ')}</Badge>
            {draft.adjusted && <Badge tone="watch">manually adjusted</Badge>}
            {draft.source === 'gps' && <Badge tone={GPS_QUALITY_TONE[gpsQuality(draft.accuracy)]}>±{Math.round(draft.accuracy ?? 0)} m</Badge>}
          </p>
        )}
        <p className="flex items-center justify-between">
          <span className="text-content-subtle">Boundary</span>
          <span>{draft.ring.length ? `${draft.ring.length} corners` : '—'}</span>
        </p>
        <p className="flex items-center justify-between">
          <span className="text-content-subtle">Area (preview)</span>
          <span className="gv-numeric font-semibold">{formatArea(area)}</span>
        </p>
        <div className="flex flex-wrap gap-1 pt-1">
          <Button size="sm" variant="ghost" onClick={() => setDraft((d) => ({ ...d, ring: d.ring.slice(0, -1) }))} disabled={!draft.ring.length}>
            <Undo2 className="h-3.5 w-3.5" /> Undo corner
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft((d) => ({ ...d, ring: [] }))} disabled={!draft.ring.length}>
            <Trash2 className="h-3.5 w-3.5" /> Clear boundary
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setDraft((d) => ({ ...d, pin: null, adjusted: false, localityId: null }))} disabled={!draft.pin}>
            <Trash2 className="h-3.5 w-3.5" /> Clear pin
          </Button>
        </div>
      </div>
    </div>
  )
}

export function BasemapSwitch({ value, onChange }: { value: BasemapStyle; onChange: (s: BasemapStyle) => void }) {
  return (
    <div role="radiogroup" aria-label="Basemap" className="flex flex-wrap gap-1">
      {BASEMAP_STYLES.map((s) => (
        <button key={s.key} role="radio" aria-checked={value === s.key} title={s.description} onClick={() => onChange(s.key)}
          className={cn('gv-press rounded-sm px-2 py-1 text-caption font-medium',
            value === s.key ? 'bg-brand text-brand-fg' : 'text-content-muted hover:bg-surface-sunken hover:text-content')}>
          {s.label}
        </button>
      ))}
    </div>
  )
}

// ------------------------------------------------------------ badges and legend
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABEL[status] ?? status}</Badge>
}

export function PriorityBadge({ priority }: { priority: string }) {
  return <Badge tone={PRIORITY_TONE[priority] ?? 'neutral'}>{priority}</Badge>
}

export function MarkerSwatch({ kind, approximate = false }: { kind: MarkerKind; approximate?: boolean }) {
  const { colour, shape } = MARKER_STYLE[kind]
  const fill = approximate ? 'white' : colour
  const stroke = approximate ? colour : 'white'
  const inner = {
    circle: <circle cx="7" cy="7" r="5.5" fill={fill} stroke={stroke} strokeWidth="1.5" />,
    square: <rect x="1.5" y="1.5" width="11" height="11" rx="1.5" fill={fill} stroke={stroke} strokeWidth="1.5" />,
    diamond: <path d="M7 0.8 L13.2 7 L7 13.2 L0.8 7 Z" fill={fill} stroke={stroke} strokeWidth="1.5" />,
    triangle: <path d="M7 1 L13.2 12.5 L0.8 12.5 Z" fill={fill} stroke={stroke} strokeWidth="1.5" />,
    check: <><circle cx="7" cy="7" r="6" fill={fill} stroke={stroke} strokeWidth="1.5" /><path d="M4 7.3 l2 2 l4 -4.3" fill="none" stroke={approximate ? colour : 'white'} strokeWidth="1.6" /></>,
    cross: <><circle cx="7" cy="7" r="6" fill={fill} stroke={stroke} strokeWidth="1.5" /><path d="M4.8 4.8 l4.4 4.4 M9.2 4.8 l-4.4 4.4" stroke={approximate ? colour : 'white'} strokeWidth="1.5" /></>,
  }[shape]
  return <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" className="shrink-0" style={{ filter: 'drop-shadow(0 0 0.5px rgba(0,0,0,.6))' }}>{inner}</svg>
}

export function MarkerLegend({ extra }: { extra?: ReactNode }) {
  return (
    <ul aria-label="Map legend" className="flex flex-wrap gap-x-4 gap-y-1.5 text-micro text-content-muted">
      {(Object.keys(MARKER_STYLE) as MarkerKind[]).map((k) => (
        <li key={k} className="inline-flex items-center gap-1.5" title={MARKER_STYLE[k].description}>
          <MarkerSwatch kind={k} /> {MARKER_STYLE[k].label}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5" title="District-level task without an exact location: drawn at the district's interior point">
        <MarkerSwatch kind="ai" approximate /> Hollow = district-level, no exact point yet
      </li>
      {extra}
    </ul>
  )
}

// ------------------------------------------------------------ environment
const METRIC_LABEL: Record<string, string> = {
  ndvi: 'NDVI', evi: 'EVI', rainfall_mm: 'Rainfall', lst_day_c: 'Land surface temp. (day)', water_fraction: 'Radar water fraction',
}
const DATASET_LABEL: Record<string, string> = {
  mod13q1: 'MODIS', sentinel2: 'Sentinel-2', chirps: 'CHIRPS', mod11a2: 'MODIS', sentinel1: 'Sentinel-1',
}

export function EnvironmentList({ env, loading }: { env: EnvironmentSnapshot | null | undefined; loading?: boolean }) {
  if (loading) return <p className="text-caption text-content-subtle">Loading satellite indicators…</p>
  if (!env) return null
  return (
    <div className="space-y-2 text-caption">
      <p className="text-content-subtle">District averages from stored satellite products, with their dates — not measurements at the pin.</p>
      <ul className="divide-y divide-line-subtle">
        {env.indicators.map((i) => (
          <li key={`${i.dataset}:${i.metric}`} className="flex items-center justify-between gap-2 py-1">
            <span>{METRIC_LABEL[i.metric] ?? i.metric} <span className="text-content-subtle">({DATASET_LABEL[i.dataset] ?? i.dataset})</span></span>
            <span className="text-right"><span className="gv-numeric font-medium">{i.value.toFixed(i.metric === 'rainfall_mm' || i.metric.startsWith('lst') ? 1 : 3)}{i.unit && i.unit !== 'index' && i.unit !== 'unitless' ? ` ${i.unit}` : ''}</span>
              <span className="block text-micro text-content-subtle">{formatDate(i.observation_date)}</span></span>
          </li>
        ))}
        <li className="py-1">
          <span className="flex items-center justify-between gap-2"><span>NDWI</span><Badge tone="unknown">not available</Badge></span>
          <span className="block text-micro text-content-subtle">{env.ndwi.note}</span>
        </li>
      </ul>
      {env.hazards.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {env.hazards.filter((h) => ['drought', 'flood', 'crop_stress', 'multi_hazard'].includes(h.hazard)).map((h) => (
            <li key={h.hazard}><Badge tone={h.level && /SEVERE|EXTREME|HIGH|CRITICAL/i.test(h.level) ? 'high' : h.level && /MODERATE|WATCH|WARNING/i.test(h.level) ? 'watch' : h.level ? 'ok' : 'unknown'}>
              {(HAZARD_LABEL[h.hazard] ?? (h.hazard === 'multi_hazard' ? 'Combined' : h.hazard))}: {h.level ?? 'not assessed'}
            </Badge></li>
          ))}
        </ul>
      )}
      {env.point && (
        <p className="rounded border border-line px-2 py-1.5">
          {env.point.flood_extent.inside_mapped_inundation == null
            ? (env.point.flood_extent.note ?? 'No radar flood check for this district.')
            : env.point.flood_extent.inside_mapped_inundation
              ? `The pin lies inside inundation mapped by Sentinel-1 on ${formatDate(env.point.flood_extent.observation_date)}.`
              : `The pin is outside inundation mapped by Sentinel-1 on ${formatDate(env.point.flood_extent.observation_date)}.`}
        </p>
      )}
    </div>
  )
}

// ------------------------------------------------------------ detail
function EvidenceThumb({ item }: { item: Evidence }) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const current = useRef<string | null>(null)
  useEffect(() => {
    let cancelled = false
    evidenceObjectUrl(item.url).then((u) => {
      current.current = u
      if (!cancelled) setUrl(u)
    }).catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
      if (current.current) URL.revokeObjectURL(current.current)
    }
  }, [item.url])
  return (
    <figure className="w-28 space-y-1">
      {failed ? (
        <span className="flex h-24 w-28 items-center justify-center rounded border border-dashed border-line text-micro text-content-subtle">unavailable</span>
      ) : url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={item.caption ?? 'Inspection photo'} loading="lazy" decoding="async" className="h-24 w-28 rounded border border-line object-cover" /></a>
      ) : (
        <span className="gv-shimmer block h-24 w-28 rounded bg-surface-sunken" />
      )}
      <figcaption className="text-micro text-content-subtle">
        {item.caption && <span className="block text-content">{item.caption}</span>}
        {formatDate(item.uploaded_at, true)}
        {item.latitude != null && <span className="block gv-numeric">{item.latitude.toFixed(5)}, {item.longitude?.toFixed(5)}</span>}
        <span className="block truncate" title={`SHA-256 ${item.sha256}`}>sha256 {item.sha256.slice(0, 10)}…</span>
      </figcaption>
    </figure>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-2 py-1">
      <dt className="text-content-subtle">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

export function InspectionDetailBody({ inspection: i }: { inspection: InspectionDetail }) {
  const quality = i.position_source === 'gps' ? gpsQuality(i.gps_accuracy_m) : null
  return (
    <div className="space-y-5 text-caption">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge status={i.status} />
        <PriorityBadge priority={i.priority} />
        <Badge tone="neutral">{SOURCE_LABEL[i.source]}</Badge>
        <Badge tone="neutral">{HAZARD_LABEL[i.hazard] ?? i.hazard}</Badge>
      </div>

      <dl className="divide-y divide-line-subtle">
        <Row label="District">{i.district ?? i.region_id}{i.province ? `, ${i.province}` : ''}</Row>
        <Row label="Location">
          {i.latitude != null ? (
            <span className="gv-numeric">{i.latitude.toFixed(6)}, {i.longitude?.toFixed(6)}</span>
          ) : 'District-level detection: no exact location yet; the officer records it in the field.'}
          {i.containment === 'border_margin' && <Badge tone="watch" className="ml-1.5">near district border</Badge>}
        </Row>
        {i.position_source && (
          <Row label="Position source">
            {i.position_source.replace('_', ' ')}
            {i.position_adjusted && <Badge tone="watch" className="ml-1.5">manually adjusted</Badge>}
            {quality && <Badge tone={GPS_QUALITY_TONE[quality]} className="ml-1.5">GPS ±{Math.round(i.gps_accuracy_m ?? 0)} m</Badge>}
          </Row>
        )}
        <Row label="Land area">{i.area_ha != null ? formatArea(i.area_ha) : i.precision === 'point' ? 'Point only (no boundary drawn)' : '—'}</Row>
        <Row label="Assigned to">{i.assigned_name || i.assigned_username || (i.status === 'pending_approval' ? 'Not yet (awaiting approval)' : 'Nobody')}</Row>
        <Row label="Deadline">{i.due_at ? formatDate(i.due_at, true) : '—'}</Row>
        <Row label="Created">{formatDate(i.created_at, true)} by {i.created_by}</Row>
        {i.instructions && <Row label="Instructions"><span className="whitespace-pre-wrap">{i.instructions}</span></Row>}
        {i.observations && <Row label="Officer's observations"><span className="whitespace-pre-wrap">{i.observations}</span></Row>}
        {i.review_notes && <Row label="Review notes"><span className="whitespace-pre-wrap">{i.review_notes}</span></Row>}
      </dl>

      {i.detection && (
        <section>
          <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">AI / satellite detection</h3>
          <dl className="divide-y divide-line-subtle rounded border border-line px-2">
            <Row label="Source">{i.detection.source_table === 'gv_flood_extent' ? 'Sentinel-1 flood extent' : 'Hazard event'} <span className="text-content-subtle">({i.detection.source_id})</span></Row>
            <Row label="Observed">{formatDate(i.detection.observed_on)}</Row>
            <Row label="Detected">{formatDate(i.detection.detected_at, true)}</Row>
            <Row label="Model / method">{i.detection.model_version ?? '—'}{i.detection.source_dataset ? ` · ${i.detection.source_dataset}` : ''}</Row>
            <Row label="Affected area">{i.detection.affected_area_km2 != null ? `${i.detection.affected_area_km2.toFixed(2)} km²` : 'not estimated (district-level score)'}</Row>
            {i.detection.severity && <Row label="Severity">{i.detection.severity}</Row>}
            <Row label="Status">Suspected — not physically verified until an administrator verifies a field report.</Row>
          </dl>
        </section>
      )}

      {i.reports.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Field findings</h3>
          {i.reports.map((r) => (
            <article key={r.id} className="rounded border border-line p-2">
              <p className="flex flex-wrap items-center gap-1.5">
                <Badge tone={r.verification_result === 'confirmed' ? 'high' : r.verification_result === 'not_confirmed' ? 'ok' : 'watch'}>{RESULT_LABEL[r.verification_result]}</Badge>
                <Badge tone="neutral">{CONDITION_LABEL[r.observed_condition] ?? r.observed_condition}</Badge>
                {r.severity && <Badge tone="neutral">{r.severity}</Badge>}
              </p>
              <dl className="mt-1 divide-y divide-line-subtle">
                <Row label="Observed">{formatDate(r.observed_at, true)} by {r.submitted_by}</Row>
                <Row label="Position"><span className="gv-numeric">{r.latitude.toFixed(6)}, {r.longitude.toFixed(6)}</span>
                  {' '}<span className="text-content-subtle">({r.position_source.replace('_', ' ')}{r.gps_accuracy_m != null ? `, ±${Math.round(r.gps_accuracy_m)} m` : ''}{r.position_adjusted ? ', adjusted' : ''})</span></Row>
                {r.area_ha != null && <Row label="Land boundary">{formatArea(r.area_ha)}</Row>}
                {r.drought_findings && <Row label="Drought">{r.drought_findings}</Row>}
                {r.flood_findings && <Row label="Flood">{r.flood_findings}</Row>}
                {r.stress_findings && <Row label="Crop stress">{r.stress_findings}</Row>}
                {r.notes && <Row label="Notes">{r.notes}</Row>}
              </dl>
            </article>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Photographs ({i.evidence.length})</h3>
        {i.evidence.length === 0 ? <p className="text-content-subtle">No photographs yet.</p> : (
          <div className="flex flex-wrap gap-2">{i.evidence.map((e) => <EvidenceThumb key={e.id} item={e} />)}</div>
        )}
      </section>

      <section>
        <h3 className="mb-1 text-micro font-semibold uppercase tracking-wider text-content-subtle">History</h3>
        <ol className="space-y-1.5 border-l border-line pl-3">
          {i.history.map((h) => (
            <li key={h.id}>
              <p><span className="font-medium">{h.action.replace(/_/g, ' ')}</span>
                {h.to_status && <> → <StatusBadge status={h.to_status} /></>}
                {h.to_officer_username && h.from_officer_username !== h.to_officer_username && <span className="text-content-muted"> · officer {h.to_officer_username}</span>}
              </p>
              <p className="text-micro text-content-subtle">{formatDate(h.occurred_at, true)} · {h.actor}{h.actor_role ? ` (${h.actor_role})` : ''}</p>
              {h.remarks && <p className="text-content-muted">“{h.remarks}”</p>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

/** Inspection polygon(s) and markers as map features. */
export function inspectionAreas(items: { inspection_id: string; status: string; source: string; title: string; boundary?: Polygonal | null }[], selectedId: string | null, kindOf: (i: { status: string; source: string }) => MarkerKind): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: items.filter((i) => i.boundary).map((i) => ({
      type: 'Feature',
      geometry: i.boundary as unknown as GeoJSON.Geometry,
      properties: { id: i.inspection_id, kind: kindOf(i), label: i.title, selected: i.inspection_id === selectedId },
    })),
  }
}
