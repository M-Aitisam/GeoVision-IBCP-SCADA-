// packages/dashboard/src/components/map/MapLegend.tsx
'use client'

// Map legend cards, stacked in the top-right corner of a map.
//
// One card per thing drawn: the active layer, then each overlay. A card for a
// layer with no data says so and why, and shows no colour key. Cards collapse
// to their heading; on a phone they start collapsed so the map stays visible.
import { AlertTriangle, ChevronDown, Loader2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { cn } from '@/lib/cn'
import type { MapLegendSpec } from '@/lib/mapLegends'

function startsOpen(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  return !window.matchMedia('(max-width: 639px)').matches
}

export function LegendCard({
  heading,
  subtitle,
  children,
  testId,
  defaultOpen = true,
}: {
  heading: string
  subtitle?: string
  children: ReactNode
  testId?: string
  /** Start folded: a stack of open cards covers the map. */
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(() => defaultOpen && startsOpen())
  return (
    <section
      aria-label={`Legend: ${heading}`}
      data-testid={testId}
      className="pointer-events-auto rounded border border-line bg-surface/95 shadow-sm"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-start justify-between gap-2 px-2.5 py-1.5 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
      >
        <span className="min-w-0">
          <span className="block text-caption font-semibold leading-tight text-content">{heading}</span>
          {open && subtitle && (
            <span className="mt-0.5 block text-micro leading-snug text-content-subtle">{subtitle}</span>
          )}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-content-subtle transition-transform', open ? 'rotate-180' : '')}
        />
      </button>
      {open && <div className="border-t border-line-subtle px-2.5 pb-2 pt-1.5">{children}</div>}
    </section>
  )
}

function Swatch({ colour }: { colour: string }) {
  const empty = colour === 'transparent'
  return (
    <span
      aria-hidden="true"
      className={cn(
        'mt-[1px] h-3 w-4 shrink-0 rounded-sm border',
        empty ? 'border-dashed border-content-subtle' : 'border-black/15'
      )}
      style={{ backgroundColor: colour }}
    />
  )
}

/** The body of a legend card for one spec. */
export function LegendBody({ spec }: { spec: MapLegendSpec }) {
  if (spec.status === 'loading') {
    return (
      <p role="status" className="flex items-center gap-1.5 text-caption text-content-muted">
        <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> Loading layer…
      </p>
    )
  }
  if (spec.status === 'unavailable') {
    return (
      <div role="status" className="space-y-1">
        <p className="flex items-start gap-1.5 text-caption font-medium text-content">
          <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sev-watch" />
          No data to show for this layer
        </p>
        {spec.reason && <p className="text-micro leading-snug text-content-muted">{spec.reason}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      {spec.kind === 'gradient' && spec.items.length > 2 && (
        // The ramp as one bar, then each step with its range below.
        <div aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-sm border border-black/15">
          {spec.items
            .filter((i) => i.label !== 'No data')
            .map((i) => (
              <span key={i.label} className="flex-1" style={{ backgroundColor: i.colour }} />
            ))}
        </div>
      )}
      <ul className="space-y-1">
        {spec.items.map((item) => (
          <li key={item.label} className="flex items-start gap-2 text-caption leading-tight text-content-muted">
            {spec.kind !== 'note' && <Swatch colour={item.colour} />}
            <span className="min-w-0 flex-1">{item.label}</span>
            {item.range && (
              <span className="shrink-0 whitespace-nowrap text-micro tabular-nums text-content-subtle">{item.range}</span>
            )}
          </li>
        ))}
      </ul>
      {spec.note && <p className="text-micro leading-snug text-content-subtle">{spec.note}</p>}
      {spec.footer && <p className="text-micro leading-snug text-content-subtle">{spec.footer}</p>}
    </div>
  )
}

/**
 * Top-right legend column over a map. `legends` render as cards in order;
 * `children` are extra cards (custom bodies) appended after them.
 */
export default function MapLegendStack({
  legends = [],
  children,
  className,
}: {
  legends?: MapLegendSpec[]
  children?: ReactNode
  className?: string
}) {
  return (
    <div
      aria-label="Map legend"
      role="group"
      className={cn(
        // Above Leaflet's panes (≤ 700) and MapLibre's canvas; below drawers.
        'pointer-events-none absolute right-2 top-2 z-[800] flex max-h-[calc(100%-1rem)] w-[min(15rem,calc(100%-4rem))] flex-col gap-1.5 overflow-y-auto',
        className
      )}
    >
      {legends.map((spec, i) => (
        // Only the main layer's card starts open; the others fold to one line.
        <LegendCard key={spec.id} heading={spec.heading} subtitle={spec.subtitle} testId={`legend-${spec.id}`} defaultOpen={i === 0}>
          <LegendBody spec={spec} />
        </LegendCard>
      ))}
      {children}
    </div>
  )
}
