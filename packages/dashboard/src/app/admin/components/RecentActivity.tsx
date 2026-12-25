// packages/dashboard/src/app/admin/components/RecentActivity.tsx
'use client'

import Link from 'next/link'

import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useAuth } from '@/context/AuthContext'
import { useAuditLogs } from '@/hooks/useOperations'
import { isAdmin } from '@/lib/roles'
import { apiErrorMessage } from '@/utils/axios'
import ActivityList from './ActivityList'

/** The last 10 audit log entries. Administrators only, as on the server. */
export default function RecentActivity() {
  const { user } = useAuth()
  const admin = isAdmin(user?.role)
  const log = useAuditLogs({ limit: 10 }, admin)
  if (!admin) return null
  return (
    <Panel flush>
      <PanelHeader
        title="Recent activity"
        actions={<Link href="/admin/audit-logs" className="text-label font-medium text-brand hover:underline">View all</Link>}
      />
      <PanelBody>
        {log.isLoading ? (
          <PanelLoading rows={5} />
        ) : log.isError ? (
          <ErrorState message={apiErrorMessage(log.error)} onRetry={() => log.refetch()} />
        ) : (
          <ActivityList entries={log.data?.entries ?? []} />
        )}
      </PanelBody>
    </Panel>
  )
}
