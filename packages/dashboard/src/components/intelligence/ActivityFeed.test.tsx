// packages/dashboard/src/components/intelligence/ActivityFeed.test.tsx
import { describe, expect, it } from 'vitest'
import type { AuditLogEntry } from '@/services/api/operationsApi'
import { describeActivity, timeAgo } from './ActivityFeed'

const entry = (over: Partial<AuditLogEntry>): AuditLogEntry => ({
  id: 1, occurred_at: null, actor: 'ali', actor_role: 'field_officer', action: 'x',
  entity_type: null, entity_id: null, outcome: 'success', detail: null, ...over,
})

describe('describeActivity', () => {
  it('writes an officer report as a sentence with category and district', () => {
    const l = describeActivity(entry({ action: 'incident.submit', detail: { category: 'flood_observation', region_id: 'Thatta' } }))
    expect(l.text).toBe('Officer ali reported flood observation in Thatta')
    expect(l.kind).toBe('report')
  })

  it('falls back to the report kind when the category is unknown', () => {
    expect(describeActivity(entry({ action: 'field_report.submit', detail: {} })).text).toBe('Officer ali reported a field report')
  })

  it('names the decision of a review and colours it', () => {
    const ok = describeActivity(entry({ actor: 'sara', actor_role: 'admin', action: 'field_report.review', entity_id: 'FR-1', detail: { to: 'CONFIRMED' } }))
    expect(ok).toMatchObject({ text: 'Admin sara confirmed report FR-1', tone: 'ok' })
    const no = describeActivity(entry({ actor: 'sara', actor_role: 'admin', action: 'field_report.review', entity_id: 'FR-2', detail: { to: 'REJECTED' } }))
    expect(no.tone).toBe('critical')
  })

  it('describes each move along the chain of command', () => {
    const line = (action: string, role = 'operator') =>
      describeActivity(entry({ actor: 'op1', actor_role: role, action, entity_id: 'FR-9', detail: {} }))
    expect(line('field_report.escalate').text).toBe('Operator op1 escalated to admin report FR-9')
    expect(line('field_report.resolve').text).toBe('Operator op1 resolved internally report FR-9')
    expect(line('field_report.confirm', 'admin')).toMatchObject({ tone: 'ok', kind: 'review' })
    expect(line('field_report.reject', 'admin').tone).toBe('critical')
    expect(line('field_report.return', 'admin').text).toMatch(/returned to operators/)
  })

  it('describes account changes and never hides an unknown action', () => {
    expect(describeActivity(entry({ actor: 'root', actor_role: 'super_admin', action: 'user.created', entity_id: 'bilal' })).text)
      .toBe('Super admin root created account bilal')
    expect(describeActivity(entry({ actor: null, actor_role: null, action: 'analytics.run_cycle', outcome: 'failure' })).text)
      .toBe('System: analytics.run_cycle (failure)')
  })
})

describe('timeAgo', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  it('reads as a short relative time', () => {
    expect(timeAgo('2026-12-05T11:59:30Z', now)).toBe('just now')
    expect(timeAgo('2026-12-05T11:55:00Z', now)).toBe('5 min ago')
    expect(timeAgo('2026-12-05T09:00:00Z', now)).toBe('3 h ago')
    expect(timeAgo('2026-12-03T12:00:00Z', now)).toBe('2 d ago')
    expect(timeAgo(null, now)).toBe('')
  })
})
