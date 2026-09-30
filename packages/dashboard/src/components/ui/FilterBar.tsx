// packages/dashboard/src/components/ui/FilterBar.tsx
import type { ReactNode } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { cn } from '@/lib/cn'

// A filter toolbar: a labelled strip, the controls, and a summary row.
//
// Purely presentational — it renders whatever controls it is given and owns no
// state, so the pages keep their existing handlers, query parameters and
// requests untouched.
//
// It exists because filter groups had grown into bare grids of <Field> inside a
// <Panel>, visually identical to a panel of data. The strip names the region as
// filters, and the summary row is where "showing N of M" belongs — so the count
// sits with the controls that produced it rather than floating above a table.

export interface FilterBarProps {
  /** The controls. Supply the grid classes that suit the page's field count. */
  children: ReactNode
  /** Right side of the header strip — export buttons, a reset control. */
  actions?: ReactNode
  /**
   * Summary line under the controls, e.g. "12 of 40 accounts shown". Announced
   * politely, because it changes as a direct result of the user's typing.
   */
  summary?: ReactNode
  title?: string
  className?: string
}

export default function FilterBar({
  children,
  actions,
  summary,
  title = 'Filters',
  className,
}: FilterBarProps) {
  return (
    <div className={cn('rounded border border-line bg-surface', className)}>
      <div className="flex items-center justify-between gap-3 border-b border-line-subtle px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <SlidersHorizontal
            className="h-3.5 w-3.5 shrink-0 text-content-subtle"
            aria-hidden="true"
          />
          <h2 className="truncate text-label font-semibold uppercase tracking-wider text-content-muted">
            {title}
          </h2>
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>

      <div className="p-4">{children}</div>

      {summary && (
        <div className="border-t border-line-subtle bg-surface-sunken/40 px-4 py-2">
          <p className="text-caption text-content-subtle" aria-live="polite">
            {summary}
          </p>
        </div>
      )}
    </div>
  )
}
