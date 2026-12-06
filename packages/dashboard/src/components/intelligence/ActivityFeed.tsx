// packages/dashboard/src/components/intelligence/ActivityFeed.tsx
//
// "Who did what, just now": the newest audit-log entries written as sentences.
// Reads GET /intelligence/audit-logs (administrators only) and refreshes every
// 30 seconds. Every sentence is built from the stored row; an action this file
// does not know is still shown, in its raw form, rather than hidden.
'use client'

import Link from 'next/link'
import { Activity, CheckCircle2, ClipboardList, KeyRound, ShieldCheck, UserCog, XCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { EmptyState, ErrorState, PanelLoading } from '@/components/ui/States'
import { useActivityFeed } from '@/hooks/useOperations'
import { cn } from '@/lib/cn'
import { CATEGORY_LABEL } from '@/services/api/officerApi'
import type { AuditLogEntry } from '@/services/api/operationsApi'

type Tone = 'ok' | 'critical' | 'watch' | 'info' | 'neutral'

export interface ActivityLine {
  text: string
  tone: Tone
  kind: 'report' | 'review' | 'user' | 'security' | 'alert' | 'other'
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

const ROLE_WORD: Record<string, string> = {
  field_officer: 'Officer',
  operator: 'Operator',
  admin: 'Admin',
  super_admin: 'Super admin',
}

const REPORT_MOVE: Record<string, [string, ActivityLine['tone']]> = {
  start_review: ['started reviewing', 'watch'],
  escalate: ['escalated to admin', 'watch'],
  resolve: ['resolved internally', 'neutral'],
  confirm: ['confirmed', 'ok'],
  reject: ['rejected', 'critical'],
  return: ['returned to operators', 'watch'],
}

/** One audit row as a sentence. Exported for tests. */
export function describeActivity(e: AuditLogEntry): ActivityLine {
  const who = `${ROLE_WORD[e.actor_role ?? ''] ?? ''} ${e.actor ?? 'System'}`.trim()
  const d = e.detail ?? {}
  const failed = e.outcome && e.outcome !== 'success'

  if (e.action === 'incident.submit' || e.action === 'field_report.submit') {
    const label = CATEGORY_LABEL[str(d.category) ?? '']
    const what = label ? label.toLowerCase() : e.action === 'incident.submit' ? 'an incident' : 'a field report'
    const where = str(d.region_id)
    return {
      text: `${who} reported ${what}${where ? ` in ${where}` : ''}`,
      tone: 'info',
      kind: 'report',
    }
  }
  // The chain of command (field_report.<move>), and field_report.review from
  // before it, whose audit rows still carry the old upper-case states.
  const move = e.action.startsWith('field_report.') ? e.action.slice('field_report.'.length) : null
  if (move && move in REPORT_MOVE) {
    const [verb, tone] = REPORT_MOVE[move]
    return { text: `${who} ${verb} report ${e.entity_id ?? ''}`.trim(), tone, kind: 'review' }
  }
  if (e.action === 'field_report.review') {
    const to = str(d.to)
    const verb = to === 'CONFIRMED' ? 'confirmed' : to === 'REJECTED' ? 'rejected' : to === 'NEEDS_INVESTIGATION' ? 'flagged for investigation' : 'reviewed'
    return {
      text: `${who} ${verb} report ${e.entity_id ?? ''}`.trim(),
      tone: to === 'CONFIRMED' ? 'ok' : to === 'REJECTED' ? 'critical' : 'watch',
      kind: 'review',
    }
  }
  if (e.action === 'alert.acknowledge') return { text: `${who} acknowledged alert ${e.entity_id ?? ''}`.trim(), tone: 'watch', kind: 'alert' }
  if (e.action === 'event.verify') return { text: `${who} verified event ${e.entity_id ?? ''}`.trim(), tone: 'ok', kind: 'alert' }
  if (e.action === 'officer.assign_districts') return { text: `${who} changed district assignments for ${e.entity_id ?? 'an officer'}`, tone: 'neutral', kind: 'user' }
  if (e.action.startsWith('user.')) {
    const target = e.entity_id ?? 'a user'
    const map: Record<string, string> = {
      'user.created': `created account ${target}`,
      'user.deleted': `deleted account ${target}`,
      'user.restored': `restored account ${target}`,
      'user.role_change': `changed the role of ${target}${str(d.to) ? ` to ${d.to}` : ''}`,
      'user.status_change': `changed the status of ${target}`,
      'user.updated': `updated account ${target}`,
      'user.password_reset': `reset the password of ${target}`,
      'user.password_changed': 'changed their password',
      'user.registered': 'registered',
      'user.google_linked': 'linked Google sign-in',
    }
    const security = e.action.includes('password')
    return { text: `${who} ${map[e.action] ?? e.action}`, tone: security ? 'watch' : 'neutral', kind: security ? 'security' : 'user' }
  }
  return { text: `${who}: ${e.action}${e.entity_id ? ` (${e.entity_id})` : ''}${failed ? ` (${e.outcome})` : ''}`, tone: failed ? 'critical' : 'neutral', kind: 'other' }
}

/** "just now", "5 min ago", "3 h ago", "2 d ago". Exported for tests. */
export function timeAgo(iso: string | null, now: Date = new Date()): string {
  if (!iso) return ''
  const s = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

const ICON: Record<ActivityLine['kind'], ReactNode> = {
  report: <ClipboardList className="h-3.5 w-3.5" />,
  review: <ShieldCheck className="h-3.5 w-3.5" />,
  user: <UserCog className="h-3.5 w-3.5" />,
  security: <KeyRound className="h-3.5 w-3.5" />,
  alert: <Activity className="h-3.5 w-3.5" />,
  other: <Activity className="h-3.5 w-3.5" />,
}

const DOT: Record<Tone, string> = {
  ok: 'bg-sev-ok-soft text-sev-ok',
  critical: 'bg-sev-critical-soft text-sev-critical',
  watch: 'bg-sev-watch-soft text-sev-watch',
  info: 'bg-brand/10 text-brand',
  neutral: 'bg-surface-sunken text-content-muted',
}

export default function ActivityFeed() {
  const feed = useActivityFeed(true)
  const entries = feed.data?.entries ?? []

  return (
    <Panel flush>
      <PanelHeader
        title="Live activity"
        subtitle="Reports, reviews and account changes · refreshes every 30 s"
        actions={
          <Link href="/admin/audit-logs" className="text-caption font-medium text-brand hover:underline">
            Full audit log
          </Link>
        }
      />
      {feed.isLoading ? (
        <PanelLoading rows={4} />
      ) : feed.isError ? (
        <ErrorState message="The audit log did not respond." onRetry={() => feed.refetch()} />
      ) : entries.length === 0 ? (
        <EmptyState title="No activity yet" description="Reports, reviews and account changes will appear here as they happen." />
      ) : (
        <ol className="gv-stagger relative space-y-0 p-4" aria-label="Recent activity">
          {/* The vertical rail behind the dots. */}
          <span aria-hidden="true" className="absolute bottom-6 left-[1.85rem] top-6 w-px bg-line" />
          {entries.map((e) => {
            const line = describeActivity(e)
            const icon =
              line.kind === 'review' && line.tone === 'ok' ? <CheckCircle2 className="h-3.5 w-3.5" />
              : line.kind === 'review' && line.tone === 'critical' ? <XCircle className="h-3.5 w-3.5" />
              : ICON[line.kind]
            return (
              <li key={e.id} className="relative flex items-start gap-3 py-2">
                <span className={cn('relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ring-4 ring-surface', DOT[line.tone])}>
                  {icon}
                </span>
                <span className="min-w-0 flex-1 pt-1">
                  <span className="block text-sm leading-snug text-content">{line.text}</span>
                  <time dateTime={e.occurred_at ?? undefined} className="text-micro text-content-subtle">
                    {timeAgo(e.occurred_at)}
                  </time>
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </Panel>
  )
}
