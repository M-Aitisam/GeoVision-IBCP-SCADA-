// packages/dashboard/src/app/geovision/components/TehsilDetailsPanel.tsx
'use client'

// Details for the selected district. A right-hand column on desktop, a bottom
// sheet on phones (the parent decides placement; this renders the content).
//
// Every field is read from an API response. When a source has nothing for
// this district, the row says so in words. It never shows a zero.
import { ArrowDownRight, ArrowUpRight, FileText, LineChart, Minus, X } from 'lucide-react'
import Link from 'next/link'

import Button from '@/components/ui/Button'
import SeverityBadge from '@/components/ui/SeverityBadge'
import { ErrorState, PanelLoading } from '@/components/ui/States'
import { useDistrictObservations, useDroughtDetail } from '@/hooks/useOperations'
import { formatDay } from '@/lib/dateRange'
import type { HazardRegion, TrendResult } from '@/services/api/geovisionApi'
import { apiErrorMessage } from '@/utils/axios'
import type { DistrictIdentity } from './TehsilPopup'

function Field({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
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

const MISSING = <span className="font-normal text-content-subtle">No data</span>

function TrendLine({ label, trend }: { label: string; trend: TrendResult | undefined }) {
  if (!trend || trend.status !== 'ok' || trend.change_pct === null) {
    return <Field label={label} value={<span className="font-normal text-content-subtle">Not enough data</span>} />
  }
  const Icon = trend.direction === 'up' ? ArrowUpRight : trend.direction === 'down' ? ArrowDownRight : Minus
  return (
    <Field
      label={label}
      value={
        <span className="inline-flex items-center gap-1">
          <Icon aria-hidden="true" className="h-3.5 w-3.5" />
          {trend.change_pct > 0 ? '+' : ''}
          {trend.change_pct.toFixed(1)}%
        </span>
      }
      hint={trend.interpretation ? `${trend.interpretation} vs previous period` : 'vs previous period'}
    />
  )
}

export default function TehsilDetailsPanel({
  identity,
  flood,
  heat,
  risk,
  onClose,
}: {
  identity: DistrictIdentity
  flood: HazardRegion | undefined
  heat?: HazardRegion | undefined
  risk: HazardRegion | undefined
  onClose: () => void
}) {
  const drought = useDroughtDetail(identity.regionId)
  const observations = useDistrictObservations(identity.regionId)
  const region = observations.data?.region
  const ndvi = region?.metrics.ndvi
  const lst = region?.metrics.lst_day_c
  const lastUpdated = drought.data?.score_date ?? region?.latest_observation ?? null

  return (
    <section aria-label={`Details for ${identity.name}`} className="flex h-full flex-col">
      <header className="flex items-start justify-between gap-2 border-b border-line-subtle px-4 py-3">
        <div className="min-w-0">
          <p className="text-micro font-semibold uppercase tracking-wider text-content-subtle">District</p>
          <h2 className="truncate text-sm font-semibold text-content">{identity.name}</h2>
          <p className="text-caption text-content-subtle">
            {identity.province ?? 'Province unknown'} · ID {identity.regionId}
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close details">
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        <h3 className="pt-2 text-micro font-semibold uppercase tracking-wider text-content-subtle">Drought (Module 9.2)</h3>
        {drought.isLoading ? (
          <PanelLoading rows={3} />
        ) : drought.isError ? (
          <ErrorState message={apiErrorMessage(drought.error)} onRetry={() => drought.refetch()} />
        ) : drought.data ? (
          <dl className="divide-y divide-line-subtle">
            <Field label="Severity" value={<SeverityBadge level={drought.data.severity} />} />
            <Field label="Drought score" value={`${drought.data.drought_score}/100`} hint="higher = healthier" />
            <Field label="Score week ending" value={formatDay(drought.data.score_date)} />
            <Field
              label="SPI"
              value={drought.data.spi_value?.toFixed(2) ?? MISSING}
              hint={drought.data.spi_reference_years ? `${drought.data.spi_reference_years} reference years` : undefined}
            />
            <Field
              label="LST anomaly"
              value={
                drought.data.lst_anomaly_c === null
                  ? MISSING
                  : `${drought.data.lst_anomaly_c > 0 ? '+' : ''}${drought.data.lst_anomaly_c.toFixed(1)} °C`
              }
              hint="vs monthly climatology"
            />
          </dl>
        ) : (
          <p className="py-2 text-caption text-content-subtle">
            No drought score has been computed for this district. The drought job skips a district rather than
            scoring it on incomplete inputs.
          </p>
        )}

        <h3 className="pt-4 text-micro font-semibold uppercase tracking-wider text-content-subtle">Latest observations</h3>
        {observations.isLoading ? (
          <PanelLoading rows={3} />
        ) : observations.isError ? (
          <ErrorState message={apiErrorMessage(observations.error)} onRetry={() => observations.refetch()} />
        ) : (
          <dl className="divide-y divide-line-subtle">
            <Field
              label="NDVI"
              value={ndvi?.value?.toFixed(3) ?? MISSING}
              hint={ndvi ? `${ndvi.dataset} · ${formatDay(ndvi.observation_date)}` : undefined}
            />
            <Field
              label="LST (day)"
              value={lst?.value != null ? `${lst.value.toFixed(1)} °C` : MISSING}
              hint={lst ? `raw temperature · ${formatDay(lst.observation_date)}` : undefined}
            />
            <TrendLine label="NDVI trend (3 months)" trend={observations.data?.trends?.ndvi} />
            <TrendLine label="LST trend (3 months)" trend={observations.data?.trends?.lst_day_c} />
          </dl>
        )}

        <h3 className="pt-4 text-micro font-semibold uppercase tracking-wider text-content-subtle">Hazards (latest cycle)</h3>
        <dl className="divide-y divide-line-subtle">
          <Field
            label="Flood hazard"
            value={flood ? <SeverityBadge level={flood.level} /> : MISSING}
            hint={flood?.score != null ? `${Math.round(flood.score)}/100` : undefined}
          />
          <Field
            label="Heat stress"
            value={heat ? <SeverityBadge level={heat.level} /> : MISSING}
            hint={heat?.score != null ? `${Math.round(heat.score)}/100${heat.primary_driver ? ` · ${heat.primary_driver}` : ''}` : undefined}
          />
          <Field
            label="Multi-hazard risk"
            value={risk ? <SeverityBadge level={risk.level} /> : MISSING}
            hint={risk?.score != null ? `${Math.round(risk.score)}/100` : undefined}
          />
          <Field label="Last updated" value={lastUpdated ? formatDay(lastUpdated) : MISSING} />
        </dl>
      </div>

      <footer className="grid grid-cols-2 gap-2 border-t border-line-subtle px-4 py-3">
        <Link
          href={`/geovision/trends/?region=${encodeURIComponent(identity.regionId)}`}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded border border-line bg-surface-raised text-label font-medium text-content hover:bg-surface-sunken"
        >
          <LineChart className="h-3.5 w-3.5" aria-hidden="true" /> Trends
        </Link>
        <Link
          href={`/geovision/reports/?region=${encodeURIComponent(identity.regionId)}&type=district`}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded border border-line bg-surface-raised text-label font-medium text-content hover:bg-surface-sunken"
        >
          <FileText className="h-3.5 w-3.5" aria-hidden="true" /> Report
        </Link>
      </footer>
    </section>
  )
}
