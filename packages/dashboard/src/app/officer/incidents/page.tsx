// packages/dashboard/src/app/officer/incidents/page.tsx
'use client'

// Incident reporting: something newly observed that needs attention now. One
// short form, then the status of everything reported so far.
import { Siren } from 'lucide-react'
import OfficerShell, { useSelectedDistrict } from '@/components/officer/OfficerShell'
import DistrictGlance3D from '@/components/officer/DistrictGlance3D'
import { NotAssigned, SectionTitle } from '@/components/officer/parts'
import { ReportForm, ReportList } from '@/components/officer/reports'
import { useReportPin } from '@/components/officer/useReportPin'
import { Panel } from '@/components/ui/Card'
import { PanelLoading } from '@/components/ui/States'

function Incidents() {
  const { districts, regionId, select, profile } = useSelectedDistrict()
  const loc = useReportPin(districts.map((d) => d.region_id), select)
  if (profile.isLoading) return <Panel flush><PanelLoading rows={6} /></Panel>
  if (!districts.length) return <NotAssigned />
  const mapRegion = regionId ?? districts[0].region_id
  return (
    <div className="space-y-5">
      {/* The same district map as the officer overview; picking a district on it fills the form. */}
      <DistrictGlance3D
        regionId={mapRegion}
        onSelect={select}
        mapHref={`/officer/map?region=${encodeURIComponent(mapRegion)}`}
        pin={loc.pin}
        pinLabel={loc.place.status === 'found' ? loc.place.name : undefined}
        onPick={(lat, lng) => loc.setPin({ lat, lng, source: 'map' })}
      />
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <Panel className="gv-enter">
          <SectionTitle>
            <span className="inline-flex items-center gap-2"><Siren className="h-4 w-4 text-sev-high" /> Report a new incident</span>
          </SectionTitle>
          <ReportForm
            kind="incident"
            districts={districts}
            defaultRegion={regionId}
            onRegionChange={loc.selectRegion}
            pin={loc.pin}
            place={loc.place}
            pinOutside={loc.pinOutside}
            onPin={loc.setPin}
          />
        </Panel>
        <Panel>
          <SectionTitle>Submitted incidents</SectionTitle>
          <ReportList kind="incident" emptyText="Incidents you report appear here with their review status." />
        </Panel>
      </div>
    </div>
  )
}

export default function OfficerIncidentsPage() {
  return (
    <OfficerShell title="Incident Reporting">
      <Incidents />
    </OfficerShell>
  )
}
