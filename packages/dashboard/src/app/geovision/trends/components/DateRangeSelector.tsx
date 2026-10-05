// packages/dashboard/src/app/geovision/trends/components/DateRangeSelector.tsx
'use client'

// Presets map 1:1 onto the backend's `range` keys; a custom window is sent as
// start/end. The custom range is validated before it is applied, so the API is
// never asked for an inverted or future window.
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { Input } from '@/components/ui/Field'
import { cn } from '@/lib/cn'
import {
  RANGE_PRESETS,
  resolveRange,
  validateCustomRange,
  type DateRange,
} from '@/lib/dateRange'

export default function DateRangeSelector({
  value,
  onChange,
}: {
  value: DateRange
  onChange: (range: DateRange) => void
}) {
  const initial = resolveRange(value)
  const [customOpen, setCustomOpen] = useState(value.kind === 'custom')
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const [error, setError] = useState<string | null>(null)

  function applyCustom() {
    const problem = validateCustomRange(start, end)
    setError(problem)
    if (!problem) onChange({ kind: 'custom', start, end })
  }

  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label="Date range" className="flex flex-wrap gap-1">
        {RANGE_PRESETS.map((p) => {
          const active = value.kind === 'preset' && value.preset === p.key
          return (
            <button
              key={p.key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => {
                setCustomOpen(false)
                setError(null)
                onChange({ kind: 'preset', preset: p.key })
              }}
              className={cn(
                'rounded-sm border px-2.5 py-1 text-caption font-medium',
                active ? 'border-content bg-content text-content-inverse' : 'border-line text-content-muted hover:text-content'
              )}
            >
              {p.label}
            </button>
          )
        })}
        <button
          type="button"
          role="radio"
          aria-checked={value.kind === 'custom'}
          onClick={() => setCustomOpen(true)}
          className={cn(
            'rounded-sm border px-2.5 py-1 text-caption font-medium',
            value.kind === 'custom' ? 'border-content bg-content text-content-inverse' : 'border-line text-content-muted hover:text-content'
          )}
        >
          Custom
        </button>
      </div>

      {customOpen && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-caption text-content-muted">
            <span className="block">From</span>
            <Input type="date" value={start} max={end} onChange={(e) => setStart(e.target.value)} aria-invalid={Boolean(error)} />
          </label>
          <label className="space-y-1 text-caption text-content-muted">
            <span className="block">To</span>
            <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} aria-invalid={Boolean(error)} />
          </label>
          <Button size="md" variant="secondary" onClick={applyCustom}>
            Apply
          </Button>
          {error && (
            <p role="alert" className="basis-full text-caption text-sev-critical">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
