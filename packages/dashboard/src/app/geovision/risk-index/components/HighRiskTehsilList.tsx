// packages/dashboard/src/app/geovision/risk-index/components/HighRiskTehsilList.tsx
'use client'

// Operational priority list: scored districts ordered by the backend risk
// score. This is a triage order for attention, not a verdict that one
// district is "worse off" than another in any broader sense.
//
// Named per the module specification; the unit is the district.
import Button from '@/components/ui/Button'
import SeverityBadge from '@/components/ui/SeverityBadge'
import type { RiskRow } from '@/lib/riskIndex'
import { hazardLabel } from '@/lib/severity'

export default function HighRiskTehsilList({
  rows,
  hazard = 'multi_hazard',
  onSelect,
}: {
  rows: RiskRow[]
  hazard?: string
  onSelect: (id: string) => void
}) {
  const isMulti = hazard === 'multi_hazard'
  if (rows.length === 0) {
    return (
      <p className="text-caption text-content-subtle">
        No district has a {hazardLabel(hazard).toLowerCase()} score in the latest cycle, so there is no priority order to show.
      </p>
    )
  }
  return (
    <ol className="divide-y divide-line-subtle">
      {rows.map((r, i) => (
        <li key={r.regionId} className="flex items-start gap-3 py-2">
          <span className="gv-numeric w-5 shrink-0 pt-0.5 text-caption text-content-subtle">{i + 1}</span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-content">{r.name}</span>
              <SeverityBadge level={r.riskLevel} />
              <span className="gv-numeric text-caption text-content-muted">
                {isMulti ? 'Risk' : 'Score'} {Math.round(r.riskScore as number)}
              </span>
            </div>
            {isMulti ? (
              <p className="gv-numeric text-caption text-content-subtle">
                Drought {r.droughtScore !== null ? Math.round(r.droughtScore) : 'n/a'} · Flood{' '}
                {r.floodScore !== null ? Math.round(r.floodScore) : 'n/a'}
                {r.province ? ` · ${r.province}` : ''}
              </p>
            ) : (
              <p className="text-caption text-content-subtle">
                {r.province ?? ''}
                {r.primaryDriver ? `${r.province ? ' · ' : ''}${r.primaryDriver}` : ''}
              </p>
            )}
            {isMulti ? (
              r.action && <p className="text-caption text-content-muted">{r.action}</p>
            ) : (
              r.riskReason && <p className="text-caption text-content-muted">{r.riskReason}</p>
            )}
          </div>
          <Button size="sm" variant="ghost" onClick={() => onSelect(r.regionId)}>
            View
          </Button>
        </li>
      ))}
    </ol>
  )
}
