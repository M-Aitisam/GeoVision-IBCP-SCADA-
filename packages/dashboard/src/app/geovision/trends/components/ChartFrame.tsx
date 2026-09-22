// packages/dashboard/src/app/geovision/trends/components/ChartFrame.tsx
'use client'

// Shared frame for every trend chart: title, caption, PNG export, and the
// loading / error / no-data states, so each chart only draws its data.
import { Download } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'

import Button from '@/components/ui/Button'
import { Panel, PanelHeader } from '@/components/ui/Card'
import { ErrorState, NoDataState, PanelLoading } from '@/components/ui/States'
import { useToast } from '@/components/ui/Toast'
import { exportChartPng } from '@/lib/chartExport'

export interface ChartState {
  isLoading: boolean
  error: string | null
  onRetry?: () => void
  /** Why there is nothing to draw, or null when there is data. */
  emptyReason: string | null
}

export default function ChartFrame({
  title,
  subtitle,
  exportCaption,
  state,
  children,
  footer,
}: {
  title: string
  subtitle?: ReactNode
  /** Geography and period, written into the exported image. */
  exportCaption: string
  state: ChartState
  children: ReactNode
  footer?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const [exporting, setExporting] = useState(false)
  const hasChart = !state.isLoading && !state.error && !state.emptyReason

  async function handleExport() {
    if (!ref.current) return
    setExporting(true)
    try {
      const styles = getComputedStyle(document.body)
      await exportChartPng(ref.current, {
        title,
        subtitle: exportCaption,
        background: styles.backgroundColor || '#ffffff',
        foreground: styles.color || '#0f172a',
      })
    } catch (error) {
      toast.error('Export failed', error instanceof Error ? error.message : undefined)
    } finally {
      setExporting(false)
    }
  }

  return (
    <Panel flush>
      <PanelHeader
        title={title}
        subtitle={subtitle}
        actions={
          <Button variant="ghost" size="sm" onClick={handleExport} disabled={!hasChart} loading={exporting} aria-label={`Export ${title} as PNG`}>
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> PNG
          </Button>
        }
      />
      {state.isLoading ? (
        <PanelLoading rows={6} />
      ) : state.error ? (
        <ErrorState message={state.error} onRetry={state.onRetry} />
      ) : state.emptyReason ? (
        <NoDataState reason={state.emptyReason} />
      ) : (
        <div ref={ref} className="h-72 px-2 py-3">
          {children}
        </div>
      )}
      {footer && hasChart && <div className="border-t border-line-subtle px-4 py-2.5">{footer}</div>}
    </Panel>
  )
}
