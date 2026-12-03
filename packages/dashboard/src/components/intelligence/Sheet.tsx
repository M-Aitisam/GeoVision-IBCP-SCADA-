// packages/dashboard/src/components/intelligence/Sheet.tsx
'use client'

// A side sheet on Radix Dialog (already a dependency): slides in from the right
// on tablet and desktop, rises as a bottom sheet on phones. Radix supplies the
// focus trap, Escape-to-close and aria wiring, as it does for Modal.
import * as RadixDialog from '@radix-ui/react-dialog'
import { ArrowLeft, X } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

export default function Sheet({
  open,
  onClose,
  onBack,
  eyebrow,
  title,
  subtitle,
  children,
  footer,
}: {
  open: boolean
  onClose: () => void
  /** Shown when there is somewhere to go back to. */
  onBack?: () => void
  eyebrow?: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  return (
    <RadixDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <RadixDialog.Portal>
        {/* Light scrim: the page behind is still context the user is reading. */}
        <RadixDialog.Overlay className="gv-overlay fixed inset-0 z-modal bg-black/25" />
        <RadixDialog.Content
          className={cn(
            'gv-sheet fixed z-modal flex flex-col border-line bg-surface shadow-xl focus:outline-none',
            // Phone: bottom sheet, most of the height, map still peeking above.
            'inset-x-0 bottom-0 max-h-[88vh] rounded-t-lg border-t',
            // Tablet and up: full-height right drawer.
            'sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[26rem] sm:rounded-none sm:border-l sm:border-t-0',
            'lg:w-[30rem]'
          )}
        >
          {/* Grab handle, phones only. */}
          <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" />
          <header className="flex items-start gap-2 border-b border-line-subtle px-4 py-3">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                aria-label="Back"
                className="mt-0.5 rounded-sm p-1 text-content-subtle hover:bg-surface-sunken hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
            <div className="min-w-0 flex-1">
              {eyebrow && (
                <p className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{eyebrow}</p>
              )}
              <RadixDialog.Title className="truncate text-sm font-semibold text-content">{title}</RadixDialog.Title>
              <RadixDialog.Description className={subtitle ? 'text-caption text-content-subtle' : 'sr-only'}>
                {subtitle ?? 'Intelligence details'}
              </RadixDialog.Description>
            </div>
            <RadixDialog.Close
              className="rounded-sm p-1 text-content-subtle hover:bg-surface-sunken hover:text-content focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              aria-label="Close"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </RadixDialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
          {footer && <footer className="border-t border-line-subtle px-4 py-3">{footer}</footer>}
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  )
}

/** A labelled block inside the drawer. */
export function Section({
  title,
  aside,
  children,
}: {
  title: string
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="border-b border-line-subtle py-3 last:border-b-0">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">{title}</h3>
        {aside && <span className="text-micro text-content-subtle">{aside}</span>}
      </div>
      {children}
    </section>
  )
}

/** Label / value row. A missing value is passed as <Unavailable/>, never 0. */
export function Row({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="shrink-0 text-caption text-content-subtle">{label}</dt>
      <dd className="min-w-0 text-right">
        <span className="gv-numeric text-label font-medium text-content">{value}</span>
        {hint && <span className="block text-micro text-content-subtle">{hint}</span>}
      </dd>
    </div>
  )
}

export function Unavailable({ children = 'Data unavailable' }: { children?: ReactNode }) {
  return <span className="font-normal text-content-subtle">{children}</span>
}
