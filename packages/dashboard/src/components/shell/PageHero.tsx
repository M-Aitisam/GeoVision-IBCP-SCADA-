// packages/dashboard/src/components/shell/PageHero.tsx
'use client'

// A banner surface for the top of a page: eyebrow label, heading, description,
// optional actions, and an optional strip of figures along the bottom.
//
// Built in layers, the same way HeroVideo is, and for the same reason: the
// backdrop is a finished design on its own, so the hero never depends on an
// asset being present.
//
//   1. base gradient        always painted
//   2. contour artwork      an authored SVG, always present in the repo
//   3. radial accent glows  depth, off to one side of the text
//   4. photograph           optional, picked up only if the file exists
//   5. scrims               guarantee text contrast over whatever is behind
//
// The photograph is deliberately last-in/first-out and opt-in: pass `imageSrc`
// once a file actually exists under /public. It used to default to a path that
// is not in the repo, which made every dashboard load log a 404 in the console
// (browsers log failed image loads; `onError` cannot suppress that). Without
// it, layers 1-3 are what shows — the intended look, not a degraded one. If a
// passed file fails to load, `onError` still drops the layer. See
// public/images/README.md.
import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'

export interface PageHeroProps {
  /** Small uppercase label above the heading. */
  eyebrow?: string
  title: ReactNode
  description?: ReactNode
  /** Right-aligned controls, vertically centred against the heading block. */
  actions?: ReactNode
  /** Rendered in a bordered strip along the bottom — typically figures. */
  footer?: ReactNode
  /**
   * Optional photograph under /public, e.g. '/images/geovision-dashboard.jpg'.
   * Omitted → backdrop only, and no request is made.
   * Decorative: it must never stand in for real geospatial data.
   */
  imageSrc?: string
  className?: string
}

export default function PageHero({
  eyebrow,
  title,
  description,
  actions,
  footer,
  imageSrc,
  className,
}: PageHeroProps) {
  const [imageOk, setImageOk] = useState(false)

  return (
    <section
      className={cn(
        'relative isolate overflow-hidden rounded-lg border border-line bg-[hsl(var(--gv-overlay))]',
        className
      )}
    >
      {/* 1 — base gradient */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-br from-[#05121f] via-[#08202f] to-[#020b15]"
      />

      {/* 2 — contour artwork. `text-*` drives its currentColor strokes. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 text-sky-200/70 [mask-image:linear-gradient(to_right,transparent,black_38%,black)]"
      >
        {/* A plain <img>, not next/image: `images.unoptimized` is on for the
            static export, so next/image would add a wrapper and no benefit. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/images/terrain-contours.svg"
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          className="h-full w-full object-cover opacity-90"
        />
      </div>

      {/* 3 — accent glows, kept to the right so they never sit under the text */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-24 -top-32 h-[26rem] w-[26rem] rounded-full opacity-60"
        style={{
          background:
            'radial-gradient(circle, hsl(var(--gv-accent) / 0.20), transparent 62%)',
        }}
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-40 right-1/4 h-[24rem] w-[24rem] rounded-full opacity-50"
        style={{
          background:
            'radial-gradient(circle, hsl(var(--gv-domain-agriculture) / 0.18), transparent 64%)',
        }}
      />

      {/* 4 — optional photograph */}
      {imageSrc && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageSrc}
            alt=""
            aria-hidden="true"
            loading="lazy"
            decoding="async"
            onLoad={() => setImageOk(true)}
            onError={() => setImageOk(false)}
            className={cn(
              'absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 ease-gv',
              // Right-weighted so the heading always sits over gradient, never
              // over whatever the photograph happens to show.
              '[mask-image:linear-gradient(to_right,transparent,transparent_30%,black)]',
              imageOk ? 'opacity-40' : 'opacity-0'
            )}
          />
        </>
      )}

      {/* 5 — scrims. Two directions, because text sits top-left. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-r from-[hsl(var(--gv-overlay))] via-[hsl(var(--gv-overlay)/0.78)] to-[hsl(var(--gv-overlay)/0.35)]"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-t from-[hsl(var(--gv-overlay)/0.85)] via-transparent to-transparent"
      />

      {/* Content. Text colours are fixed light rather than themed: this surface
          is dark in both themes, so `text-content` would vanish in light mode. */}
      <div className="relative">
        <div className="flex flex-col gap-5 px-5 py-6 sm:px-7 sm:py-8 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0 max-w-2xl">
            {eyebrow && (
              <p className="gv-index text-micro font-semibold uppercase text-cyan-300/90">
                {eyebrow}
              </p>
            )}
            <h2 className="mt-3 text-display-sm font-semibold tracking-tight text-white">
              {title}
            </h2>
            {description && (
              <p className="mt-2.5 max-w-xl text-sm leading-relaxed text-slate-300/90">
                {description}
              </p>
            )}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>

        {footer && (
          <div className="border-t border-white/10 bg-black/20 px-5 py-3.5 sm:px-7">{footer}</div>
        )}
      </div>
    </section>
  )
}
