// packages/dashboard/src/app/officer/reports/page.tsx
'use client'

// Field reports: a planned observation of conditions, filed with photos, then
// reviewed by an operator or administrator. Status changes made in the admin
// review page show up here.
import { useRouter, useSearchParams } from 'next/navigation'
import { useState } from 'react'
import { ClipboardList, FilePlus2 } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import DistrictGlance3D from '@/components/officer/DistrictGlance3D'
import { NotAssigned, QuickLink, SectionTitle } from '@/components/officer/parts'
import { PhotoResults, ReportDetail, ReportForm, ReportList } from '@/components/officer/reports'
import { useReportPin } from '@/components/officer/useReportPin'
import Button from '@/components/ui/Button'
import { Panel } from '@/components/ui/Card'
import { PanelLoading } from '@/components/ui/States'
import type { PhotoResult } from '@/hooks/useOfficer'

function Reports() {
  const { districts, regionId, select, profile } = useSelectedDistrict()
  const search = useSearchParams()
  const [formOpen, setFormOpen] = useState(search.get('new') === '1')
  const reportId = search.get('report')
  const router = useRouter()
  const [photoResults, setPhotoResults] = useState<PhotoResult[]>([])
  const loc = useReportPin(districts.map((d) => d.region_id), select)

  if (profile.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (!districts.length) return <NotAssigned />
  const mapRegion = regionId ?? districts[0].region_id

  return (
    <div className="space-y-5">
      <nav aria-label="Other report pages" className="flex flex-wrap gap-x-5 gap-y-1">
        <QuickLink href="/officer/incidents">Report an incident</QuickLink>
        <QuickLink href="/officer/documents">My documents</QuickLink>
      </nav>
      {/* The same district map as the officer overview; picking a district on it fills the form. */}
      <DistrictGlance3D
        regionId={mapRegion}
        onSelect={select}
        mapHref={`/officer/map?region=${encodeURIComponent(mapRegion)}`}
        pin={loc.pin}
        pinLabel={loc.place.status === 'found' ? loc.place.name : undefined}
        onPick={(lat, lng) => {
          loc.setPin({ lat, lng, source: 'map' })
          setFormOpen(true)
        }}
      />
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
            <ReportForm
              kind="field_report"
              districts={districts}
              defaultRegion={regionId}
              onRegionChange={loc.selectRegion}
              pin={loc.pin}
              place={loc.place}
              pinOutside={loc.pinOutside}
              onPin={loc.setPin}
              onDone={(_report, photos) => {
                setPhotoResults(photos)
                setFormOpen(false)
              }}
            />
          </div>
        ) : (
          <div className="space-y-3">
            <PhotoResults results={photoResults} />
            <p className="text-caption text-content-subtle">
              Record conditions you observed on the ground: crops, water, vegetation, damage. Reports go to the review queue and their status is tracked below.
            </p>
          </div>
        )}
      </Panel>
      <Panel>
        <SectionTitle>
          <span className="inline-flex items-center gap-2"><ClipboardList className="h-4 w-4" /> My field reports</span>
        </SectionTitle>
        <ReportList kind="field_report" emptyText="Field reports you submit appear here with their review status." />
      </Panel>
      {/* ?report=<id>: opened from the bell, whichever kind of report it is. */}
      <ReportDetail reportId={reportId} onClose={() => router.replace('/officer/reports')} />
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
