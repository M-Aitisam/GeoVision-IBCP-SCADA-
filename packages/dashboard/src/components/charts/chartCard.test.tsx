import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

const saved = vi.hoisted(() => ({ csv: vi.fn() }))
vi.mock('@/lib/csv', async (orig) => ({ ...(await orig<typeof import('@/lib/csv')>()), downloadCsv: saved.csv }))

import { ToastProvider } from '@/components/ui/Toast'
import type { ChartRange } from '@/lib/chartRange'
import ChartCard from './ChartCard'
import { Donut } from './DashboardCharts'

function Example({ onRange = () => {} }: { onRange?: (r: ChartRange) => void }) {
  const [range, setRange] = useState<ChartRange>({ kind: '30d' })
  return (
    <ToastProvider>
      <ChartCard title="Alerts raised" range={range} onRange={(r) => { setRange(r); onRange(r) }} data={{ headers: ['Date', 'Alerts'], rows: [['2026-12-01', 3], ['2026-12-02', null]] }}>
        chart
      </ChartCard>
    </ToastProvider>
  )
}

describe('chart card', () => {
  it('changes the range, and takes custom dates in order only', async () => {
    const onRange = vi.fn()
    render(<Example onRange={onRange} />)
    const picker = screen.getByLabelText('Time range for Alerts raised')
    expect(Array.from(picker.querySelectorAll('option')).map((o) => o.textContent)).toEqual(['7 days', '30 days', '90 days', '1 year', 'Custom'])
    await userEvent.selectOptions(picker, 'custom')
    const custom = onRange.mock.lastCall![0] as { kind: string; from: string; to: string }
    expect(custom.kind).toBe('custom')
    expect(custom.from < custom.to).toBe(true)
    expect(screen.getByLabelText('From')).toHaveValue(custom.from)
  })

  it('saves the rows it draws, a missing one empty', async () => {
    render(<Example />)
    await userEvent.click(screen.getByRole('button', { name: 'Export Alerts raised' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Data as CSV' }))
    expect(saved.csv).toHaveBeenCalledWith(expect.stringMatching(/^geovision-alerts-raised-/), 'Date,Alerts\r\n2026-12-01,3\r\n2026-12-02,')
  })

  it('hides a slice from the legend and recounts', async () => {
    render(<Donut title="Users" total="5" caption="users" slices={[{ key: 'a', label: 'Admin', value: 2, colour: 1 }, { key: 'b', label: 'Officer', value: 3, colour: 2 }]} />)
    await userEvent.click(screen.getByRole('button', { name: 'Admin 2' }))
    expect(screen.getByRole('button', { name: 'Admin 2' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('img', { name: 'Users. Officer: 3' })).toHaveTextContent('3users')
  })
})
