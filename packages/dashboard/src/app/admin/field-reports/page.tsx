// packages/dashboard/src/app/admin/field-reports/page.tsx
'use client'

// Review queue for field officer reports and incidents. Listing uses the
// existing GET /field, review the existing POST /field/{id}/review (operator
// or administrator, audited); the officer sees the new status on their own
// dashboard straight away.
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardCheck } from 'lucide-react'
import AppShell from '@/components/shell/AppShell'
import PageBody from '@/components/shell/PageBody'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import { ReportStatus } from '@/components/officer/parts'
import { ReportDetail } from '@/components/officer/reports'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { Field, Select, Textarea } from '@/components/ui/Field'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { formatDate, levelTone } from '@/lib/officer'
import { fieldApi } from '@/services/api/geovisionApi'
import { CATEGORY_LABEL, STATUS_LABEL, type OfficerReport } from '@/services/api/officerApi'
import { apiErrorMessage } from '@/utils/axios'

const STATES = ['PENDING', 'NEEDS_INVESTIGATION', 'CONFIRMED', 'REJECTED'] as const

function ReviewForm({ report, onDone }: { report: OfficerReport; onDone: () => void }) {
  const toast = useToast()
  const client = useQueryClient()
  const [status, setStatus] = useState<string>(report.verification_status === 'PENDING' ? 'CONFIRMED' : report.verification_status)
  const [notes, setNotes] = useState(report.review_notes ?? '')
  const review = useMutation({
    mutationFn: () => fieldApi.review(report.report_id, status, notes.trim() || undefined),
    onSuccess: () => {
      toast.success('Review saved', `${report.report_id} is now ${STATUS_LABEL[status] ?? status}.`)
      void client.invalidateQueries({ queryKey: ['admin', 'field-reports'] })
      void client.invalidateQueries({ queryKey: ['officer'] })
      onDone()
    },
    onError: (err) => toast.error('Review not saved', apiErrorMessage(err)),
  })
  return (
    <form
      className="space-y-3 border-t border-line-subtle pt-4"
      onSubmit={(e) => {
        e.preventDefault()
        review.mutate()
      }}
    >
      <h3 className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Review decision</h3>
      <Field label="Status">
        {({ id }) => (
          <Select id={id} value={status} onChange={(e) => setStatus(e.target.value)}>
            {STATES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Notes for the officer">
        {({ id }) => <Textarea id={id} rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}
      </Field>
      <div className="flex justify-end">
        <Button type="submit" loading={review.isPending}>Save review</Button>
      </div>
    </form>
  )
}

function FieldReports() {
  const [status, setStatus] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ['admin', 'field-reports', status],
    queryFn: () => fieldApi.list({ status: status || undefined, limit: 200 }),
    staleTime: 30_000,
  })
  const rows = (list.data?.reports ?? []) as OfficerReport[]
  const pending = rows.filter((r) => r.verification_status === 'PENDING').length

  return (
    <AppShell title="Field reports">
      <PageBody>
        <Panel flush>
          <PanelHeader
            title={<span className="inline-flex items-center gap-2"><ClipboardCheck className="h-4 w-4" /> Field reports and incidents</span>}
            subtitle={list.data ? `${rows.length} shown${status ? '' : ` · ${pending} pending review`}` : undefined}
            actions={
              <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="h-8 w-48">
                <option value="">All statuses</option>
                {STATES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
              </Select>
            }
          />
          {list.isLoading ? (
            <PanelLoading rows={6} />
          ) : list.isError ? (
            <ErrorState message={apiErrorMessage(list.error)} onRetry={() => list.refetch()} />
          ) : rows.length === 0 ? (
            <EmptyState title="No reports" description={status ? 'No report has this status.' : 'Field officers have not submitted any reports yet.'} />
          ) : (
            <div key={status} className="gv-swap overflow-x-auto">
              <table className="w-full min-w-[48rem] text-caption">
                <thead className="border-b border-line text-left text-content-subtle">
                  <tr>
                    <th className="px-4 py-2 font-medium">Report</th>
                    <th className="font-medium">Type</th>
                    <th className="font-medium">District</th>
                    <th className="font-medium">Officer</th>
                    <th className="font-medium">Submitted</th>
                    <th className="font-medium">Severity</th>
                    <th className="pr-4 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.report_id} onClick={() => setOpen(r.report_id)}
                      className="cursor-pointer border-b border-line-subtle transition-colors duration-gv hover:bg-surface-sunken">
                      <td className="px-4 py-2.5">
                        <span className="block font-medium text-content">{r.title || r.observation.slice(0, 60)}</span>
                        <span className="text-content-subtle">{r.report_id}</span>
                      </td>
                      <td>{r.report_kind === 'incident' ? 'Incident' : r.report_kind === 'field_report' ? 'Field report' : 'Verification'}<br />
                        <span className="text-content-subtle">{CATEGORY_LABEL[r.category ?? ''] ?? r.hazard_type ?? ''}</span></td>
                      <td>{r.region_id}</td>
                      <td>{r.reported_by}</td>
                      <td>{formatDate(r.reported_at, true)}</td>
                      <td>{r.severity ? <Badge tone={levelTone(r.severity)}>{r.severity}</Badge> : '—'}</td>
                      <td className="pr-4"><ReportStatus status={r.verification_status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </PageBody>
      <ReportDetail reportId={open} onClose={() => setOpen(null)} footer={(r) => <ReviewForm report={r} onDone={() => setOpen(null)} />} />
    </AppShell>
  )
}

export default function FieldReportsPage() {
  return (
    <ProtectedRoute roles={['admin', 'operator']}>
      <FieldReports />
    </ProtectedRoute>
  )
}
