// packages/dashboard/src/lib/reportWorkflow.ts
//
// The field report chain of command, as the UI shows it. The server owns the
// rules (app/services/report_workflow.py): which moves exist, who may make
// them, and in which state. The Incident Review page renders the moves the
// server lists for this reviewer, so nothing here decides permissions.
import type { ReportState } from '@/services/api/geovisionApi'

export const REPORT_STATES: ReportState[] = [
  'pending_operator',
  'in_review',
  'escalated_to_admin',
  'confirmed',
  'rejected',
  'resolved',
]

export const REPORT_STATE_LABEL: Record<string, string> = {
  pending_operator: 'Awaiting operator',
  in_review: 'Operator reviewing',
  escalated_to_admin: 'Escalated to admin',
  confirmed: 'Confirmed',
  rejected: 'Rejected',
  resolved: 'Resolved by operator',
}

/** Reports stored before the workflow, if any are still served unmapped. */
const LEGACY: Record<string, ReportState> = {
  PENDING: 'pending_operator',
  NEEDS_INVESTIGATION: 'in_review',
  CONFIRMED: 'confirmed',
  REJECTED: 'rejected',
}

export function normaliseState(status: string | null | undefined): ReportState | string {
  if (!status) return 'pending_operator'
  return LEGACY[status] ?? status
}

export function reportStateLabel(status: string | null | undefined): string {
  const s = normaliseState(status)
  return REPORT_STATE_LABEL[s] ?? s
}

export type StateTone = 'neutral' | 'watch' | 'high' | 'ok' | 'critical'

export function reportStateTone(status: string | null | undefined): StateTone {
  switch (normaliseState(status)) {
    case 'confirmed':
      return 'ok'
    case 'rejected':
      return 'critical'
    case 'escalated_to_admin':
      return 'high'
    case 'in_review':
      return 'watch'
    default:
      return 'neutral'
  }
}

/** The queue each reviewer works from. Administrators see escalations only. */
export interface Queue {
  key: string
  label: string
  states: ReportState[]
}

const OPERATOR_QUEUES: Queue[] = [
  { key: 'triage', label: 'Needs triage', states: ['pending_operator', 'in_review'] },
  { key: 'escalated', label: 'Escalated', states: ['escalated_to_admin'] },
  { key: 'closed', label: 'Closed', states: ['confirmed', 'rejected', 'resolved'] },
]

const ADMIN_QUEUES: Queue[] = [{ key: 'escalated', label: 'Escalated to admin', states: ['escalated_to_admin'] }]

export function queuesFor(role: string | null | undefined): Queue[] {
  return role === 'admin' || role === 'super_admin' ? ADMIN_QUEUES : OPERATOR_QUEUES
}

/** Whether this role has a report notification queue (the bell's report section). */
export function hasReportQueue(role: string | null | undefined): boolean {
  return role === 'operator' || role === 'admin' || role === 'super_admin'
}

export function incidentReviewHref(reportId: string): string {
  return `/admin/field-reports/review?id=${encodeURIComponent(reportId)}`
}

/** Button style per move: the decisive ones stand out, the reversing ones recede. */
export function actionVariant(action: string): 'primary' | 'secondary' | 'outline' | 'danger' {
  if (action === 'escalate' || action === 'confirm') return 'primary'
  if (action === 'reject') return 'danger'
  if (action === 'return' || action === 'resolve') return 'outline'
  return 'secondary'
}
