import Link from 'next/link'

import { Panel, PanelHeader } from '@/components/ui/Card'
import { formatDateTime } from '@/lib/dateRange'
import { roleLabel } from '@/lib/roles'
import type { ActivityEntry } from '@/services/api/adminOverviewApi'
import { actionLabel } from './ActivityList'

/** The last recorded actions. `viewAll` links to the full log, which only administrators may open. */
export default function ActivityTable({ entries, viewAll = false }: { entries: ActivityEntry[]; viewAll?: boolean }) {
  return (
    <Panel flush>
      <PanelHeader title="Recent activity" actions={viewAll && <Link href="/admin/audit-logs" className="text-label font-medium text-brand hover:underline">View all</Link>} />
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Recent activity table">
        <table className="w-full min-w-[34rem] text-left text-sm">
          <caption className="sr-only">The last 10 recorded actions</caption>
          <thead className="border-b border-line text-caption text-content-subtle">
            <tr>
              <th scope="col" className="px-5 py-2.5 font-medium">Action</th>
              <th scope="col" className="px-3 py-2.5 font-medium">User</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Role</th>
              <th scope="col" className="px-5 py-2.5 text-right font-medium">Time</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((a) => (
              <tr key={a.id} className="border-b border-line-subtle last:border-0">
                <td className="px-5 py-2.5 font-medium text-content">{actionLabel(a.action)}</td>
                <td className="px-3 py-2.5 text-content-muted">{a.actor ?? 'System'}</td>
                <td className="px-3 py-2.5 text-content-muted">{a.actor_role ? roleLabel(a.actor_role) : '–'}</td>
                <td className="gv-numeric whitespace-nowrap px-5 py-2.5 text-right text-content-muted">{formatDateTime(a.occurred_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {entries.length === 0 && <p className="px-5 py-4 text-sm text-content-muted">No actions recorded yet.</p>}
      </div>
    </Panel>
  )
}
