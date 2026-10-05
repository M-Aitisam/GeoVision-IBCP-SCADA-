// packages/dashboard/src/app/geovision/components/TehsilPopup.tsx
'use client'

// Click popup for one district. Shows only fields the APIs actually returned:
// a missing value is omitted or stated as missing, never shown as 0.
//
// Named "Tehsil" to match the module specification; the unit the data holds is
// the district (FAO GAUL level 2), and the UI says so.
import SeverityBadge from '@/components/ui/SeverityBadge'
import { formatDay } from '@/lib/dateRange'
import type { HazardRegion } from '@/services/api/geovisionApi'
import type { DroughtScoreItem } from '@/services/api/operationsApi'

export interface DistrictIdentity {
  regionId: string
  name: string
  province: string | null
  district: string | null
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-content-subtle">{label}</span>
      <span className="gv-numeric font-medium text-content">{value}</span>
    </div>
  )
}

export default function TehsilPopup({
  identity,
  layerLabel,
  layerValue,
  drought,
  flood,
  heat,
  risk,
  onOpenDetails,
}: {
  identity: DistrictIdentity
  layerLabel: string
  layerValue: string
  drought: DroughtScoreItem | undefined
  flood: HazardRegion | undefined
  heat?: HazardRegion | undefined
  risk: HazardRegion | undefined
  onOpenDetails: () => void
}) {
  return (
    <div className="min-w-[13rem] space-y-2 text-caption">
      <div>
        <p className="text-sm font-semibold text-content">{identity.name}</p>
        <p className="text-content-subtle">
          District{identity.province ? ` · ${identity.province}` : ''}
        </p>
      </div>

      <Row label={layerLabel} value={layerValue} />

      {drought ? (
        <div className="space-y-1 border-t border-line-subtle pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-content-subtle">Drought</span>
            <SeverityBadge level={drought.severity} />
          </div>
          <Row label="Drought score" value={`${drought.drought_score}/100`} />
          <Row label="Score date" value={formatDay(drought.score_date)} />
          {drought.ndvi_value !== null && <Row label="NDVI" value={drought.ndvi_value.toFixed(3)} />}
          {drought.spi_value !== null && <Row label="SPI" value={drought.spi_value.toFixed(2)} />}
          {drought.lst_anomaly_c !== null && (
            <Row label="LST anomaly" value={`${drought.lst_anomaly_c > 0 ? '+' : ''}${drought.lst_anomaly_c.toFixed(1)} °C`} />
          )}
        </div>
      ) : (
        <p className="border-t border-line-subtle pt-2 text-content-subtle">No drought score computed for this district.</p>
      )}

      {/* The active layer's value is already the first row; don't repeat it. */}
      {(() => {
        const showFlood = flood?.score != null && layerLabel !== 'Flood'
        const showHeat = heat?.score != null && layerLabel !== 'Heat stress'
        const showRisk = risk?.score != null && layerLabel !== 'Risk'
        if (!showFlood && !showHeat && !showRisk) return null
        return (
          <div className="space-y-1 border-t border-line-subtle pt-2">
            {showFlood && <Row label="Flood hazard" value={`${flood!.level} · ${Math.round(flood!.score as number)}`} />}
            {showHeat && <Row label="Heat stress" value={`${heat!.level} · ${Math.round(heat!.score as number)}`} />}
            {showRisk && <Row label="Multi-hazard risk" value={`${risk!.level} · ${Math.round(risk!.score as number)}`} />}
          </div>
        )
      })()}

      <button
        type="button"
        onClick={onOpenDetails}
        className="w-full rounded-sm border border-line px-2 py-1 text-caption font-medium text-content hover:bg-surface-sunken"
      >
        Open details
      </button>
    </div>
  )
}
