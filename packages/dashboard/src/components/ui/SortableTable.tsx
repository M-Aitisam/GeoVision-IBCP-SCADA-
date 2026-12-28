// packages/dashboard/src/components/ui/SortableTable.tsx
'use client'

// The app's data table: column sorting, paging, a header that stays in view,
// ticking rows for a bulk action, CSV export and a loading skeleton.
//
// Sorting and paging run in the browser. The row sets here are bounded (119
// districts, a handful of users, the newest 500 reports), so that is correct; a
// server-paged table would be the wrong complexity for this data.
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react'

import { cn } from '@/lib/cn'
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'
import Button from './Button'
import { Skeleton } from './States'

export interface Column<T> {
  key: string
  header: string
  render: (row: T) => ReactNode
  /** Sort key; omit to make the column unsortable. null always sorts last. */
  sortValue?: (row: T) => number | string | null
  /** What the CSV holds; the sort key when omitted. A column with neither is left out of it. */
  csv?: (row: T) => unknown
  align?: 'left' | 'right'
  className?: string
  /** In the CSV but not on screen, for a value already shown inside another column. */
  csvOnly?: boolean
}

type Direction = 'asc' | 'desc'

export const PAGE_SIZES = [10, 25, 50]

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

/** Rows ticked for a bulk action. The caller owns the set, so it can narrow it when filters change. */
export interface Selection<T> {
  selected: ReadonlySet<string>
  onChange: (selected: ReadonlySet<string>) => void
  /** Accessible name of a row's checkbox, after "Select". */
  labelFor: (row: T) => string
  /** Rows without a checkbox: nothing can be done to them in bulk. */
  canSelect?: (row: T) => boolean
}

function Checkbox({ indeterminate = false, ...props }: { indeterminate?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const ref = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  }, [indeterminate])
  return <input ref={ref} type="checkbox" className="block h-4 w-4 cursor-pointer accent-brand" {...props} />
}

/** Rows of placeholders in the shape of the table that is coming. */
export function TableSkeleton({ columns = 5, rows = 8 }: { columns?: number; rows?: number }) {
  return (
    <div role="status" aria-label="Loading">
      <div className="flex gap-6 border-b border-line px-5 py-3.5">
        {Array.from({ length: columns }, (_, i) => <Skeleton key={i} className="h-3 flex-1" />)}
      </div>
      {Array.from({ length: rows }, (_, r) => (
        <div key={r} className="flex gap-6 border-b border-line-subtle px-5 py-4 last:border-0">
          {Array.from({ length: columns }, (_, i) => (
            <div key={i} className="flex-1"><Skeleton className={cn('h-4', i === 0 ? 'w-4/5' : 'w-3/5')} /></div>
          ))}
        </div>
      ))}
    </div>
  )
}

export default function SortableTable<T>({
  rows,
  columns,
  rowKey,
  initialSort,
  pageSize = PAGE_SIZES[0],
  caption,
  empty,
  onRowClick,
  selectedKey,
  selection: offered,
  bulkActions,
  csvName,
  loading,
}: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  initialSort?: { key: string; direction: Direction }
  /** Rows a page to start with; the reader can change it. */
  pageSize?: number
  caption: string
  empty?: ReactNode
  onRowClick?: (row: T) => void
  /** Highlights the row whose details are shown elsewhere. */
  selectedKey?: string
  selection?: Selection<T>
  /** Shown above the table while rows are ticked. */
  bulkActions?: (rows: T[]) => ReactNode
  /** Offers the rows as a CSV file with this name. */
  csvName?: string
  loading?: boolean
}) {
  const [sort, setSort] = useState(initialSort ?? null)
  const [page, setPage] = useState(0)
  const [size, setSize] = useState(pageSize)
  const scroller = useRef<HTMLDivElement | null>(null)

  const sorted = useMemo(() => {
    const column = columns.find((c) => c.key === sort?.key)
    return sortRows(rows, column?.sortValue, sort?.direction ?? 'asc')
  }, [rows, columns, sort])

  if (loading) return <TableSkeleton columns={Math.min(columns.length, 6)} />
  if (rows.length === 0 && empty) return <>{empty}</>

  const shown = columns.filter((c) => !c.csvOnly)
  const pages = Math.max(1, Math.ceil(sorted.length / size))
  const current = Math.min(page, pages - 1)
  const visible = sorted.slice(current * size, current * size + size)
  const sizes = Array.from(new Set([pageSize, ...PAGE_SIZES])).sort((a, b) => a - b)

  // With nothing to tick there is no column of missing boxes.
  const selection = offered && rows.some((r) => offered.canSelect?.(r) ?? true) ? offered : undefined
  const tickable = selection ? visible.filter((r) => selection.canSelect?.(r) ?? true) : []
  const ticked = tickable.filter((r) => selection!.selected.has(rowKey(r))).length
  const chosen = selection && bulkActions ? sorted.filter((r) => selection.selected.has(rowKey(r))) : []

  function goTo(next: number) {
    setPage(next)
    if (scroller.current) scroller.current.scrollTop = 0
  }
  function toggleSort(key: string) {
    goTo(0)
    setSort((s) =>
      s?.key === key
        ? { key, direction: s.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'desc' }
    )
  }
  function tick(keys: string[], on: boolean) {
    const next = new Set(selection!.selected)
    for (const key of keys) {
      if (on) next.add(key)
      else next.delete(key)
    }
    selection!.onChange(next)
  }
  function exportCsv() {
    const kept = columns.filter((c) => c.header && (c.csv || c.sortValue))
    downloadCsv(csvFileName(csvName!), toCsv(sorted, kept.map((c) => ({ header: c.header, value: c.csv ?? c.sortValue! }))))
  }

  // Sticky cells lose the row's own border while scrolling, so the line is a shadow.
  const th = 'sticky top-0 z-[1] whitespace-nowrap bg-surface px-4 py-3 font-medium first:pl-5 last:pr-5 shadow-[inset_0_-1px_0_hsl(var(--gv-border))]'

  return (
    <div>
      {chosen.length > 0 && (
        <div role="region" aria-label="Bulk actions" className="gv-swap flex flex-wrap items-center gap-2 border-b border-line bg-brand/5 px-5 py-2.5">
          <span className="gv-numeric mr-2 text-sm font-medium text-content" aria-live="polite">{chosen.length} selected</span>
          {bulkActions!(chosen)}
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => selection!.onChange(new Set())}>Clear selection</Button>
        </div>
      )}
      <div ref={scroller} className="gv-scroll-table [contain:layout_style]">
        <table className="w-full min-w-[40rem] text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="text-caption text-content-muted">
              {selection && (
                <th scope="col" className={cn(th, 'w-10 pr-0')}>
                  {tickable.length > 0 && (
                    <Checkbox
                      aria-label="Select every row on this page"
                      checked={ticked === tickable.length}
                      indeterminate={ticked > 0 && ticked < tickable.length}
                      onChange={(e) => tick(tickable.map(rowKey), e.target.checked)}
                    />
                  )}
                </th>
              )}
              {shown.map((c) => {
                const active = sort?.key === c.key
                const Icon = !active ? ArrowUpDown : sort.direction === 'asc' ? ArrowUp : ArrowDown
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn(th, c.align === 'right' && 'text-right', c.className)}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c.key)}
                        className={cn('group inline-flex items-center gap-1 hover:text-content', active && 'text-content', c.align === 'right' && 'flex-row-reverse')}
                      >
                        {c.header}
                        <Icon aria-hidden="true" className={cn('h-3 w-3', !active && 'opacity-40 group-hover:opacity-100')} />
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
            {visible.map((row) => {
              const key = rowKey(row)
              const isTicked = selection?.selected.has(key) ?? false
              return (
                <tr
                  key={key}
                  onClick={
                    onRowClick
                      ? (e) => {
                          // Buttons, links and boxes inside a row act for themselves.
                          if (!(e.target as HTMLElement).closest('button, a, input, select, label')) onRowClick(row)
                        }
                      : undefined
                  }
                  className={cn(
                    'border-b border-line-subtle transition-colors duration-gv last:border-0 hover:bg-surface-sunken/60',
                    onRowClick && 'cursor-pointer',
                    (selectedKey === key || isTicked) && 'bg-brand/10 hover:bg-brand/10'
                  )}
                >
                  {selection && (
                    <td className="w-10 py-3 pl-5 pr-0 align-middle">
                      {(selection.canSelect?.(row) ?? true) && (
                        <Checkbox aria-label={`Select ${selection.labelFor(row)}`} checked={isTicked} onChange={(e) => tick([key], e.target.checked)} />
                      )}
                    </td>
                  )}
                  {shown.map((c) => (
                    <td
                      key={c.key}
                      className={cn('px-4 py-3 align-middle text-content first:pl-5 last:pr-5', c.align === 'right' && 'gv-numeric text-right', c.className)}
                    >
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {(sorted.length > sizes[0] || csvName) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-5 py-2.5 text-caption text-content-muted">
          <span className="gv-numeric" aria-live="polite">
            {current * size + 1}–{Math.min(sorted.length, (current + 1) * size)} of {sorted.length}
          </span>
          {sorted.length > sizes[0] && (
            <label className="flex items-center gap-1.5">
              Rows
              <select
                aria-label="Rows per page"
                value={size}
                onChange={(e) => {
                  setSize(Number(e.target.value))
                  goTo(0)
                }}
                className="gv-select h-7 rounded border border-line bg-surface pl-2 pr-7 text-caption text-content"
              >
                {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {csvName && (
              <Button variant="ghost" size="sm" onClick={exportCsv}>
                <Download className="h-3.5 w-3.5" aria-hidden="true" /> Export CSV
              </Button>
            )}
            {pages > 1 && (
              <>
                <Button variant="secondary" size="sm" disabled={current === 0} onClick={() => goTo(current - 1)}>
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" /> Previous
                </Button>
                <Button variant="secondary" size="sm" disabled={current >= pages - 1} onClick={() => goTo(current + 1)}>
                  Next <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
