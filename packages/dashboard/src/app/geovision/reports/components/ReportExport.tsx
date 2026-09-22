// packages/dashboard/src/app/geovision/reports/components/ReportExport.tsx
'use client'

// Preview → Generate PDF → Download. The PDF renderer is loaded on click,
// never on page load.
import type { FeatureCollection } from 'geojson'
import { FileDown } from 'lucide-react'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import type { ReportData } from '@/lib/reportData'

export function reportFileName(report: ReportData): string {
  const slug = `${report.title} ${report.geography} ${report.generatedAt.slice(0, 10)}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `geovision-${slug}.pdf`
}

export default function ReportExport({
  report,
  geometry,
  disabled,
  disabledReason,
}: {
  report: ReportData | null
  geometry: FeatureCollection | undefined
  disabled: boolean
  disabledReason: string | null
}) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  async function generate() {
    if (!report) return
    setBusy(true)
    try {
      const { renderReportPdf } = await import('./ReportDocument')
      const blob = await renderReportPdf(report, geometry)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = reportFileName(report)
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
      toast.success('PDF generated', link.download)
    } catch (error) {
      toast.error('PDF generation failed', error instanceof Error ? error.message : undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-1.5">
      <Button onClick={generate} loading={busy} disabled={disabled || !report} className="w-full">
        <FileDown className="h-4 w-4" aria-hidden="true" /> {busy ? 'Generating PDF…' : 'Generate PDF'}
      </Button>
      {disabled && disabledReason && <p className="text-caption text-content-subtle">{disabledReason}</p>}
    </div>
  )
}
