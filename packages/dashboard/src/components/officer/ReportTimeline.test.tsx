// packages/dashboard/src/components/officer/ReportTimeline.test.tsx
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import ReportTimeline, { reportSteps } from './ReportTimeline'

const fmt = (d: string) => d.slice(0, 10)
const base = { reported_at: '2026-12-01T09:00:00Z', reviewed_at: '2026-12-02T10:00:00Z', reviewed_by: 'sara' }

describe('reportSteps', () => {
  it('shows a pending report as under review, with nothing decided', () => {
    const s = reportSteps({ ...base, verification_status: 'PENDING', reviewed_at: null, reviewed_by: null }, fmt)
    expect(s.map((x) => x.state)).toEqual(['done', 'current', 'upcoming'])
    expect(s[2].detail).toBeNull()
  })

  it('completes every step for a confirmed report and credits the reviewer', () => {
    const s = reportSteps({ ...base, verification_status: 'CONFIRMED' }, fmt)
    expect(s.map((x) => x.state)).toEqual(['done', 'done', 'done'])
    expect(s[2].detail).toBe('2026-12-02 by sara')
  })

  it('ends a rejected report on a rejected step', () => {
    const s = reportSteps({ ...base, verification_status: 'REJECTED' }, fmt)
    expect(s[2]).toMatchObject({ label: 'Rejected', state: 'rejected' })
  })

  it('keeps an investigated report in review', () => {
    const s = reportSteps({ ...base, verification_status: 'NEEDS_INVESTIGATION' }, fmt)
    expect(s[1]).toMatchObject({ label: 'Under investigation', state: 'current' })
    expect(s[2].state).toBe('upcoming')
  })
})

it('renders the three steps as an ordered list', () => {
  render(<ReportTimeline report={{ ...base, verification_status: 'CONFIRMED' }} fmt={fmt} />)
  expect(screen.getByRole('list', { name: 'Report progress' }).querySelectorAll('li')).toHaveLength(3)
})
