// packages/dashboard/src/app/admin/components/AdminPage.tsx
'use client'

// The frame every admin page shares: the page's title, one line under it, and
// its actions.
import type { ReactNode } from 'react'

import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'

export default function AdminPage({
  title,
  description,
  actions,
  children,
}: {
  title: string
  description?: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <AppShell>
      <PageBody>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-section text-content">{title}</h1>
            {description && <p className="mt-0.5 text-sm text-content-muted">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        {children}
      </PageBody>
    </AppShell>
  )
}
