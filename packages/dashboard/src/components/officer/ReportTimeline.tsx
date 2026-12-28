// packages/dashboard/src/components/officer/ReportTimeline.tsx
//
// A report's journey along the chain of command: submitted, operator review,
// administrator review, decision. Built only from fields the API returns
// (reported_at, verification_status, triaged_*, escalated_at, reviewed_*); a
// step with no recorded time shows none rather than a guessed one.
import { Check, Clock, ShieldCheck, Send, UserCheck, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/cn'
import { normaliseState } from '@/lib/reportWorkflow'

type StepState = 'done' | 'current' | 'upcoming' | 'rejected' | 'skipped'

interface Step {
  label: string
  detail: string | null
  state: StepState
  icon: ReactNode
}

export interface TimelineReport {
  verification_status: string
  reported_at: string | null
  triaged_at?: string | null
  triaged_by?: string | null
  escalated_at?: string | null
  reviewed_at?: string | null
  reviewed_by?: string | null
}

export function reportSteps(r: TimelineReport, fmt: (d: string) => string): Step[] {
  const s = normaliseState(r.verification_status)
  const at = (when: string | null | undefined, who: string | null | undefined) =>
    when ? `${fmt(when)}${who ? ` by ${who}` : ''}` : null
  const resolved = s === 'resolved'
  const decided = s === 'confirmed' || s === 'rejected'
  const pastOperator = s === 'escalated_to_admin' || decided || resolved

  const operator: Step = {
    label: resolved ? 'Resolved by operator' : 'Operator review',
    detail: pastOperator
      ? at(r.triaged_at ?? r.escalated_at, r.triaged_by)
      : s === 'in_review'
        ? 'An operator is reviewing it'
        : 'Waiting for an operator',
    state: pastOperator ? 'done' : 'current',
    icon: <UserCheck className="h-3.5 w-3.5" />,
  }
  const admin: Step = {
    label: 'Admin review',
    detail: resolved
      ? 'Not needed'
      : s === 'escalated_to_admin'
        ? `Escalated${r.escalated_at ? ` ${fmt(r.escalated_at)}` : ''}`
        : decided
          ? 'Reviewed'
          : null,
    state: resolved ? 'skipped' : decided ? 'done' : s === 'escalated_to_admin' ? 'current' : 'upcoming',
    icon: s === 'escalated_to_admin' ? <Clock className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />,
  }
  const decision: Step = {
    label: s === 'rejected' ? 'Rejected' : resolved ? 'Closed' : 'Confirmed',
    detail: decided ? at(r.reviewed_at, r.reviewed_by) : resolved ? at(r.triaged_at, r.triaged_by) : null,
    state: s === 'confirmed' || resolved ? 'done' : s === 'rejected' ? 'rejected' : 'upcoming',
    icon: s === 'rejected' ? <X className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />,
  }
  return [
    {
      label: 'Submitted',
      detail: r.reported_at ? fmt(r.reported_at) : null,
      state: 'done',
      icon: <Send className="h-3.5 w-3.5" />,
    },
    operator,
    admin,
    decision,
  ]
}

const DOT: Record<StepState, string> = {
  done: 'bg-sev-ok text-content-inverse border-sev-ok',
  current: 'bg-sev-watch-soft text-sev-watch border-sev-watch animate-pulse',
  upcoming: 'bg-surface text-content-subtle border-line',
  rejected: 'bg-sev-critical text-content-inverse border-sev-critical',
  skipped: 'bg-surface-sunken text-content-subtle border-line border-dashed',
}

export default function ReportTimeline({ report, fmt }: { report: TimelineReport; fmt: (d: string) => string }) {
  const steps = reportSteps(report, fmt)
  return (
    <ol aria-label="Report progress" className="flex items-start">
      {steps.map((step, i) => (
        <li key={step.label} className="relative flex flex-1 flex-col items-center text-center">
          {i > 0 && (
            <span
              aria-hidden="true"
              className={cn(
                'absolute right-1/2 top-3.5 h-0.5 w-full -translate-y-1/2',
                step.state === 'upcoming' || step.state === 'skipped' ? 'bg-line' : step.state === 'rejected' ? 'bg-sev-critical' : 'bg-sev-ok'
              )}
            />
          )}
          <span
            className={cn('relative z-10 flex h-7 w-7 items-center justify-center rounded-full border-2 transition-colors duration-gv', DOT[step.state])}
          >
            {step.icon}
          </span>
          <span className={cn('mt-1.5 text-caption font-medium', (step.state === 'upcoming' || step.state === 'skipped') && 'text-content-subtle')}>
            {step.label}
            <span className="sr-only"> ({step.state === 'rejected' ? 'done' : step.state})</span>
          </span>
          {step.detail && <span className="px-1 text-micro text-content-subtle">{step.detail}</span>}
        </li>
      ))}
    </ol>
  )
}
