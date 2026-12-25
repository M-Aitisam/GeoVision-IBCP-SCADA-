'use client'

import { FileDown } from 'lucide-react'
import { useState } from 'react'

import Button from '@/components/ui/Button'
import { useToast } from '@/components/ui/Toast'
import { downloadReportPdf } from '@/lib/reportExport'
import type { OfficerReport } from '@/services/api/officerApi'

export default function ExportPdfButton({ report }: { report: OfficerReport }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      const missing = await downloadReportPdf(report)
      if (missing) toast.error('PDF saved without every photo', `${missing} could not be loaded.`)
    } catch (error) {
      toast.error('The PDF could not be made', (error as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button type="button" size="sm" variant="secondary" loading={busy} onClick={() => void run()}>
      <FileDown className="h-4 w-4" /> Export PDF
    </Button>
  )
}
