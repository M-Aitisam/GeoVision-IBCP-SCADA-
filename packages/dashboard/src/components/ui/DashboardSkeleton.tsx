import { Panel, PanelBody } from './Card'
import { StatCardSkeleton } from './StatCard'
import { TableSkeleton } from './SortableTable'
import { Skeleton } from './States'

/** A dashboard's own shape while its first figures load: four cards, three charts, a table. */
export default function DashboardSkeleton() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading the dashboard">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <StatCardSkeleton key={i} />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Panel key={i} flush>
            <div className="border-b border-line-subtle px-5 py-4"><Skeleton className="h-4 w-32" /></div>
            <PanelBody><Skeleton className="h-64 w-full" /></PanelBody>
          </Panel>
        ))}
      </div>
      <Panel flush><TableSkeleton rows={6} /></Panel>
    </div>
  )
}
