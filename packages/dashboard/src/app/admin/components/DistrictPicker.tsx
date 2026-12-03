// packages/dashboard/src/app/admin/components/DistrictPicker.tsx
'use client'

// One district, chosen by searching or by browsing: the same list serves both.
// Typing filters it by district or province; opening it without typing shows
// every district to scroll through. The districts come from the database via
// GET /officer/admin/districts (the 119 monitored regions), never from a list
// in this file.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, MapPin, Search, X } from 'lucide-react'

import { cn } from '@/lib/cn'

export interface DistrictOption {
  region_id: string
  district: string | null
  province: string | null
}

/** The name shown for a district: its stored name, else its id. */
export function districtLabel(d: DistrictOption): string {
  return d.district?.trim() || d.region_id
}

/**
 * One entry per region_id, sorted by name. The database has no duplicates
 * today; this keeps the list clean if a boundary is ever re-imported twice.
 */
export function uniqueDistricts(rows: DistrictOption[]): DistrictOption[] {
  const seen = new Map<string, DistrictOption>()
  for (const row of rows) if (!seen.has(row.region_id)) seen.set(row.region_id, row)
  return Array.from(seen.values()).sort((a, b) => districtLabel(a).localeCompare(districtLabel(b)))
}

/** Districts whose name or province contains every word typed, in any case. */
export function filterDistricts(rows: DistrictOption[], query: string): DistrictOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter((d) => {
    const text = `${districtLabel(d)} ${d.province ?? ''}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

interface Props {
  id: string
  describedBy?: string
  invalid?: boolean
  districts: DistrictOption[]
  value: string
  onChange: (regionId: string) => void
  loading?: boolean
  error?: string | null
  onRetry?: () => void
}

export default function DistrictPicker({
  id,
  describedBy,
  invalid,
  districts,
  value,
  onChange,
  loading,
  error,
  onRetry,
}: Props) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  const options = useMemo(() => uniqueDistricts(districts), [districts])
  const matches = useMemo(() => filterDistricts(options, query), [options, query])
  const selected = options.find((d) => d.region_id === value) ?? null

  // Keep the highlighted option in range and in view.
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    if (!open) return
    const node = listRef.current?.children[active] as HTMLElement | undefined
    node?.scrollIntoView?.({ block: 'nearest' })
  }, [active, open])

  function choose(d: DistrictOption) {
    onChange(d.region_id)
    setQuery('')
    setOpen(false)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) setOpen(true)
      else setActive((i) => Math.min(i + 1, matches.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      // Never submits the surrounding form while the list is open.
      if (open && matches[active]) {
        e.preventDefault()
        choose(matches[active])
      }
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    }
  }

  if (loading) {
    return (
      <p id={id} className="flex h-9 items-center text-sm text-content-subtle" aria-live="polite">
        Loading districts…
      </p>
    )
  }

  if (error) {
    return (
      <div id={id} role="alert" className="flex min-h-9 items-center gap-2 text-sm text-sev-critical">
        <span>{error}</span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="font-medium underline">
            Try again
          </button>
        )}
      </div>
    )
  }

  if (selected) {
    return (
      <div
        id={id}
        aria-describedby={describedBy}
        className="flex min-h-9 items-center gap-2 rounded border border-line bg-surface px-3 py-1.5 text-sm"
      >
        <MapPin className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="font-medium text-content">{districtLabel(selected)}</span>
          {selected.province && <span className="text-content-subtle"> · {selected.province}</span>}
        </span>
        <button
          type="button"
          onClick={() => {
            onChange('')
            setOpen(true)
            // Focus after the input has rendered in place of this summary.
            window.setTimeout(() => inputRef.current?.focus(), 0)
          }}
          aria-label={`Change district (currently ${districtLabel(selected)})`}
          className="rounded p-1 text-content-subtle hover:text-content"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    )
  }

  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-content-subtle"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && matches[active] ? `${listId}-${matches[active].region_id}` : undefined}
        aria-describedby={describedBy}
        aria-invalid={invalid}
        autoComplete="off"
        placeholder={`Search ${options.length} districts, or open the list`}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        // Closes on leaving the field; choosing uses onMouseDown, which fires first.
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className={cn(
          'h-9 w-full rounded border bg-surface pl-8 pr-8 text-sm text-content placeholder:text-content-subtle',
          'transition-colors duration-gv ease-gv hover:border-line-strong',
          invalid ? 'border-sev-critical' : 'border-line'
        )}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? 'Close district list' : 'Browse all districts'}
        onMouseDown={(e) => {
          e.preventDefault()
          setOpen((o) => !o)
          inputRef.current?.focus()
        }}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-content-subtle hover:text-content"
      >
        <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </button>

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label="Districts"
          className="gv-menu absolute z-50 mt-1 max-h-60 w-full overflow-y-auto overscroll-contain rounded border border-line bg-surface-raised py-1 shadow-lg"
          data-state="open"
        >
          {matches.length === 0 ? (
            <li className="px-3 py-2 text-sm text-content-subtle" role="presentation">
              No district matches “{query.trim()}”.
            </li>
          ) : (
            matches.map((d, i) => (
              <li
                key={d.region_id}
                id={`${listId}-${d.region_id}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(d)
                }}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex cursor-pointer items-baseline justify-between gap-3 px-3 py-1.5 text-sm',
                  i === active ? 'bg-accent/10 text-content' : 'text-content-muted'
                )}
              >
                <span className="truncate">{districtLabel(d)}</span>
                {d.province && <span className="shrink-0 text-caption text-content-subtle">{d.province}</span>}
              </li>
            ))
          )}
        </ul>
      )}
      {open && matches.length > 0 && (
        <p className="sr-only" aria-live="polite">
          {matches.length} {matches.length === 1 ? 'district' : 'districts'} listed
        </p>
      )}
    </div>
  )
}
