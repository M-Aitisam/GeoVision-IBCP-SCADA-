import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'

// A filter toolbar: the controls, then how much they leave and what can be done
// with it.
//
// Purely presentational — it renders whatever controls it is given and owns no
// state, so the pages keep their existing handlers, query parameters and
// requests untouched.

export interface FilterBarProps {
  /** The controls. Supply the grid classes that suit the page's field count. */
  children: ReactNode
  /** Right of the summary — export buttons, a reset control. */
  actions?: ReactNode
  /**
   * Summary line under the controls, e.g. "12 of 40 accounts shown". Announced
   * politely, because it changes as a direct result of the user's typing.
   */
  summary?: ReactNode
  /** Accessible name of the toolbar. */
  title?: string
  className?: string
}

export default function FilterBar({ children, actions, summary, title = 'Filters', className }: FilterBarProps) {
  return (
    <section aria-label={title} className={cn('rounded-lg border border-line bg-surface p-4 shadow-sm', className)}>
      {children}
      {(summary || actions) && (
        <div className="mt-3 flex min-h-7 flex-wrap items-center justify-between gap-2">
          <p className="text-caption text-content-muted" aria-live="polite">{summary}</p>
          {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
        </div>
      )}
    </section>
  )
}
