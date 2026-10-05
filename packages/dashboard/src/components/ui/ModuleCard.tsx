// packages/dashboard/src/components/ui/ModuleCard.tsx
'use client'

// A navigable subsystem card: accent band, icon tile, heading, description and
// a connection status.
//
// Split out of the dashboard page because the status distinction is the whole
// point of the card and is easy to lose in a redesign. Two of the three
// subsystems are NOT connected, and a card that looks equally inviting for all
// three sends an operator to an empty page expecting telemetry. So:
//
//   - a live module gets full-contrast text, a coloured accent band, an icon
//     tile in its domain hue, and a hover lift
//   - an unconnected one is visibly quieter: grey band, muted icon, dimmed
//     heading, and a cursor that still works (the page exists and explains
//     itself) but makes no promise
//
// The accent is the domain hue — water, disaster, agriculture — never a severity
// colour. Nothing here should read as "all clear".
import Link from 'next/link'
import { ArrowRight, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'

export interface ModuleCardProps {
  name: string
  href: string
  icon: LucideIcon
  description: string
  /** `live` = backend serving data. `pending` = route exists, no feed yet. */
  status: 'live' | 'pending'
  /** Tailwind class for the domain hue, e.g. `text-domain-water`. */
  accentText: string
  /** Matching background class for the accent band, e.g. `bg-domain-water`. */
  accentBg: string
}

export default function ModuleCard({
  name,
  href,
  icon: Icon,
  description,
  status,
  accentText,
  accentBg,
}: ModuleCardProps) {
  const live = status === 'live'

  return (
    <Link
      href={href}
      className={cn(
        'group relative flex flex-col overflow-hidden rounded-lg border bg-surface',
        'transition-[border-color,box-shadow,transform] duration-gv ease-gv',
        'hover:-translate-y-0.5 hover:shadow-lg',
        live ? 'border-line' : 'border-line-subtle',
        live ? 'hover:border-line-strong' : 'hover:border-line'
      )}
    >
      {/* Accent band — the card's identity, and its first status signal. */}
      <span
        aria-hidden="true"
        className={cn('h-0.5 w-full', live ? accentBg : 'bg-sev-unknown/40')}
      />

      <div className="flex flex-1 flex-col p-5">
        <div className="flex items-start justify-between gap-3">
          <span
            aria-hidden="true"
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded border',
              live
                ? 'border-line bg-surface-sunken'
                : 'border-line-subtle bg-surface-sunken/60'
            )}
          >
            <Icon
              className={cn('h-5 w-5', live ? accentText : 'text-content-subtle')}
              aria-hidden="true"
            />
          </span>
          <ArrowRight
            aria-hidden="true"
            className={cn(
              'h-4 w-4 shrink-0 transition-transform duration-gv ease-gv',
              'group-hover:translate-x-0.5',
              live ? 'text-content-subtle group-hover:text-brand' : 'text-content-subtle/60'
            )}
          />
        </div>

        <h3
          className={cn(
            'mt-4 text-sm font-semibold tracking-tight',
            live ? 'text-content' : 'text-content-muted'
          )}
        >
          {name}
        </h3>
        <p className="mt-1.5 flex-1 text-caption leading-relaxed text-content-muted">
          {description}
        </p>

        {/* The honest label, unchanged in meaning from before the redesign. */}
        <span
          className={cn(
            'mt-4 inline-flex w-fit items-center gap-1.5 rounded-sm border px-1.5 py-0.5 text-micro font-semibold uppercase tracking-wider',
            live
              ? 'border-sev-ok/30 bg-sev-ok-soft text-sev-ok'
              : 'border-sev-unknown/30 bg-sev-unknown-soft text-sev-unknown'
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              'h-1.5 w-1.5 rounded-full',
              live ? 'gv-pulse bg-sev-ok' : 'bg-sev-unknown'
            )}
          />
          {live ? 'Live' : 'Not connected'}
        </span>
      </div>
    </Link>
  )
}
