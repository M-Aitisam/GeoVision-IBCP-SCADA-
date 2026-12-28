// packages/dashboard/src/components/shell/AppShell.tsx
'use client'

// The frame for administrators, operators and read-only roles. The layout
// itself is ShellFrame; this fills in their menu, bell and drawer.
import type { ReactNode } from 'react'

import IntelligenceDrawer from '@/components/intelligence/IntelligenceDrawer'
import { useAuth } from '@/context/AuthContext'
import { useMyPages } from '@/hooks/usePagePermissions'
import { useReportNotifications } from '@/hooks/useReportWorkflow'
import { homeFor } from '@/lib/roles'
import { visibleSections } from './navigation'
import NotificationBell from './NotificationBell'
import ShellFrame from './ShellFrame'

export interface AppShellProps {
  children: ReactNode
  /** The page's name for screen readers, on a page that draws no heading of its own. */
  title?: string
  /** Full-bleed pages (the map) manage their own scrolling and padding. */
  flush?: boolean
}

export default function AppShell({ children, title, flush }: AppShellProps) {
  const { user } = useAuth()
  // The sidebar is the first place a configured restriction shows: a page
  // hidden from this role is simply not listed. The route guard is what
  // handles someone typing the URL anyway.
  const { keys: allowedPages } = useMyPages()
  // Reports waiting for this reviewer; the same polled answer the bell shows.
  const pending = useReportNotifications(Boolean(user)).data?.pending ?? 0

  return (
    <ShellFrame
      navLabel="Primary"
      homeHref={homeFor(user?.role)}
      sections={visibleSections(user?.role, allowedPages)}
      counts={{ '/admin/field-reports': { count: pending, label: 'waiting for you' } }}
      bell={<NotificationBell />}
      flush={flush}
    >
      {title && <h1 className="sr-only">{title}</h1>}
      {children}
      {/* The district and event drawer any module can open. */}
      <IntelligenceDrawer />
    </ShellFrame>
  )
}
