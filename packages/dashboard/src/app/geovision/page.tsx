// packages/dashboard/src/app/geovision/page.tsx
'use client'

import { useEffect, useState } from 'react'

import AppShell from '@/components/shell/AppShell'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import TehsilMap from './components/TehsilMap'
import { parseIncidentFocus, type IncidentFocus } from '@/lib/incidentFocus'

/**
 * The Map: every district coloured by its current risk, and the selected
 * district's details beside it.
 *
 * This page used to be the "GIS Command Centre" with three views and the
 * satellite, ingestion-pipeline, data-source and system-status panels below
 * the map. Those described how the system works rather than the situation it
 * reports on, and were removed from the UI by request; their components are
 * still in components/geovision. The old ?view= links still open this page.
 */
function MapContent() {
  // A district and layer handed over by a link (?region=, ?layer=), so "View
  // flood" from a district panel lands on that district and layer.
  const [focus, setFocus] = useState<{
    region: string | null
    layer: string | null
    dim: '2d' | '3d'
    // A field incident handed over by "Analyze on Map" (?lat=&lng=&incident=).
    incident: IncidentFocus | null
  }>({ region: null, layer: null, incident: null, dim: '3d' })

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    setFocus({
      region: params.get('region'),
      layer: params.get('layer'),
      // ?dim=2d opens the flat map (and is the escape hatch without WebGL).
      dim: params.get('dim') === '2d' ? '2d' : '3d',
      incident: parseIncidentFocus(params),
    })
  }, [])

  return (
    <AppShell title="Map" flush>
      <div className="max-w-[1600px] mx-auto px-4 py-4 space-y-4">
        <TehsilMap
          key={`${focus.region ?? ''}:${focus.layer ?? ''}:${focus.dim}:${focus.incident?.reportId ?? ''}`}
          initialRegionId={focus.region}
          initialLayer={focus.layer}
          initialDimension={focus.dim}
          incident={focus.incident}
        />
      </div>
    </AppShell>
  )
}

export default function MapPage() {
  return (
    <ProtectedRoute>
      <MapContent />
    </ProtectedRoute>
  )
}
