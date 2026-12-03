// packages/dashboard/src/app/officer/reports/page.tsx
'use client'

// Field reports: a planned observation of conditions, filed with photos, then
// reviewed by an operator or administrator. Status changes made in the admin
// review page show up here.
import { useSearchParams } from 'next/navigation'
import { useState } from 'react'
import { ClipboardList, FilePlus2 } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import { NotAssigned, SectionTitle } from '@/components/officer/parts'
import { ReportForm, ReportList } from '@/components/officer/reports'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { PanelLoading } from '@/components/ui/States'

function Reports() {
  const { districts, regionId, profile } = useSelectedDistrict()
  const search = useSearchParams()
  const [formOpen, setFormOpen] = useState(search.get('new') === '1')

  if (profile.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (!districts.length) return <NotAssigned />

  return (
    <div className="space-y-5">
      <Panel>
        <SectionTitle
          action={
            !formOpen && (
              <Button size="sm" onClick={() => setFormOpen(true)}>
                <FilePlus2 className="h-4 w-4" /> New field report
              </Button>
            )
          }
        >
          New field report
        </SectionTitle>
        {formOpen ? (
          <div className="gv-swap">
            <ReportForm kind="field_report" districts={districts} defaultRegion={regionId} onDone={() => setFormOpen(false)} />
          </div>
        ) : (
          <p className="text-caption text-content-subtle">
            Record conditions you observed on the ground: crops, water, vegetation, damage. Reports go to the review queue and their status is tracked below.
          </p>
        )}
      </Panel>
      <Panel>
        <SectionTitle>
          <span className="inline-flex items-center gap-2"><ClipboardList className="h-4 w-4" /> My field reports</span>
        </SectionTitle>
        <ReportList kind="field_report" emptyText="Field reports you submit appear here with their review status." />
      </Panel>
    </div>
  )
}

export default function OfficerReportsPage() {
  return (
    <OfficerShell title="Field Reports">
      <Reports />
    </OfficerShell>
  )
}
