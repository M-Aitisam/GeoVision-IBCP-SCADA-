'use client'

import Button from '@/components/ui/Button'
import { Select } from '@/components/ui/Field'
import { useToast } from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { useAssignableOperators, useAssignReport } from '@/hooks/useReportWorkflow'
import { normaliseState } from '@/lib/reportWorkflow'
import type { FieldReport } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'

/** Which operator is to review this report. Only operators of its district can be chosen. */
export default function AssignReport({ report }: { report: FieldReport }) {
  const { user } = useAuth()
  const toast = useToast()
  const open = ['pending_operator', 'in_review'].includes(normaliseState(report.verification_status))
  const operators = useAssignableOperators(report.report_id, open)
  const assign = useAssignReport()
  if (!open) return <p className="text-sm">{report.assigned_to ?? '—'}</p>

  async function give(username: string | null) {
    try {
      await assign.mutateAsync({ reportId: report.report_id, username })
      toast.success(username ? `Assigned to ${username}` : 'Assignment removed', report.report_id)
    } catch (error) {
      toast.error('Not assigned', apiErrorMessage(error))
    }
  }
  const list = operators.data ?? []
  if (operators.isError) return <p className="text-caption text-sev-high">{apiErrorMessage(operators.error)}</p>
  if (operators.data && list.length === 0) return <p className="text-caption text-content-subtle">No operator covers this district.</p>
  const me = list.find((o) => o.username === user?.username)
  return (
    <div className="space-y-2">
      <Select aria-label="Assigned to" value={report.assigned_to ?? ''} disabled={assign.isPending || operators.isLoading} onChange={(e) => void give(e.target.value || null)}>
        <option value="">Nobody</option>
        {/* Kept visible when that operator has since moved to another district. */}
        {report.assigned_to && !list.some((o) => o.username === report.assigned_to) && <option value={report.assigned_to}>{report.assigned_to}</option>}
        {list.map((o) => <option key={o.username} value={o.username}>{o.full_name || o.username}</option>)}
      </Select>
      {me && report.assigned_to !== me.username && (
        <Button size="sm" variant="secondary" loading={assign.isPending} onClick={() => void give(me.username)}>Assign to me</Button>
      )}
    </div>
  )
}
