// packages/dashboard/src/components/auth/PortalCards.tsx
'use client'

// The three sign-in portals as large, clickable cards: Admin, Operator and
// Field Officer. Used on the landing page (a row of three) and on the login
// page when no portal was chosen yet (a stack).
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'

import { cn } from '@/lib/cn'
import { PORTALS, portalHref, type Portal } from '@/lib/portals'

const ACCENTS: Record<Portal['key'], string> = {
  admin: 'from-emerald-600 to-green-500',
  operator: 'from-teal-600 to-emerald-500',
  field_officer: 'from-lime-600 to-green-500',
}

export default function PortalCards({
  layout = 'grid',
  onChoose,
}: {
  layout?: 'grid' | 'stack'
  /** Called on click, before navigation (the login page swaps its form in place). */
  onChoose?: (portal: Portal) => void
}) {
  const stack = layout === 'stack'
  return (
    <ul className={cn('grid gap-4', stack ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-3 md:gap-6')}>
      {PORTALS.map((p) => (
        <li key={p.key}>
          <Link
            href={portalHref(p.key)}
            onClick={() => onChoose?.(p)}
            aria-label={`${p.title} login`}
            className={cn(
              'group relative flex h-full overflow-hidden rounded-lg border border-line bg-surface shadow-sm',
              'transition-all duration-gv ease-gv hover:-translate-y-1 hover:border-brand/40 hover:shadow-lg',
              stack ? 'items-center gap-4 p-4' : 'flex-col p-7'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'absolute inset-x-0 top-0 h-1 bg-gradient-to-r opacity-80 transition-opacity group-hover:opacity-100',
                ACCENTS[p.key]
              )}
            />
            <span
              aria-hidden="true"
              className={cn(
                'flex shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-white shadow-sm',
                ACCENTS[p.key],
                stack ? 'h-12 w-12' : 'h-16 w-16'
              )}
            >
              <p.icon className={stack ? 'h-6 w-6' : 'h-8 w-8'} />
            </span>
            <span className={cn('min-w-0 flex-1', !stack && 'mt-6')}>
              <span className={cn('block font-semibold text-content', stack ? 'text-base' : 'text-xl')}>
                {p.title}
              </span>
              <span className="mt-1 block text-sm leading-relaxed text-content-muted">{p.description}</span>
            </span>
            <span
              className={cn(
                'inline-flex items-center gap-1.5 text-sm font-semibold text-brand',
                !stack && 'mt-6'
              )}
            >
              {stack ? null : 'Sign in'}
              <ArrowRight className="h-4 w-4 transition-transform duration-gv group-hover:translate-x-1" aria-hidden="true" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
