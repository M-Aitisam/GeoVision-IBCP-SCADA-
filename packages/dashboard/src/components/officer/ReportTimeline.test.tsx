// packages/dashboard/src/components/officer/ReportTimeline.test.tsx
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import ReportTimeline, { reportSteps } from './ReportTimeline'

const fmt = (d: string) => d.slice(0, 10)
const base = { reported_at: '2026-12-01T09:00:00Z', reviewed_at: '2026-12-02T10:00:00Z', reviewed_by: 'sara' }

describe('reportSteps', () => {
  it('shows a new report waiting for an operator, with nothing decided', () => {
    const s = reportSteps({ ...base, verification_status: 'pending_operator', reviewed_at: null, reviewed_by: null }, fmt)
    expect(s.map((x) => x.state)).toEqual(['done', 'current', 'upcoming', 'upcoming'])
    expect(s[1].detail).toBe('Waiting for an operator')
    expect(s[3].detail).toBeNull()
  })

  it('maps a report stored before the workflow', () => {
    const s = reportSteps({ ...base, verification_status: 'PENDING', reviewed_at: null, reviewed_by: null }, fmt)
    expect(s[1].state).toBe('current')
  })

  it('moves an escalated report to the administrator', () => {
    const s = reportSteps(
      { ...base, verification_status: 'escalated_to_admin', triaged_at: '2026-12-01T12:00:00Z', triaged_by: 'op1', escalated_at: '2026-12-01T12:00:00Z' },
      fmt
    )
    expect(s.map((x) => x.state)).toEqual(['done', 'done', 'current', 'upcoming'])
    expect(s[1].detail).toBe('2026-12-01 by op1')
  })

  it('completes every step for a confirmed report and credits the administrator', () => {
    const s = reportSteps({ ...base, verification_status: 'confirmed' }, fmt)
    expect(s.map((x) => x.state)).toEqual(['done', 'done', 'done', 'done'])
    expect(s[3].detail).toBe('2026-12-02 by sara')
  })

  it('ends a rejected report on a rejected step', () => {
    const s = reportSteps({ ...base, verification_status: 'rejected' }, fmt)
    expect(s[3]).toMatchObject({ label: 'Rejected', state: 'rejected' })
  })

  it('skips the administrator for a report the operator resolved', () => {
    const s = reportSteps({ ...base, verification_status: 'resolved', triaged_at: '2026-12-01T12:00:00Z', triaged_by: 'op1' }, fmt)
    expect(s[1]).toMatchObject({ label: 'Resolved by operator', state: 'done' })
    expect(s[2]).toMatchObject({ state: 'skipped', detail: 'Not needed' })
    expect(s[3]).toMatchObject({ label: 'Closed', state: 'done' })
  })
})

it('renders the four steps as an ordered list', () => {
  render(<ReportTimeline report={{ ...base, verification_status: 'confirmed' }} fmt={fmt} />)
  expect(screen.getByRole('list', { name: 'Report progress' }).querySelectorAll('li')).toHaveLength(4)
})
