'use client'

import { Panel, PanelHeader } from '@/components/ui/Card'
import SortableTable, { type Column } from '@/components/ui/SortableTable'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useOperatorPerformance } from '@/hooks/useReportWorkflow'
import type { OperatorPerformance as Row } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'

export function duration(hours: number | null): string {
  if (hours === null) return '—'
  if (hours < 1) return `${Math.round(hours * 60)} min`
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`
}

const number = (key: keyof Row, header: string): Column<Row> => ({
  key, header, align: 'right', render: (r) => r[key] ?? '—', sortValue: (r) => r[key] as number | null,
})

const COLUMNS: Column<Row>[] = [
  { key: 'username', header: 'Operator', render: (r) => <span className="font-medium">{r.full_name || r.username}</span>, sortValue: (r) => r.full_name || r.username },
  number('reviewed', 'Reviewed'),
  number('reviewed_7d', 'Last 7 days'),
  number('escalated', 'Escalated'),
  number('resolved', 'Closed'),
  number('confirmed', 'Confirmed by admin'),
  number('rejected', 'Rejected by admin'),
  { ...number('median_hours', 'Typical time to decide'), render: (r) => duration(r.median_hours) },
  number('assigned_open', 'Assigned, open'),
]

/** Reports each operator reviewed. An operator gets their own row; administrators get everyone's. */
export default function OperatorPerformance({ own }: { own: boolean }) {
  const q = useOperatorPerformance()
  return (
    <Panel flush>
      <PanelHeader title={own ? 'My performance' : 'Operator performance'} />
      {q.isLoading ? (
        <PanelLoading rows={2} />
      ) : q.isError ? (
        <ErrorState message={apiErrorMessage(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <SortableTable rows={q.data ?? []} columns={COLUMNS} rowKey={(r) => r.username} pageSize={5} caption="Operator performance"
          empty={<p className="px-5 py-4 text-sm text-content-muted">There are no operator accounts yet.</p>} />
      )}
    </Panel>
  )
}
