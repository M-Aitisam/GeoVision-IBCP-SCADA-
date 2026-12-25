// packages/dashboard/src/app/admin/components/ActivityList.tsx
import { formatDateTime } from '@/lib/dateRange'
import type { ActivityEntry } from '@/services/api/adminOverviewApi'

/** "field_report.start_review" -> "Field report: start review". */
export function actionLabel(action: string): string {
  const [area, ...rest] = action.replace(/_/g, ' ').split('.')
  const lead = area.charAt(0).toUpperCase() + area.slice(1)
  return rest.length ? `${lead}: ${rest.join(' ')}` : lead
}

export default function ActivityList({ entries }: { entries: ActivityEntry[] }) {
  if (entries.length === 0) {
    return <p className="text-sm text-content-muted">No actions recorded yet.</p>
  }
  return (
    <ul className="divide-y divide-line-subtle text-sm">
      {entries.map((e) => (
        <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 py-2 first:pt-0 last:pb-0">
          <span className="min-w-0">
            <span className="font-medium text-content">{actionLabel(e.action)}</span>{' '}
            <span className="text-content-muted">by {e.actor ?? 'system'}</span>
            {e.outcome !== 'success' && <span className="text-sev-critical"> ({e.outcome})</span>}
          </span>
          <span className="gv-numeric text-caption text-content-subtle">{formatDateTime(e.occurred_at)}</span>
        </li>
      ))}
    </ul>
  )
}
