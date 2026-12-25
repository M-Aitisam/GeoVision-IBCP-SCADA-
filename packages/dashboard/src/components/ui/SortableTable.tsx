// packages/dashboard/src/components/ui/SortableTable.tsx
'use client'

// A small generic table with column sorting and client-side paging. Used by
// the risk index and the admin user list. The row sets here are bounded (119
// districts, a handful of users), so sorting in the browser is correct. A
// server-paged table would be the wrong complexity for this data.
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { cn } from '@/lib/cn'
import Button from './Button'

export interface Column<T> {
  key: string
  header: string
  render: (row: T) => ReactNode
  /** Sort key; omit to make the column unsortable. null always sorts last. */
  sortValue?: (row: T) => number | string | null
  align?: 'left' | 'right'
  className?: string
}

type Direction = 'asc' | 'desc'

export function sortRows<T>(
  rows: T[],
  sortValue: ((row: T) => number | string | null) | undefined,
  direction: Direction
): T[] {
  if (!sortValue) return rows
  return [...rows].sort((a, b) => {
    const va = sortValue(a)
    const vb = sortValue(b)
    // Missing values go to the bottom in BOTH directions: sorting "no data"
    // to the top of a descending risk list would read as highest risk.
    if (va === null && vb === null) return 0
    if (va === null) return 1
    if (vb === null) return -1
    const cmp = typeof va === 'number' && typeof vb === 'number'
      ? va - vb
      : String(va).localeCompare(String(vb))
    return direction === 'asc' ? cmp : -cmp
  })
}

export default function SortableTable<T>({
  rows,
  columns,
  rowKey,
  initialSort,
  pageSize = 25,
  caption,
  empty,
  onRowClick,
  selectedKey,
}: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  initialSort?: { key: string; direction: Direction }
  pageSize?: number
  caption: string
  empty?: ReactNode
  onRowClick?: (row: T) => void
  /** Highlights the row whose details are shown elsewhere. */
  selectedKey?: string
}) {
  const [sort, setSort] = useState(initialSort ?? null)
  const [page, setPage] = useState(0)

  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort?.key)
    return sortRows(rows, column?.sortValue, sort?.direction ?? 'asc')
  }, [rows, columns, sort])

  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const current = Math.min(page, pages - 1)
  const visible = sorted.slice(current * pageSize, current * pageSize + pageSize)

  function toggle(key: string) {
    setPage(0)
    setSort((s) =>
      s?.key === key
        ? { key, direction: s.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'desc' }
    )
  }

  if (rows.length === 0 && empty) return <>{empty}</>

  return (
    <div>
      <div className="overflow-x-auto [contain:layout_style]">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-line text-micro uppercase tracking-wider text-content-subtle">
              {columns.map((c) => {
                const active = sort?.key === c.key
                const Icon = !active ? ArrowUpDown : sort.direction === 'asc' ? ArrowUp : ArrowDown
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn('px-4 py-3 font-semibold', c.align === 'right' && 'text-right', c.className)}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggle(c.key)}
                        className={cn(
                          'inline-flex items-center gap-1 uppercase tracking-wider hover:text-content',
                          c.align === 'right' && 'flex-row-reverse'
                        )}
                      >
                        {c.header}
                        <Icon aria-hidden="true" className={cn('h-3 w-3', !active && 'opacity-40')} />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={
                  onRowClick
                    ? (e) => {
                        // Buttons and links inside a row act for themselves.
                        if (!(e.target as HTMLElement).closest('button, a, input, select')) onRowClick(row)
                      }
                    : undefined
                }
                className={cn(
                  'border-b border-line-subtle last:border-0',
                  onRowClick && 'cursor-pointer hover:bg-surface-sunken',
                  selectedKey === rowKey(row) && 'bg-brand/10'
                )}
              >
                {columns.map((c) => (
                  <td
                    key={c.key}
                    className={cn('px-4 py-3 align-middle text-content', c.align === 'right' && 'gv-numeric text-right', c.className)}
                  >
                    {c.render(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-between gap-2 border-t border-line-subtle px-3 py-2 text-caption text-content-subtle">
          <span>
            {current * pageSize + 1}–{Math.min(sorted.length, (current + 1) * pageSize)} of {sorted.length}
          </span>
          <div className="flex gap-1.5">
            <Button variant="secondary" size="sm" disabled={current === 0} onClick={() => setPage(current - 1)}>
              Previous
            </Button>
            <Button variant="secondary" size="sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
              Next
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
