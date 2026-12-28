import type { ReactNode } from 'react'

/** A page's heading row: its name, one line under it, and its actions. */
export default function PageHeader({ title, description, actions, tabs }: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  /** A tab strip under the heading, for a page with several views. */
  tabs?: ReactNode
}) {
  return (
    <div className="pb-1">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-h2 text-content sm:text-h1">{title}</h1>
          {description && <p className="mt-1 text-sm text-content-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {tabs && <div className="mt-4 border-b border-line">{tabs}</div>}
    </div>
  )
}
