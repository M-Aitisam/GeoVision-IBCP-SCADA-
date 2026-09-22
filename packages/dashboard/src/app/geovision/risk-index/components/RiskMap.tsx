// packages/dashboard/src/app/geovision/risk-index/components/RiskMap.tsx
'use client'

// Risk choropleth on the shared map infrastructure (same component as the
// district map). Colour = backend risk level; grey = not scored.
import type { FeatureCollection } from 'geojson'

import ChoroplethMapLazy from '@/components/map/ChoroplethMapLazy'
import SeverityBadge, { SeverityLegend } from '@/components/ui/SeverityBadge'
import type { RiskRow } from '@/lib/riskIndex'
import { RISK_LEVELS, severityColour, severityLabel, STEP_COLOURS } from '@/lib/severity'

export default function RiskMap({
  geojson,
  rows,
  levels = RISK_LEVELS,
  hazardName = 'Multi-hazard risk',
  selectedId,
  onSelect,
}: {
  geojson: FeatureCollection
  rows: Map<string, RiskRow>
  levels?: readonly string[]
  hazardName?: string
  selectedId: string | null
  onSelect: (id: string | null) => void
}) {
  const selected = selectedId ? rows.get(selectedId) : undefined

  return (
    <div className="space-y-2">
      <div className="relative h-[clamp(22rem,58vh,40rem)] overflow-hidden rounded border border-line">
        <ChoroplethMapLazy
          geojson={geojson}
          colourFor={(id) => {
            const row = rows.get(id)
            return row && row.riskScore !== null ? severityColour(row.riskLevel) : null
          }}
          labelFor={(p) => {
            const row = rows.get(p.region_id)
            const name = p.name ?? p.region_id
            if (!row) return `${name}: not assessed`
            return row.riskScore === null
              ? `${name}: ${severityLabel(row.riskLevel)}`
              : `${name}: ${severityLabel(row.riskLevel)} (${Math.round(row.riskScore)})`
          }}
          selectedId={selectedId}
          onSelect={(id) => onSelect(id)}
          styleKey={`risk:${hazardName}:${rows.size}`}
          ariaLabel={`${hazardName} map by district`}
        />
        <div className="absolute bottom-3 left-3 z-[400] rounded border border-line bg-surface/95 p-2.5 shadow-sm">
          <SeverityLegend
            title={`${hazardName} level (backend bands)`}
            items={[
              ...levels.map((l) => ({ label: severityLabel(l), colour: severityColour(l) })),
              { label: 'Not scored', colour: STEP_COLOURS.unknown },
            ]}
          />
        </div>
      </div>
      {selected && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-line bg-surface px-3 py-2 text-caption">
          <span className="font-medium text-content">
            {selected.name}
            {selected.province ? `, ${selected.province}` : ''}
          </span>
          <span className="flex items-center gap-2">
            {selected.riskScore !== null && <span className="gv-numeric">{Math.round(selected.riskScore)}/100</span>}
            <SeverityBadge level={selected.riskLevel} />
          </span>
          {selected.riskReason && <p className="basis-full text-content-muted">{selected.riskReason}</p>}
        </div>
      )}
    </div>
  )
}
