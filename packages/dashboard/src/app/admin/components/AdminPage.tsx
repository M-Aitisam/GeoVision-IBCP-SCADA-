// packages/dashboard/src/app/admin/components/AdminPage.tsx
'use client'

// The frame every admin page shares: the page's title, one line under it, and
// its actions.
import type { ReactNode } from 'react'

import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import PageHeader from '@/components/shell/PageHeader'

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
        <PageHeader title={title} description={description} actions={actions} />
        {children}
      </PageBody>
    </AppShell>
  )
}
