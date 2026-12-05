// packages/dashboard/src/components/map/StreetViewPanel.tsx
'use client'

// Street-level imagery for a point on the GIS Command map, from Google Street
// View, a licensed provider.
//
// Embedded view: the Google Maps Embed API, which needs a browser key. This app
// is a static export, so any key it uses is visible in the page. It must be a
// key that is only allowed to call the Maps Embed API and only from this
// site's HTTP referrers. It comes from NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY at
// build time and is never written into the source.
//
// Without a key the panel still works: it opens the same place in Google Maps
// (a plain Maps URL, which needs no key) and says what is missing.
import { ExternalLink, X } from 'lucide-react'

export interface StreetViewPoint {
  lat: number
  lng: number
  /** Where the point came from, for the caption ("clicked point", a district name). */
  label: string
}

/** The configured Maps Embed API key, or null. Read at build time. */
export function streetViewKey(): string | null {
  const key = process.env.NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY?.trim()
  return key ? key : null
}

const fixed = (n: number) => n.toFixed(6)

/** Google Maps URL that opens Street View at the point. Keyless. */
export function streetViewLink(p: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${fixed(p.lat)},${fixed(p.lng)}`
}

/** Maps Embed API Street View URL for the point. */
export function streetViewEmbedUrl(p: { lat: number; lng: number }, key: string): string {
  const q = new URLSearchParams({ key, location: `${fixed(p.lat)},${fixed(p.lng)}`, fov: '90' })
  return `https://www.google.com/maps/embed/v1/streetview?${q}`
}

export default function StreetViewPanel({
  point,
  onClose,
  apiKey = streetViewKey(),
}: {
  point: StreetViewPoint | null
  onClose: () => void
  /** Overridable for tests; defaults to the build-time key. */
  apiKey?: string | null
}) {
  return (
    <section aria-label="Street-level view" className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-content">Street-level view</h3>
          <p className="truncate text-caption text-content-subtle">
            {point
              ? `${point.label} · ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}`
              : 'Click a place on the 2D map, or select a district'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close street-level view"
          className="rounded p-1 text-content-muted hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {point && apiKey && (
          <iframe
            title={`Street View near ${point.label}`}
            src={streetViewEmbedUrl(point, apiKey)}
            className="h-64 w-full rounded border border-line lg:h-80"
            loading="lazy"
            allowFullScreen
            // Google checks the referrer against the key's allowed sites.
            referrerPolicy="no-referrer-when-downgrade"
          />
        )}
        {point && !apiKey && (
          <p role="status" className="rounded border border-line bg-surface-sunken p-2 text-caption text-content-muted">
            Embedded street-level imagery is not configured. It needs a Google Maps Embed API key in{' '}
            <code>NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY</code> at build time, restricted to this site and to the Maps Embed
            API. The link below opens the same place in Google Maps now.
          </p>
        )}
        {point && (
          <a
            href={streetViewLink(point)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-caption font-medium text-brand hover:underline"
          >
            Open in Google Maps Street View
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        )}
        <p className="text-caption text-content-subtle">
          Imagery © Google. Coverage in Pakistan is mostly along major roads and in cities; where there is no
          panorama nearby, Google says so.
        </p>
      </div>
    </section>
  )
}
