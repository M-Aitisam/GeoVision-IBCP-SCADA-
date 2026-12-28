'use client'

// The panel around a dashboard chart: its title, a time range, and exports.
//
// CSV holds the rows the chart draws. PNG is the chart as it looks now, with
// the title and range written into the image (lib/chartExport.ts).
import { Download, FileSpreadsheet, ImageDown } from 'lucide-react'
import { useId, useRef, useState, type ReactNode } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelBody, PanelHeader } from '@/components/ui/Card'
import { Input } from '@/components/ui/Field'
import { Menu, MenuItem } from '@/components/ui/Menu'
import { ErrorState, Skeleton } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { exportChartPng, type LegendEntry } from '@/lib/chartExport'
import { CHART_RANGES, pakistanDay, rangeText, rangeWindow, type ChartRange } from '@/lib/chartRange'
import { csvFileName, downloadCsv, toCsv } from '@/lib/csv'

export interface ChartData {
  /** Column headings, then one array per row. */
  headers: string[]
  rows: (string | number | null)[][]
  /** Written into the PNG for a chart whose key is not part of its drawing. */
  legend?: LegendEntry[]
}

function RangePicker({ range, onChange, title }: { range: ChartRange; onChange: (range: ChartRange) => void; title: string }) {
  const id = useId()
  return (
    <>
      <label htmlFor={id} className="sr-only">Time range for {title}</label>
      <select
        id={id}
        value={range.kind}
        onChange={(e) => {
          const kind = e.target.value as ChartRange['kind']
          onChange(kind === 'custom' ? { kind, ...rangeWindow(range) } : { kind })
        }}
        className="gv-select h-8 rounded border border-line bg-surface pl-2.5 pr-7 text-caption text-content hover:border-line-strong"
      >
        {CHART_RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
        <option value="custom">Custom</option>
      </select>
    </>
  )
}

function CustomRange({ range, onChange }: { range: { from: string; to: string }; onChange: (range: ChartRange) => void }) {
  const today = pakistanDay(new Date().toISOString())
  // Ends stay in order, so the chart never has a negative number of days.
  const set = (from: string, to: string) => from && to && from <= to && to <= today && onChange({ kind: 'custom', from, to })
  return (
    <div className="mb-3 flex items-center gap-2 text-caption text-content-muted">
      <Input type="date" aria-label="From" value={range.from} max={range.to} onChange={(e) => set(e.target.value, range.to)} className="h-8 px-2 text-caption" />
      to
      <Input type="date" aria-label="To" value={range.to} min={range.from} max={today} onChange={(e) => set(range.from, e.target.value)} className="h-8 px-2 text-caption" />
    </div>
  )
}

export default function ChartCard({ title, subtitle, data, range, onRange, loading, error, onRetry, children, footnote }: {
  title: string
  subtitle?: string
  /** What the exports hold; null while there is nothing to export. */
  data: ChartData | null
  range?: ChartRange
  onRange?: (range: ChartRange) => void
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  children: ReactNode
  footnote?: ReactNode
}) {
  const body = useRef<HTMLDivElement | null>(null)
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const caption = [subtitle, range && rangeText(range)].filter(Boolean).join(' · ')

  async function savePng() {
    if (!body.current) return
    setBusy(true)
    try {
      const style = window.getComputedStyle(body.current)
      const panel = body.current.closest('[data-chart]')
      await exportChartPng(body.current, {
        title,
        subtitle: caption,
        background: panel ? window.getComputedStyle(panel).backgroundColor : '#ffffff',
        foreground: style.color,
        legend: data?.legend,
      })
    } catch (error) {
      toast.error('Could not save the image', error instanceof Error ? error.message : undefined)
    } finally {
      setBusy(false)
    }
  }
  function saveCsv() {
    if (!data) return
    const columns = data.headers.map((header, i) => ({ header, value: (row: ChartData['rows'][number]) => row[i] }))
    downloadCsv(csvFileName(title.toLowerCase().replace(/[^a-z0-9]+/g, '-')), toCsv(data.rows, columns))
  }

  return (
    <Panel flush data-chart className="flex min-w-0 flex-col">
      <PanelHeader
        title={title}
        subtitle={subtitle}
        actions={
          <>
            {range && onRange && <RangePicker range={range} onChange={onRange} title={title} />}
            <Menu
              label={`Export ${title}`}
              trigger={
                <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Export ${title}`} title="Export" disabled={!data || loading} loading={busy}>
                  {!busy && <Download className="h-4 w-4" aria-hidden="true" />}
                </Button>
              }
            >
              <MenuItem icon={FileSpreadsheet} onSelect={saveCsv}>Data as CSV</MenuItem>
              <MenuItem icon={ImageDown} onSelect={() => void savePng()}>Chart as PNG</MenuItem>
            </Menu>
          </>
        }
      />
      <PanelBody className="flex-1">
        {range?.kind === 'custom' && onRange && <CustomRange range={range} onChange={onRange} />}
        {loading ? (
          <div className="flex h-64 items-end gap-3" role="status" aria-label={`Loading ${title}`}>
            {['h-1/3', 'h-2/3', 'h-1/2', 'h-5/6', 'h-2/5', 'h-3/5'].map((h) => <Skeleton key={h} className={`flex-1 ${h}`} />)}
          </div>
        ) : error ? (
          <div className="flex h-64 items-center justify-center"><ErrorState message={error} onRetry={onRetry} /></div>
        ) : (
          <div ref={body} key={JSON.stringify(range)} className="gv-swap text-content">{children}</div>
        )}
        {footnote && !loading && !error && <p className="mt-2 text-caption text-content-muted">{footnote}</p>}
      </PanelBody>
    </Panel>
  )
}
