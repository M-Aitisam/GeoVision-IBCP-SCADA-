// packages/dashboard/src/app/geovision/page.tsx
'use client'

import { Layers, MapPinned } from 'lucide-react'
import { useEffect, useState } from 'react'

import AppShell from '@/components/shell/AppShell'
import ProtectedRoute from '@/components/shared/ProtectedRoute'
import LandOverview from '@/components/land/LandOverview'
import { useAuth } from '@/context/AuthContext'
import { cn } from '@/lib/cn'
import { isFieldOfficer } from '@/lib/roles'
import TehsilMap from './components/TehsilMap'
import { parseIncidentFocus, type IncidentFocus } from '@/lib/incidentFocus'

/**
 * The Map. Two views: "Land prediction" (drought and flood risk on 1 km
 * farmland squares, the risky area outlined) and "District risk" (every
 * district coloured by its current risk, all layers, 2D and 3D, with the
 * selected district's details beside it).
 *
 * This page used to be the "GIS Command Centre" with three views and the
 * satellite, ingestion-pipeline, data-source and system-status panels below
 * the map. Those described how the system works rather than the situation it
 * reports on, and were removed from the UI by request; their components are
 * still in components/geovision. The old ?view= links still open this page.
 */
type MapMode = 'district' | 'land'

const MODES: { id: MapMode; label: string; sub: string; icon: typeof Layers }[] = [
  { id: 'land', label: 'Land prediction', sub: '1 km farmland squares', icon: MapPinned },
  { id: 'district', label: 'District risk', sub: 'All layers, 2D and 3D', icon: Layers },
]

function MapContent() {
  const { user } = useAuth()
  // ?view=district keeps the old map as the opening view (and every link that
  // hands over a district or layer opens it, since those are its options).
  const [mode, setMode] = useState<MapMode>('land')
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
    const linked = params.get('region') || params.get('layer') || params.get('dim') || params.get('lat')
    setMode(params.get('view') === 'land' ? 'land' : params.get('view') === 'district' || linked ? 'district' : 'land')
  }, [])

  const choose = (m: MapMode) => {
    setMode(m)
    const url = new URL(window.location.href)
    url.searchParams.set('view', m)
    window.history.replaceState(null, '', url)
  }

  return (
    <AppShell title="Map" flush>
      <div className="max-w-[1600px] mx-auto px-4 py-4 space-y-4">
        <div role="tablist" aria-label="Map view" className="inline-flex rounded-lg border border-line bg-surface p-1 shadow-sm">
          {MODES.map((m) => {
            const on = m.id === mode
            return (
              <button key={m.id} type="button" role="tab" aria-selected={on} onClick={() => choose(m.id)}
                className={cn('flex items-center gap-2 rounded-md px-3.5 py-2 text-left transition',
                  on ? 'bg-brand text-white shadow-sm' : 'text-content-muted hover:bg-surface-sunken hover:text-content')}>
                <m.icon className="h-4 w-4" aria-hidden="true" />
                <span>
                  <span className="block text-label font-semibold leading-tight">{m.label}</span>
                  <span className={cn('block text-micro leading-tight', on ? 'text-white/80' : 'text-content-subtle')}>{m.sub}</span>
                </span>
              </button>
            )
          })}
        </div>

        {mode === 'land' ? (
          <LandOverview
            base={isFieldOfficer(user?.role) ? 'officer' : 'features'}
            detailsHref={isFieldOfficer(user?.role)
              ? (id, h) => `/officer/${h}?region=${encodeURIComponent(id)}`
              : undefined}
          />
        ) : (
        <TehsilMap
          key={`${focus.region ?? ''}:${focus.layer ?? ''}:${focus.dim}:${focus.incident?.reportId ?? ''}`}
          initialRegionId={focus.region}
          initialLayer={focus.layer}
          initialDimension={focus.dim}
          incident={focus.incident}
        />
        )}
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
