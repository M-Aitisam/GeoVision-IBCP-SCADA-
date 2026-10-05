// packages/dashboard/src/components/geovision/CommandHeader.test.tsx
//
// When the selected window holds no observations (ingestion paused), the header
// must say why and offer a window that has data, without changing the window
// on its own.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useGeovisionFilters } from '@/store/geovisionFilters'
import CommandHeader from './CommandHeader'

const freshness = {
  latest_observation: '2026-08-29',
  last_ingested_at: '2026-10-03T01:12:07Z',
  age_days: 37,
  as_of: '2026-10-05',
  status: 'ok' as const,
}

describe('CommandHeader stale-window notice', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(Date.UTC(2026, 9, 5, 12)))
    useGeovisionFilters.getState().reset()
  })
  afterEach(() => vi.useRealTimers())

  it('explains an empty 7-day window and switches to a window with data on request', () => {
    useGeovisionFilters.getState().setRange('7d')
    render(<CommandHeader freshness={freshness} isRefreshing={false} onRefresh={() => {}} />)

    const notice = screen.getByRole('status')
    expect(notice.textContent).toMatch(/No observations fall in last 7 days/)
    expect(useGeovisionFilters.getState().range).toBe('7d') // not changed behind the user's back

    fireEvent.click(screen.getByRole('button', { name: /instead/ }))
    expect(useGeovisionFilters.getState().range).toBe('3m')
  })

  it('stays quiet when the window contains data', () => {
    render(<CommandHeader freshness={freshness} isRefreshing={false} onRefresh={() => {}} />) // default 1y
    expect(screen.queryByRole('status')).toBeNull()
  })
})
