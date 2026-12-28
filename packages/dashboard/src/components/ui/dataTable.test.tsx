import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

const saved = vi.hoisted(() => ({ files: [] as { name: string; csv: string }[] }))
vi.mock('@/lib/csv', async (orig) => ({
  ...(await orig<typeof import('@/lib/csv')>()),
  downloadCsv: (name: string, csv: string) => saved.files.push({ name, csv }),
}))

import SortableTable, { type Column } from './SortableTable'

interface Row { id: string; score: number | null; open: boolean }
const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ id: `r${i + 1}`, score: i === 0 ? null : i, open: i % 2 === 0 }))
const columns: Column<Row>[] = [
  { key: 'id', header: 'Name', render: (r) => r.id, sortValue: (r) => r.id },
  { key: 'score', header: 'Score', render: (r) => r.score ?? '—', sortValue: (r) => r.score },
  { key: 'open', header: 'Open', csvOnly: true, render: () => null, csv: (r) => (r.open ? 'yes' : 'no') },
  { key: 'act', header: 'Actions', render: () => <button type="button">Go</button> },
]
const body = () => screen.getAllByRole('row').slice(1)

describe('the data table', () => {
  it('offers 10, 25 and 50 rows a page and says where it is', async () => {
    render(<SortableTable rows={rows} columns={columns} rowKey={(r) => r.id} caption="Rows" />)
    expect(body()).toHaveLength(10)
    expect(within(screen.getByLabelText('Rows per page')).getAllByRole('option').map((o) => o.textContent)).toEqual(['10', '25', '50'])
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(screen.getByText('11–20 of 30')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Rows per page'), '25')
    expect(body()).toHaveLength(25)
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument()
  })

  it('exports every row in the order shown, not just the page', async () => {
    render(<SortableTable rows={rows} columns={columns} rowKey={(r) => r.id} caption="Rows" csvName="rows" />)
    expect(screen.queryByRole('columnheader', { name: 'Open' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Score' }))
    await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
    const lines = saved.files[0].csv.split('\r\n')
    expect(saved.files[0].name).toMatch(/^geovision-rows-/)
    expect(lines[0]).toBe('Name,Score,Open')
    expect(lines[1]).toBe('r30,29,no')
    // No score is an empty field at the end, never a zero.
    expect(lines[30]).toBe('r1,,yes')
  })

  it('hands the ticked rows to the bulk actions, leaving out those that cannot be ticked', async () => {
    const seen = vi.fn()
    function Example() {
      const [selected, onChange] = useState<ReadonlySet<string>>(new Set())
      return (
        <SortableTable rows={rows} columns={columns} rowKey={(r) => r.id} caption="Rows"
          selection={{ selected, onChange, labelFor: (r) => r.id, canSelect: (r) => r.open }}
          bulkActions={(chosen) => <button type="button" onClick={() => seen(chosen.map((r) => r.id))}>Close them</button>} />
      )
    }
    render(<Example />)
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Select r2' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select every row on this page' }))
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select r3' }))
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select every row on this page' }).indeterminate).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Close them' }))
    expect(seen).toHaveBeenCalledWith(['r1', 'r5', 'r7', 'r9'])
    await userEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument()
  })

  it('shows placeholders while loading, never an empty table', () => {
    render(<SortableTable loading rows={[]} columns={columns} rowKey={(r) => r.id} caption="Rows" empty="Nothing here" />)
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument()
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument()
  })
})
