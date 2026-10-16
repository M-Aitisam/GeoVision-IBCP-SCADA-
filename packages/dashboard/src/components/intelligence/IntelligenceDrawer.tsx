// packages/dashboard/src/components/intelligence/IntelligenceDrawer.tsx
'use client'

// The one intelligence drawer, mounted once by AppShell so any page can open it
// (situation view, map, alert, command palette) without navigating away.
//
// The open target is mirrored into ?investigate=region:<id> / event:<id> with
// replaceState, so a link pasted into a handover note reopens the same drawer
// and a reload does not lose it.
import { AlertTriangle, Building2, FileText, LineChart, Map as MapIcon, ShieldAlert, Waves } from 'lucide-react'
import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'

import { useEventDetail } from '@/hooks/useGeovision'
import { layerForHazard, links, reportTypeForHazard } from '@/lib/intelligence'
import { hazardLabel } from '@/lib/severity'
import { decodeTarget, encodeTarget, useIntelligenceDrawer } from '@/store/intelligenceDrawer'
import EventIntelligence from './EventIntelligence'
import RegionIntelligence, { useRegionIdentity } from './RegionIntelligence'
import Sheet from './Sheet'

const PARAM = 'investigate'

function Action({ href, icon: Icon, children }: { href: string; icon: typeof MapIcon; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="inline-flex h-8 items-center justify-center gap-1.5 rounded border border-line bg-surface-raised px-2 text-caption font-medium text-content transition-colors hover:bg-surface-sunken focus:outline-none focus-visible:ring-2 focus-visible:ring-brand"
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </Link>
  )
}

function RegionDrawer({ regionId, onClose, onBack }: { regionId: string; onClose: () => void; onBack?: () => void }) {
  const { region } = useRegionIdentity(regionId)
  return (
    <Sheet
      open
      onClose={onClose}
      onBack={onBack}
      eyebrow="District intelligence"
      title={region?.district ?? region?.name ?? regionId}
      subtitle={`${region?.province ?? 'Province unknown'} · ID ${regionId}`}
      footer={
        <div className="grid grid-cols-3 gap-1.5">
          <Action href={links.map(regionId, 'flood')} icon={Waves}>View flood</Action>
          <Action href={links.map(regionId, 'damage')} icon={Building2}>View damage</Action>
          <Action href={links.risk(regionId)} icon={ShieldAlert}>View risk</Action>
          <Action href={links.trends(regionId)} icon={LineChart}>View trends</Action>
          <Action href={links.map(regionId)} icon={MapIcon}>On map</Action>
          <Action href={links.report(regionId)} icon={FileText}>Report</Action>
        </div>
      }
    >
      <RegionIntelligence regionId={regionId} />
    </Sheet>
  )
}

function EventDrawer({ eventId, onClose, onBack }: { eventId: string; onClose: () => void; onBack?: () => void }) {
  const detail = useEventDetail(eventId)
  const e = detail.data?.event
  const layer = layerForHazard(e?.hazard_type)
  return (
    <Sheet
      open
      onClose={onClose}
      onBack={onBack}
      eyebrow={e ? `${hazardLabel(e.hazard_type)} event` : 'Hazard event'}
      title={e ? `${e.district ?? e.region_name ?? e.region_id}` : eventId}
      subtitle={e ? `${eventId} · ${e.province ?? 'Province unknown'}` : undefined}
      footer={
        e ? (
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <Action href={links.map(e.region_id, layer)} icon={MapIcon}>View map</Action>
            <Action href={links.map(e.region_id, 'damage')} icon={Building2}>View damage</Action>
            <Action href={links.risk(e.region_id, e.hazard_type)} icon={ShieldAlert}>View risk</Action>
            <Action href={links.report(e.region_id, reportTypeForHazard(e.hazard_type))} icon={FileText}>
              Report
            </Action>
            {(detail.data?.alerts.length ?? 0) > 0 && (
              <Action href={links.alerts({ alert: detail.data!.alerts[0].alert_id })} icon={AlertTriangle}>
                View alert
              </Action>
            )}
          </div>
        ) : undefined
      }
    >
      <EventIntelligence eventId={eventId} />
    </Sheet>
  )
}

export default function IntelligenceDrawer() {
  const target = useIntelligenceDrawer((s) => s.target)
  const stack = useIntelligenceDrawer((s) => s.stack)
  const open = useIntelligenceDrawer((s) => s.open)
  const back = useIntelligenceDrawer((s) => s.back)
  const close = useIntelligenceDrawer((s) => s.close)
  // The URL is only written after it has been read: mirroring a not-yet-restored
  // (null) target would strip ?investigate= before the restore saw it — which
  // is exactly what React's dev double-mount did.
  const [restored, setRestored] = useState(false)

  // On each page mount the URL decides: AppShell (and so this host) remounts on
  // navigation, and a link followed out of the drawer ("View risk") should land
  // on that page, not under the same drawer again. A link that carries
  // ?investigate= reopens it.
  useEffect(() => {
    const fromUrl = decodeTarget(new URLSearchParams(window.location.search).get(PARAM))
    if (fromUrl) open(fromUrl)
    else close()
    setRestored(true)
  }, [open, close])

  // Mirror to the URL without adding history entries.
  useEffect(() => {
    if (!restored) return
    const params = new URLSearchParams(window.location.search)
    const next = target ? encodeTarget(target) : null
    if ((params.get(PARAM) ?? null) === next) return
    if (next) params.set(PARAM, next)
    else params.delete(PARAM)
    const q = params.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${q ? `?${q}` : ''}${window.location.hash}`)
  }, [target, restored])

  if (!target) return null
  const onBack = stack.length > 0 ? back : undefined
  return target.kind === 'region' ? (
    <RegionDrawer key={target.regionId} regionId={target.regionId} onClose={close} onBack={onBack} />
  ) : (
    <EventDrawer key={target.eventId} eventId={target.eventId} onClose={close} onBack={onBack} />
  )
}
