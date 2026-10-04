// packages/dashboard/src/app/geovision/components/BuildingDamagePanel.tsx
'use client'

// Module 9.5 — one building's damage intelligence, shown when a footprint is
// selected on the Building damage layer. Every value comes from the stored
// assessment; a field the data cannot supply says so.
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, X } from 'lucide-react'

import Button from '@/components/ui/Button'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { formatDay } from '@/lib/dateRange'
import {
  buildingDamageApi,
  CLASS_COLOUR,
  CLASS_LABEL,
  type BuildingClass,
} from '@/services/api/buildingDamageApi'
import { apiErrorMessage } from '@/utils/axios'

const REASON_TEXT: Record<string, string> = {
  footprint_below_min_pixels: 'Footprint too small for a reliable 10 m Sentinel-1 reading',
  no_pre_flood_backscatter: 'No pre-flood Sentinel-1 value for this footprint',
  no_post_flood_backscatter: 'No post-flood Sentinel-1 value for this footprint',
  still_inundated_post_flood: 'Still under water after the flood; damage cannot be judged yet',
  invalid_backscatter_value: 'Invalid backscatter value',
}

const NONE = <span className="font-normal text-content-subtle">Not available</span>

function Row({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-caption text-content-subtle">{label}</dt>
      <dd className="text-right">
        <span className="gv-numeric text-sm font-medium text-content">{value}</span>
        {hint && <span className="block text-micro text-content-subtle">{hint}</span>}
      </dd>
    </div>
  )
}

const db = (v: number | null | undefined) => (v === null || v === undefined ? NONE : `${v.toFixed(2)} dB`)
const span = (w?: [string | null, string | null]) =>
  w && w[0] && w[1] ? `${formatDay(w[0])} – ${formatDay(w[1])}` : null

export default function BuildingDamagePanel({
  assessmentId,
  buildingId,
  onBack,
  onClose,
}: {
  assessmentId: string
  buildingId: string
  onBack: () => void
  onClose: () => void
}) {
  const detail = useQuery({
    queryKey: ['geovision', 'damage-buildings', 'building', assessmentId, buildingId],
    queryFn: () => buildingDamageApi.building(assessmentId, buildingId),
  })
  const b = detail.data?.building
  const cls = b?.classification as BuildingClass | undefined

  return (
    <section className="flex h-full flex-col" aria-label="Building damage details">
      <header className="flex items-start justify-between gap-2 border-b border-line-subtle px-4 py-3">
        <div className="min-w-0">
          <p className="text-micro font-semibold uppercase tracking-wider text-content-subtle">Building</p>
          <h2 className="truncate font-mono text-sm font-semibold text-content">{buildingId}</h2>
        </div>
        <div className="flex gap-1">
          <Button variant="ghost" size="icon" onClick={onBack} aria-label="Back to district">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close details">
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {detail.isLoading ? (
          <PanelLoading rows={6} />
        ) : detail.isError || !b || !cls ? (
          <ErrorState message={apiErrorMessage(detail.error)} onRetry={() => detail.refetch()} />
        ) : (
          <>
            <div
              className="mt-2 flex items-center gap-2 rounded border border-line px-3 py-2"
              style={{ borderLeft: `4px solid ${CLASS_COLOUR[cls]}` }}
            >
              <span className="text-sm font-semibold text-content">{CLASS_LABEL[cls]}</span>
              {b.change_pct !== null && (
                <span className="ml-auto gv-numeric text-sm text-content-muted">{b.change_pct.toFixed(1)}% change</span>
              )}
            </div>
            {cls === 'INSUFFICIENT_DATA' && (
              <p className="mt-2 text-caption text-content-muted">
                {REASON_TEXT[b.reason ?? ''] ?? 'Not enough data to judge this building.'} It is not counted as safe.
              </p>
            )}

            <dl className="mt-2 divide-y divide-line-subtle">
              <Row label="Location" value={`${b.latitude.toFixed(5)}, ${b.longitude.toFixed(5)}`} />
              <Row label="District" value={b.district ?? NONE} hint={b.province ?? undefined} />
              <Row label="Tehsil" value={b.tehsil ?? NONE} hint={b.tehsil ? undefined : 'no tehsil boundaries in this project'} />
              <Row label="Flood event" value={b.event_id ?? NONE} />
              <Row label="Pre-flood SAR (VV)" value={db(b.pre_vv_db)} hint={span(b.pre_window) ?? undefined} />
              <Row label="Post-flood SAR (VV)" value={db(b.post_vv_db)} hint={span(b.post_window) ?? undefined} />
              <Row
                label="Backscatter change"
                value={b.change_pct === null ? NONE : `${b.change_pct.toFixed(1)}%`}
                hint="|σ⁰ post − σ⁰ pre| / σ⁰ pre, linear intensity"
              />
              <Row
                label="Data"
                value={b.pixel_count !== null ? `${b.pixel_count} px` : NONE}
                hint={[
                  b.area_m2 ? `${Math.round(b.area_m2)} m² footprint` : null,
                  b.post_water_fraction !== null ? `${Math.round(b.post_water_fraction * 100)}% wet post-flood` : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || undefined}
              />
              <Row label="Footprint source" value={b.footprint_source?.split(' (')[0] ?? NONE} />
            </dl>
          </>
        )}
      </div>
    </section>
  )
}
