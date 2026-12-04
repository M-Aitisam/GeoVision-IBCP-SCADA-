// packages/dashboard/src/lib/officer.ts
//
// Pure helpers for the field officer dashboard: how old a figure is, whether
// that is too old to call current, and how a hazard level is shown. Kept here
// (not in components) so the rules are unit-tested and identical on every page.
import { severityTone, type BadgeTone } from '@/components/ui/Badge'
import { daysSince } from './staleWindow'

/**
 * How many days old each input may be before it is labelled outdated. Set
 * from each product's own cadence plus its normal publishing lag, so a 16-day
 * composite is not called stale on day 10.
 */
export const MAX_AGE_DAYS: Record<string, number> = {
  chirps: 10, // daily; CHIRPS publishes with a lag of days to weeks
  mod11a2: 16, // 8-day composite
  mod13q1: 32, // 16-day composite
  sentinel1: 24, // 12-day revisit
  sentinel2: 20, // 5-day revisit, cloud gaps
  hazards: 14, // weekly analytics cycle
  forecast: 21, // mirrors FORECAST_MAX_INPUT_AGE_DAYS in app/services/ml/forecast.py
  flood: 30,
}

export const DATASET_LABEL: Record<string, string> = {
  chirps: 'Rainfall (CHIRPS)',
  mod11a2: 'Land surface temperature (MODIS)',
  mod13q1: 'Vegetation NDVI/EVI (MODIS)',
  sentinel1: 'Radar (Sentinel-1)',
  sentinel2: 'Optical (Sentinel-2)',
}

export interface Freshness {
  /** Null when there is no date at all: "no data", which is never "current". */
  ageDays: number | null
  stale: boolean
  label: string
}

export function freshness(isoDate: string | null | undefined, maxDays: number, today?: Date): Freshness {
  if (!isoDate) return { ageDays: null, stale: true, label: 'no data' }
  const ageDays = daysSince(isoDate.slice(0, 10), today)
  const when = ageDays <= 0 ? 'today' : ageDays === 1 ? '1 day ago' : `${ageDays} days ago`
  return { ageDays, stale: ageDays > maxDays, label: ageDays > maxDays ? `outdated · ${when}` : when }
}

/** The badge tone for a hazard level, including the multi-hazard LOW…CRITICAL scale. */
export function levelTone(level: string | null | undefined): BadgeTone {
  switch ((level ?? '').toUpperCase()) {
    case 'LOW':
      return 'ok'
    case 'MEDIUM':
      return 'watch'
    case 'INSUFFICIENT_DATA':
      return 'unknown'
    default:
      return severityTone(level)
  }
}

/** A level as words. Missing is "Not assessed", never "Normal". */
export function levelLabel(level: string | null | undefined): string {
  if (!level) return 'Not assessed'
  if (level.toUpperCase() === 'INSUFFICIENT_DATA') return 'Insufficient data'
  return level.charAt(0).toUpperCase() + level.slice(1).toLowerCase()
}

/**
 * The district a page should show: the one in the URL when the officer is
 * assigned to it, otherwise their first. Never a district outside the list
 * (the API would refuse it anyway).
 */
export function pickDistrict(assigned: string[], requested: string | null | undefined): string | null {
  if (requested && assigned.includes(requested)) return requested
  return assigned[0] ?? null
}

export function districtName(d: { district?: string | null; region_id: string } | null | undefined): string {
  if (!d) return 'Unknown district'
  return d.district || d.region_id
}

export function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—'
  const date = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    timeZone: withTime ? undefined : 'UTC',
  })
}

// ---------------------------------------------------------------------------
// Report form validation. Mirrors OfficerReportRequest in
// app/api/v1/endpoints/officer.py so mistakes are caught before a round trip;
// the server validates again and is the authority.
// ---------------------------------------------------------------------------

export interface ReportDraft {
  region_id: string
  category: string
  title: string
  description: string
  observed_at: string // datetime-local value, local time
  location_description: string
  latitude: string
  longitude: string
  severity: string
  notes: string
}

export type ReportErrors = Partial<Record<keyof ReportDraft | 'photos', string>>

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']

export function validateReport(
  draft: ReportDraft,
  assigned: string[],
  photos: File[] = [],
  limits: { maxBytes: number; maxCount: number } = { maxBytes: 5 * 1024 * 1024, maxCount: 5 },
  now: Date = new Date()
): ReportErrors {
  const errors: ReportErrors = {}
  if (!assigned.includes(draft.region_id)) errors.region_id = 'Choose one of your assigned districts.'
  if (!draft.category) errors.category = 'Choose a category.'
  const title = draft.title.trim()
  if (title.length < 3) errors.title = 'Give the report a title (at least 3 characters).'
  else if (title.length > 200) errors.title = 'Keep the title under 200 characters.'
  const description = draft.description.trim()
  if (description.length < 3) errors.description = 'Describe what you observed.'
  else if (description.length > 4000) errors.description = 'Keep the description under 4,000 characters.'
  if (draft.observed_at) {
    const when = new Date(draft.observed_at)
    if (Number.isNaN(when.getTime())) errors.observed_at = 'Enter a valid date and time.'
    else if (when.getTime() > now.getTime() + 5 * 60_000) errors.observed_at = 'The observation time cannot be in the future.'
  }
  const hasLat = draft.latitude.trim() !== ''
  const hasLon = draft.longitude.trim() !== ''
  if (hasLat !== hasLon) errors.latitude = 'Give both latitude and longitude, or neither.'
  if (hasLat) {
    const lat = Number(draft.latitude)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) errors.latitude = 'Latitude must be between -90 and 90.'
  }
  if (hasLon) {
    const lon = Number(draft.longitude)
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) errors.longitude = 'Longitude must be between -180 and 180.'
  }
  if (photos.length > limits.maxCount) errors.photos = `Attach at most ${limits.maxCount} photos.`
  const bad = photos.find((f) => !PHOTO_TYPES.includes(f.type))
  if (bad) errors.photos = `${bad.name} is not a JPEG, PNG or WebP image.`
  const big = photos.find((f) => f.size > limits.maxBytes)
  if (big) errors.photos = `${big.name} is larger than ${Math.round(limits.maxBytes / 1024 / 1024)} MB.`
  return errors
}

/** A datetime-local value for "now" in the browser's time zone. */
export function localNow(now: Date = new Date()): string {
  const offset = now.getTimezoneOffset() * 60_000
  return new Date(now.getTime() - offset).toISOString().slice(0, 16)
}

/**
 * How one stored flood-extent check reads. A check that ran and found no new
 * water is a real result ("No new water detected"), not a missing one; only a
 * row with neither a severity nor a completed status is "Not assessed".
 */
export function floodCheckResult(f: {
  status?: string | null
  severity?: string | null
  inundation_area_km2?: number | null
}): { label: string; tone: BadgeTone } {
  if (f.severity) return { label: levelLabel(f.severity), tone: levelTone(f.severity) }
  if ((f.status ?? '').toLowerCase() === 'ok' && (f.inundation_area_km2 ?? 0) === 0) {
    return { label: 'No new water detected', tone: 'ok' }
  }
  if (f.status && f.status.toLowerCase() !== 'ok') return { label: f.status.replace(/_/g, ' '), tone: 'unknown' }
  return { label: 'Not assessed', tone: 'unknown' }
}
