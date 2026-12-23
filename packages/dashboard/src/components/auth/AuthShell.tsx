// packages/dashboard/src/components/auth/AuthShell.tsx
'use client'

// Shared frame for sign-in and register, in the landing page's visual
// language: the form on the theme's own canvas, and beside it the landing hero
// — the live acquisition field, the gradient headline and the deployment
// constants.
//
// The right panel is orientation, not data: a signed-out visitor has no
// session, so nothing in it is a reading. It is dropped below `lg` rather than
// stacked, because a form the user must scroll past a banner to reach is worse
// than no banner.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'

import HeroCanvas from '@/components/landing/HeroCanvas'
import UtcClock from '@/components/landing/UtcClock'

// The same constants the landing hero pins to its base.
const CONSTANTS = [
  { k: '119', v: 'districts', s: 'monitored' },
  { k: '3', v: 'portals', s: 'admin · operator · field' },
  { k: 'Field', v: 'reports', s: 'from officers on the ground' },
]

export interface AuthShellProps {
  /** Small uppercase label above the title, e.g. "Console access". */
  eyebrow: string
  title: string
  subtitle: ReactNode
  children: ReactNode
  /** Line under the form, e.g. the link to the other auth page. */
  footer?: ReactNode
  /** Shown above the eyebrow, e.g. a link back to the portal choice. */
  above?: ReactNode
  /** Children are laid out without the raised form card (the portal chooser). */
  bare?: boolean
}

export default function AuthShell({ eyebrow, title, subtitle, children, footer, above, bare }: AuthShellProps) {
  return (
    <div className="min-h-screen bg-canvas text-content lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      {/* ---- Form column ------------------------------------------------ */}
      <main className="relative flex min-h-screen flex-col overflow-hidden px-6 py-8 sm:px-10 lg:px-16">
        {/* Atmosphere, kept faint so the form stays the subject. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 gv-grid opacity-[0.35]" />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-40 -top-40 h-[28rem] w-[28rem] rounded-full blur-3xl"
          style={{ background: 'radial-gradient(circle, hsl(var(--gv-accent) / 0.14), transparent 65%)' }}
        />
        {/* Below lg the hero panel is gone; this accent rule carries its colour. */}
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[hsl(var(--gv-primary))] via-[hsl(var(--gv-accent))] to-transparent lg:hidden"
        />

        <header className="relative flex items-center justify-between gap-4">
          <Link href="/" className="inline-flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 items-center justify-center rounded-sm bg-brand text-xs font-bold text-brand-fg shadow-sm"
            >
              GV
            </span>
            <span className="text-sm font-semibold tracking-tight">
              GeoVision<span className="text-content-subtle"> / PIDAS</span>
            </span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-caption text-content-subtle transition-colors hover:text-content"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to site
          </Link>
        </header>

        <div className="relative flex flex-1 flex-col justify-center py-6 lg:py-8">
          <div className={bare ? 'mx-auto w-full max-w-md' : 'mx-auto w-full max-w-sm'}>
            {above && <div className="mb-6">{above}</div>}
            <div className="flex items-center gap-3">
              <span aria-hidden="true" className="h-px w-8 bg-gradient-to-r from-[hsl(var(--gv-accent))] to-transparent" />
              <span className="text-micro font-semibold uppercase tracking-[0.22em] text-brand">{eyebrow}</span>
            </div>
            <h1 className="mt-4 text-display-sm font-semibold tracking-[-0.03em]">{title}</h1>
            <p className="mt-2 text-sm leading-relaxed text-content-muted">{subtitle}</p>

            {/* The form sits on a raised surface with the landing page's
                corner brackets, so it reads as one instrument, not loose
                fields on a background. */}
            {bare ? (
              <div className="mt-8">{children}</div>
            ) : (
              <div className="mt-8 rounded-lg border border-line bg-surface/90 p-6 shadow-lg backdrop-blur-sm sm:p-7">
                {children}
              </div>
            )}

            {footer && <div className="mt-6 text-center text-caption text-content-subtle">{footer}</div>}
          </div>
        </div>

        <footer className="relative flex flex-wrap items-center justify-between gap-2 text-micro text-content-subtle">
          <span>Drought levels are early indicators, not official warnings.</span>
          <span className="tracking-[0.18em]">
            <UtcClock />
          </span>
        </footer>
      </main>

      {/* ---- Hero panel (lg+) -------------------------------------------- */}
      <aside
        aria-hidden="true"
        className="relative hidden overflow-hidden bg-[hsl(var(--gv-overlay))] text-white lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col"
      >
        <div className="absolute inset-0 bg-gradient-to-br from-[#0b3d2a] via-[#0f5132] to-[#052e1c]" />
        <div
          className="pointer-events-none absolute inset-0 opacity-90"
          style={{
            maskImage: 'radial-gradient(ellipse 85% 80% at 60% 40%, black 25%, transparent 80%)',
            WebkitMaskImage: 'radial-gradient(ellipse 85% 80% at 60% 40%, black 25%, transparent 80%)',
          }}
        >
          <HeroCanvas />
        </div>
        <div className="absolute inset-0 gv-grid opacity-[0.07]" />
        <div
          className="absolute -right-1/4 top-1/4 h-[60vh] w-[60vh] rounded-full blur-3xl"
          style={{ background: 'radial-gradient(circle, hsl(var(--gv-primary) / 0.28), transparent 65%)' }}
        />

        <div className="relative flex flex-1 flex-col justify-between p-10 xl:p-14">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="inline-flex items-center gap-2 rounded-sm border border-white/15 bg-white/[0.06] px-2.5 py-1 backdrop-blur">
              <span className="gv-pulse h-1.5 w-1.5 rounded-full bg-sev-ok" />
              <span className="text-micro font-semibold uppercase tracking-[0.2em] text-white/75">
                Drought monitoring · Pakistan
              </span>
            </span>
          </div>

          <div>
            <p className="text-display font-semibold leading-[0.98] tracking-[-0.04em]">
              Know early.
              <br />
              <span className="text-emerald-300">Act early.</span>
            </p>
            <p className="mt-8 max-w-md text-sm leading-relaxed text-white/60">
              Drought conditions for every district of Pakistan, alerts when a district
              needs attention, and reports from officers in the field, all in one place.
            </p>

            <dl className="mt-10 grid max-w-xl grid-cols-3 divide-x divide-white/10 border-t border-white/10 pt-6">
              {CONSTANTS.map((c, i) => (
                <div key={c.v} className={i === 0 ? 'pr-4' : 'px-4'}>
                  <dt className="gv-numeric text-xl font-semibold leading-none">{c.k}</dt>
                  <dd className="mt-2 text-caption text-white/55">{c.v}</dd>
                  <dd className="mt-0.5 text-micro tracking-wider text-white/30">{c.s}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </aside>
    </div>
  )
}
